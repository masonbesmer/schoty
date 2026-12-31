package tenancy

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/emailaddr"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrImportArchive means the archive is malformed, hostile, incomplete or from another
// schema version; nothing was imported. The error is an ImportArchiveError.
var ErrImportArchive = errors.New("import: invalid archive")

// ImportArchiveError says in Detail, in sentences for the person importing, why the archive is
// refused. Cause, if any, is for the server log only (a database constraint).
type ImportArchiveError struct {
	Detail string
	Cause  error
}

func (e ImportArchiveError) Error() string {
	if e.Cause != nil {
		return ErrImportArchive.Error() + ": " + e.Detail + " (" + e.Cause.Error() + ")"
	}
	return ErrImportArchive.Error() + ": " + e.Detail
}

func (e ImportArchiveError) Unwrap() error { return ErrImportArchive }

// archiveError refuses an archive that this server's own export could not have made; the sentence says where.
func archiveError(format string, args ...any) error {
	return ImportArchiveError{Detail: "The archive is damaged or was changed. " + fmt.Sprintf(format, args...)}
}

// versionError refuses an archive made by another version of Schoty, naming that version when the archive does.
func versionError(app string, theirs, ours int64) error {
	if appVersion.MatchString(app) {
		app = " (" + app + ")"
	} else {
		app = ""
	}
	if theirs > ours {
		return ImportArchiveError{Detail: "This archive was made by a newer version of Schoty" + app + ". Upgrade this server to that version, then import it again."}
	}
	return ImportArchiveError{Detail: "This archive was made by an older version of Schoty" + app + ". Upgrade the source server to this server’s version and download a new archive there."}
}

var appVersion = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$`)

// importSkipped are tables an archive may hold that the importer leaves out (ADR 0038). Archives made
// before ADR 0173 still carry comment_revisions, the earlier text of comments.
var importSkipped = map[string]bool{"issue_types": true, "git_repositories": true, "project_repositories": true, "git_links": true, "comment_revisions": true}

// importSeeded are rows triggers create for a new workspace or project; the archive's
// rows replace the defaults (only the columns the app role may update).
var importSeeded = map[string]string{"workspace_issue_types": "workspace_id, key", "project_type_configs": "workspace_id, project_id, type_key"}

const maxExportLine = 16 << 20

var uuidText = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// canonicalUUID is the only spelling an archive may use for an id: the rewrite of ids
// matches it, so any other spelling PostgreSQL accepts would keep the archive's id (V9 FS-5).
var canonicalUUID = regexp.MustCompile(`^` + uuidText.String() + `$`)

// canonicalUUIDs reports whether raw, the JSON of a uuid or uuid[] column, is null or
// spells every id canonically.
func canonicalUUIDs(raw json.RawMessage) bool {
	var one *string
	if json.Unmarshal(raw, &one) == nil {
		return one == nil || canonicalUUID.MatchString(*one)
	}
	var many []string
	if json.Unmarshal(raw, &many) != nil {
		return false
	}
	for _, v := range many {
		if !canonicalUUID.MatchString(v) {
			return false
		}
	}
	return true
}

type ImportResult struct {
	Workspace       Workspace
	Rows            map[string]int
	Skipped         map[string]int // rows left out because they belong to a service identity
	MatchedMembers  int
	MatchedAccounts []ImportedAccount
	CreatedAccounts []ImportedAccount
}

// ImportedAccount is a member of the archive; Role is their role in the new workspace.
type ImportedAccount struct {
	Email, DisplayName, Role string
	Active                   bool
}

type exportLine struct {
	Kind          string          `json:"kind"`
	Format        string          `json:"format"`
	Version       int             `json:"version"`
	AppVersion    string          `json:"appVersion"`
	SchemaVersion int64           `json:"schemaVersion"`
	Table         string          `json:"table"`
	Row           json.RawMessage `json:"row"`
	Rows          map[string]int  `json:"rows"`
}

type archive struct {
	export      *zip.File
	attachments map[uuid.UUID]*zip.File
	maxExport   int64 // decompressed bytes of export.ndjson read at most
}

var errExportTooLarge = ImportArchiveError{Detail: "The data in this archive is larger than this server accepts. The server administrator sets the limit (SCHOTY_IMPORT_MAX_BYTES)."}

// limitedReader fails once more than n bytes were read, so a small ZIP cannot expand
// into unbounded work.
type limitedReader struct {
	r io.Reader
	n int64
}

func (l *limitedReader) Read(p []byte) (int, error) {
	if l.n <= 0 {
		return 0, errExportTooLarge
	}
	if int64(len(p)) > l.n {
		p = p[:l.n]
	}
	n, err := l.r.Read(p)
	l.n -= int64(n)
	return n, err
}

// openArchive accepts exactly export.ndjson and attachments/<uuid> entries.
func openArchive(r *zip.Reader) (archive, error) {
	a := archive{attachments: map[uuid.UUID]*zip.File{}}
	for _, f := range r.File {
		switch {
		case f.Name == "export.ndjson" && a.export == nil && f.Mode().IsRegular():
			a.export = f
		case strings.HasPrefix(f.Name, "attachments/") && f.Mode().IsRegular():
			id, err := uuid.Parse(strings.TrimPrefix(f.Name, "attachments/"))
			if err != nil || id.String() != strings.TrimPrefix(f.Name, "attachments/") || a.attachments[id] != nil {
				return a, archiveError("It holds a file that does not belong in it: %q.", f.Name)
			}
			a.attachments[id] = f
		default:
			return a, archiveError("It holds a file that does not belong in it: %q.", f.Name)
		}
	}
	if a.export == nil {
		return a, ImportArchiveError{Detail: "This is not a Schoty workspace archive: it has no export.ndjson. Use the ZIP file from Settings › Data › Download archive."}
	}
	return a, nil
}

// lines reads the export, calling fn for each line after validating the header and,
// at the end, that a footer with matching counts was present.
func (a archive) lines(fn func(exportLine) error) error {
	if a.maxExport > 0 && a.export.UncompressedSize64 > uint64(a.maxExport) {
		return errExportTooLarge
	}
	rc, err := a.export.Open()
	if err != nil {
		return archiveError("Its export.ndjson cannot be read.")
	}
	defer rc.Close()
	var src io.Reader = rc
	if a.maxExport > 0 {
		src = &limitedReader{r: rc, n: a.maxExport}
	}
	scan := bufio.NewScanner(src)
	scan.Buffer(make([]byte, 64<<10), maxExportLine)
	counts := map[string]int{}
	n, footer := 0, false
	for scan.Scan() {
		var line exportLine
		if err := json.Unmarshal(scan.Bytes(), &line); err != nil || footer {
			return archiveError("Line %d of export.ndjson is not a valid record.", n+1)
		}
		switch {
		case n == 0:
			if line.Kind != "header" || line.Format != ExportFormat {
				return ImportArchiveError{Detail: "This is not a Schoty workspace archive. Use the ZIP file from Settings › Data › Download archive."}
			}
			if line.Version != ExportVersion {
				return versionError(line.AppVersion, int64(line.Version), ExportVersion)
			}
			if line.SchemaVersion != db.LatestVersion() {
				return versionError(line.AppVersion, line.SchemaVersion, db.LatestVersion())
			}
		case line.Kind == "row":
			counts[line.Table]++
			if err := fn(line); err != nil {
				return err
			}
		case line.Kind == "footer":
			footer = true
			for table, c := range line.Rows {
				if counts[table] != c {
					return archiveError("The number of %s entries is not the number the export recorded.", table)
				}
			}
			if len(line.Rows) != len(counts) {
				return archiveError("The numbers of entries are not the ones the export recorded.")
			}
		default:
			return archiveError("Line %d of export.ndjson is not a kind of record this server knows.", n+1)
		}
		n++
	}
	if err := scan.Err(); errors.Is(err, ErrImportArchive) {
		return err
	} else if err != nil {
		return archiveError("Its export.ndjson cannot be read, or has a line that is too long.")
	}
	if !footer {
		return ImportArchiveError{Detail: "The archive is incomplete: the download stopped before its end. Download it again from the source server."}
	}
	return nil
}

// importMembership lists the tables whose user_id rows give a member access or work: they
// are not imported for service identity placeholders.
var importMembership = map[string]bool{"workspace_memberships": true, "project_grants": true,
	"issue_assignees": true, "issue_field_user_values": true}

func importable(table string) bool {
	if table == "members" || table == "people" || importSkipped[table] {
		return true
	}
	for _, t := range exportTables {
		if t.name == table {
			return true
		}
	}
	return false
}

func randomHandle() []byte {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return b
}

// ImportWorkspace creates a new workspace from an archive (ADR 0038). The actor
// must be an instance administrator and becomes an owner. Every ID is replaced.
// IsInstanceAdmin reports whether the user is an active instance administrator.
func (s *Service) IsInstanceAdmin(ctx context.Context, user uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT is_instance_admin AND status = 'active' FROM users WHERE id = $1`, user).Scan(&ok)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return ok, err
}

// With progressKey, how far it has come is recorded for WorkspaceImportProgress while it runs (ADR 0211): the archive's
// records, then its files. The caller has already checked that the actor is an instance administrator.
func (s *Service) ImportWorkspace(ctx context.Context, actor uuid.UUID, meta AuditMeta, r *zip.Reader, slug, name string, maxBytes int64, progressKey *string) (ImportResult, error) {
	progress, err := s.startProgress(ctx, actor, nil, progressKey, progressWorkspaceImport)
	if err != nil {
		return ImportResult{}, err
	}
	result, err := s.importWorkspace(ctx, actor, meta, r, slug, name, maxBytes, progress)
	progress.finish(ctx, err == nil)
	return result, err
}

func (s *Service) importWorkspace(ctx context.Context, actor uuid.UUID, meta AuditMeta, r *zip.Reader, slug, name string, maxBytes int64, progress *importProgress) (ImportResult, error) {
	result := ImportResult{Rows: map[string]int{}, Skipped: map[string]int{}}
	if !slugPattern.MatchString(slug) {
		return result, ErrInvalidSlug
	}
	name, err := normalizeName(name, "")
	if err != nil {
		return result, err
	}
	a, err := openArchive(r)
	if err != nil {
		return result, err
	}
	a.maxExport = maxBytes
	// Pass 1: every exported row ID gets a new one; collect people and attachments.
	ids := map[string]string{}
	type person struct {
		ID          uuid.UUID `json:"id"`
		Email       string    `json:"email"`
		DisplayName string    `json:"displayName"`
	}
	var people []person
	var oldWorkspace uuid.UUID
	type attachmentRow struct {
		ID        uuid.UUID  `json:"id"`
		ViewID    *uuid.UUID `json:"view_id"`
		ByteSize  int64      `json:"byte_size"`
		Sha256    string     `json:"sha256"`
		State     string     `json:"state"`
		ExpiresAt *string    `json:"expires_at"`
	}
	var files []attachmentRow
	lines := 0
	err = a.lines(func(line exportLine) error {
		lines++
		if !importable(line.Table) {
			return archiveError("It holds entries of an unknown kind: %q.", line.Table)
		}
		var row struct {
			ID *uuid.UUID `json:"id"`
		}
		var spelled struct {
			ID json.RawMessage `json:"id"`
		}
		if err := json.Unmarshal(line.Row, &row); err != nil || json.Unmarshal(line.Row, &spelled) != nil || spelled.ID != nil && !canonicalUUIDs(spelled.ID) {
			return archiveError("An entry in %s is not valid.", line.Table)
		}
		switch line.Table {
		case "members", "people":
			var p person
			if err := json.Unmarshal(line.Row, &p); err != nil || p.ID == uuid.Nil {
				return archiveError("An entry in %s is not valid.", line.Table)
			}
			people = append(people, p)
			return nil
		case "workspaces":
			if row.ID == nil || oldWorkspace != uuid.Nil {
				return archiveError("It must hold exactly one workspace.")
			}
			oldWorkspace = *row.ID
		case "issue_attachments":
			var f attachmentRow
			if err := json.Unmarshal(line.Row, &f); err != nil || f.ID == uuid.Nil || f.ByteSize < 1 {
				return archiveError("An attachment’s entry is not valid.")
			}
			// Only finished uploads: a pending or deleting row would count toward the quota
			// with nothing to expire or remove it.
			if f.State != "ready" || f.ExpiresAt != nil {
				return archiveError("Attachment %s was not fully uploaded.", f.ID)
			}
			if a.attachments[f.ID] == nil {
				return archiveError("The file of attachment %s is missing.", f.ID)
			}
			files = append(files, f)
		}
		if row.ID != nil && !importSkipped[line.Table] {
			if _, dup := ids[row.ID.String()]; dup {
				return archiveError("Two entries have the id %s.", row.ID)
			}
			ids[row.ID.String()] = ""
		}
		return nil
	})
	if err != nil {
		return result, err
	}
	assignIDs(ids)
	if oldWorkspace == uuid.Nil {
		return result, archiveError("It holds no workspace.")
	}
	if len(a.attachments) != len(files) {
		return result, archiveError("It holds files that its export.ndjson does not list.")
	}
	workspace := uuid.MustParse(ids[oldWorkspace.String()])
	// Every record of the archive, then every file, counts one step (ADR 0211).
	total := lines + len(files)
	progress.step(ctx, phaseRows, 0, total)
	rewrite := func(raw []byte) []byte {
		return uuidText.ReplaceAllFunc(raw, func(m []byte) []byte {
			if v, ok := ids[string(m)]; ok {
				return []byte(v)
			}
			return m
		})
	}
	var staged []uuid.UUID
	defer func() {
		if err != nil && s.attachments != nil {
			for _, id := range staged {
				_ = s.attachments.Remove(workspace, id)
			}
		}
	}()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockInstanceAdministrator(ctx, actor); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		// People: existing accounts by email; everyone else becomes a disabled account.
		// placeholders are the new accounts of service identities, which get no access.
		placeholders := map[string]bool{}
		// matched are the places of existing accounts in result.MatchedAccounts.
		matched := map[string]int{}
		for _, p := range people {
			if _, done := ids[p.ID.String()]; done {
				continue
			}
			label := strings.TrimSpace(p.DisplayName)
			if label == "" || len(label) > 200 {
				label = "Former member"
			}
			email := p.Email
			if email == "" {
				email = "former-" + p.ID.String() + "@import.invalid"
			}
			display, normalized, err := emailaddr.Normalize(email)
			if err != nil {
				return archiveError("A member’s email address is not valid.")
			}
			var existing uuid.UUID
			var kind string
			noAccess := false
			var name string
			var active bool
			// The lock keeps a purge that runs meanwhile from removing a placeholder account this import uses.
			err = tx.QueryRow(ctx, `SELECT id, kind, display_name, status = 'active' FROM users WHERE email_normalized = $1 FOR KEY SHARE`, normalized).Scan(&existing, &kind, &name, &active)
			if strings.HasSuffix(normalized, "@service.invalid") || err == nil && kind != "person" {
				// A service identity belongs to its own workspace (ADR 0044): never attach
				// it here or create an account for it; the archive's member becomes a disabled
				// placeholder without memberships, grants or assignments (V4-8 L7).
				if display, normalized, err = emailaddr.Normalize("former-" + p.ID.String() + "@import.invalid"); err != nil {
					return err
				}
				// The placeholder of an earlier import of the same archive is reused (A16-1).
				p.Email, noAccess = "", true
				var status string
				err = tx.QueryRow(ctx, `SELECT id, kind, status FROM users WHERE email_normalized = $1 FOR KEY SHARE`, normalized).Scan(&existing, &kind, &status)
				if err == nil && (kind != "person" || status != "disabled") {
					return ImportArchiveError{Detail: fmt.Sprintf("The account %s, which would stand in for a service identity of this archive, is in use here. Ask an instance administrator to give that account another email address.", display)}
				} else if err == nil {
					ids[p.ID.String()] = existing.String()
					placeholders[existing.String()] = true
					if err := standsIn(ctx, tx, existing, workspace); err != nil {
						return err
					}
					continue
				}
			}
			switch {
			case err == nil:
				ids[p.ID.String()] = existing.String()
				if err := standsIn(ctx, tx, existing, workspace); err != nil {
					return err
				}
				// A former member's account of an earlier import of this archive is not somebody who gets access.
				if p.Email != "" {
					result.MatchedMembers++
					matched[existing.String()] = len(result.MatchedAccounts)
					result.MatchedAccounts = append(result.MatchedAccounts, ImportedAccount{Email: display, DisplayName: name, Active: active})
				}
			case errors.Is(err, pgx.ErrNoRows):
				u, err := q.InsertUser(ctx, sqlcdb.InsertUserParams{Email: display, EmailNormalized: normalized, DisplayName: label, WebauthnHandle: randomHandle()})
				if err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE users SET status = 'disabled', import_workspaces = ARRAY[$2::uuid] WHERE id = $1`, u.ID, workspace); err != nil {
					return err
				}
				ids[p.ID.String()] = u.ID.String()
				placeholders[u.ID.String()] = noAccess
				if p.Email != "" {
					result.CreatedAccounts = append(result.CreatedAccounts, ImportedAccount{Email: display, DisplayName: label})
				}
			default:
				return err
			}
		}
		// Rows may name only accounts the archive lists as members or people.
		accounts := map[string]bool{}
		for _, p := range people {
			accounts[ids[p.ID.String()]] = true
		}
		rows, err := tx.Query(ctx, `SELECT c.conrelid::regclass::text, a.attname FROM pg_constraint c
			JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
			WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND cardinality(c.conkey) = 1`)
		if err != nil {
			return err
		}
		userColumns := map[string][]string{}
		refs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) ([2]string, error) {
			var x [2]string
			return x, r.Scan(&x[0], &x[1])
		})
		if err != nil {
			return err
		}
		for _, x := range refs {
			userColumns[x[0]] = append(userColumns[x[0]], x[1])
		}
		if err := db.ScopeWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		columns, uuidColumns := map[string][]string{}, map[string][]string{}
		insert := func(line exportLine) error {
			if line.Table == "members" || line.Table == "people" || importSkipped[line.Table] {
				return nil
			}
			row := map[string]json.RawMessage{}
			if err := json.Unmarshal(rewrite(line.Row), &row); err != nil {
				return archiveError("An entry in %s is not valid.", line.Table)
			}
			if importMembership[line.Table] {
				var user *string
				if json.Unmarshal(row["user_id"], &user) == nil && user != nil && placeholders[*user] {
					result.Skipped[line.Table]++
					return nil // a service identity's membership, grant or assignment
				}
				if at, ok := matched[deref(user)]; ok && line.Table == "workspace_memberships" {
					_ = json.Unmarshal(row["role"], &result.MatchedAccounts[at].Role)
				}
			}
			for _, c := range userColumns[line.Table] {
				var id *string
				if raw, ok := row[c]; ok && json.Unmarshal(raw, &id) == nil && id != nil && !accounts[*id] {
					return archiveError("An entry in %s names a person the archive does not list.", line.Table)
				}
			}
			switch line.Table {
			case "workspaces":
				row["slug"], _ = json.Marshal(slug)
				row["name"], _ = json.Marshal(name)
			case "projects":
				// A service identity's placeholder is no member, so it cannot be the default assignee (ADR 0204).
				var id *string
				if json.Unmarshal(row["default_assignee_id"], &id) == nil && id != nil && placeholders[*id] {
					row["default_assignee_id"] = []byte("null")
				}
			case "recurrence_rules":
				row["state"], row["pause_reason"], row["next_date"], row["next_at"] = []byte(`"paused"`), []byte(`"manual"`), []byte("null"), []byte("null")
			case "dashboards":
				var widgets []api.DashboardWidget
				if json.Unmarshal(row["widgets"], &widgets) != nil || !validLayout(widgets) {
					return archiveError("A dashboard has widgets that are not valid.")
				}
			case "saved_views":
				var display api.ViewDisplay
				if raw, ok := row["display"]; ok && (json.Unmarshal(raw, &display) != nil || display.Background != nil && (!display.Background.Valid() || display.BackgroundImage != nil)) {
					return archiveError("A saved view has display settings that are not valid.")
				}
			}
			cols, ok := columns[line.Table]
			if !ok {
				rows, err := tx.Query(ctx, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public'
					AND table_name = $1 AND udt_name IN ('uuid', '_uuid')`, line.Table)
				if err != nil {
					return err
				}
				if uuidColumns[line.Table], err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
					return err
				}
				// Only columns the app role may write: the rest (row versions, timestamps on
				// some tables) take their defaults, as they would for a new row.
				rows, err = tx.Query(ctx, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public'
					AND table_name = $1 AND is_generated = 'NEVER'
					AND has_column_privilege(current_user, format('public.%I', table_name), column_name, 'INSERT')
					ORDER BY ordinal_position`, line.Table)
				if err != nil {
					return err
				}
				if cols, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
					return err
				}
				columns[line.Table] = cols
			}
			for _, c := range uuidColumns[line.Table] {
				if raw, ok := row[c]; ok && !canonicalUUIDs(raw) {
					return archiveError("An entry in %s has an id that is not written the way Schoty writes ids (%s).", line.Table, c)
				}
			}
			var use []string
			for _, c := range cols {
				if _, ok := row[c]; ok {
					use = append(use, pgx.Identifier{c}.Sanitize())
				}
			}
			raw, err := json.Marshal(row)
			if err != nil {
				return err
			}
			table := pgx.Identifier{line.Table}.Sanitize()
			list := strings.Join(use, ", ")
			conflict := ""
			if key, seeded := importSeeded[line.Table]; seeded {
				var sets []string
				for _, c := range use {
					var can bool
					if err := tx.QueryRow(ctx, `SELECT has_column_privilege(current_user, format('public.%I', $1::text), $2::text, 'UPDATE')`,
						line.Table, strings.Trim(c, `"`)).Scan(&can); err != nil {
						return err
					}
					if can {
						sets = append(sets, c+" = EXCLUDED."+c)
					}
				}
				conflict = " ON CONFLICT (" + key + ") DO NOTHING"
				if len(sets) > 0 {
					conflict = " ON CONFLICT (" + key + ") DO UPDATE SET " + strings.Join(sets, ", ")
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO `+table+` (`+list+`) SELECT `+list+` FROM jsonb_populate_record(NULL::`+table+`, $1::jsonb)`+conflict, raw); err != nil {
				var pgErr *pgconn.PgError
				if line.Table == "workspaces" && errors.As(err, &pgErr) && pgErr.ConstraintName == "workspaces_slug_key" {
					return ErrSlugTaken
				}
				if !refusedRow(err) {
					return err
				}
				return ImportArchiveError{Detail: fmt.Sprintf("The archive is damaged or was changed. An entry in %s does not fit the rest of the archive.", line.Table), Cause: err}
			}
			result.Rows[line.Table]++
			return nil
		}
		// A row of a selfParents table waits until its parent is inserted: archives of
		// earlier builds may list a child first (A12-1). The foreign key still checks every
		// parent when the child goes in, and a row whose parent never comes refuses the archive.
		inserted := map[string]map[string]bool{}
		waiting := map[string]map[string][]exportLine{}
		previous := ""
		read := 0
		err = a.lines(func(line exportLine) error {
			read++
			progress.step(ctx, phaseRows, read, total)
			// A table's rows still waiting when the next table starts never find their parent:
			// refuse here, before a later table's row trips over the missing one (A12-3).
			if line.Table != previous && len(waiting[previous]) > 0 {
				return archiveError("An entry in %s refers to a parent the archive does not contain.", previous)
			}
			previous = line.Table
			if !selfParents[line.Table] {
				return insert(line)
			}
			var link struct {
				ID       string  `json:"id"`
				ParentID *string `json:"parent_id"`
			}
			if json.Unmarshal(line.Row, &link) != nil {
				return archiveError("An entry in %s is not valid.", line.Table)
			}
			if inserted[line.Table] == nil {
				inserted[line.Table], waiting[line.Table] = map[string]bool{}, map[string][]exportLine{}
			}
			if link.ParentID != nil && !inserted[line.Table][*link.ParentID] {
				waiting[line.Table][*link.ParentID] = append(waiting[line.Table][*link.ParentID], line)
				return nil
			}
			for next := []exportLine{line}; len(next) > 0; {
				line, next = next[len(next)-1], next[:len(next)-1]
				if err := insert(line); err != nil {
					return err
				}
				link.ID = ""
				if err := json.Unmarshal(line.Row, &link); err != nil {
					return err
				}
				inserted[line.Table][link.ID] = true
				next = append(next, waiting[line.Table][link.ID]...)
				delete(waiting[line.Table], link.ID)
			}
			return nil
		})
		if err != nil {
			return err
		}
		for table, rows := range waiting {
			if len(rows) > 0 {
				return archiveError("An entry in %s refers to a parent the archive does not contain.", table)
			}
		}
		// Issue references are derived from the imported documents (ADR 0060).
		if _, err := tx.Exec(ctx, `SELECT schoty_index_issue_references($1)`, workspace); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')
			ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner'`, workspace, actor); err != nil {
			return err
		}
		if at, ok := matched[actor.String()]; ok {
			result.MatchedAccounts[at].Role = "owner"
		}
		if len(files) > 0 {
			if s.attachments == nil {
				return ErrStorageUnavailable
			}
			var size int64
			for i, f := range files {
				size += f.ByteSize
				if f.ByteSize > s.attachments.MaxBytes || size > s.attachments.QuotaBytes {
					return ErrAttachmentQuota
				}
				id := uuid.MustParse(ids[f.ID.String()])
				rc, err := a.attachments[f.ID].Open()
				if err != nil {
					return archiveError("The file of attachment %s cannot be read.", f.ID)
				}
				var body io.Reader = rc
				if f.ViewID != nil {
					// A board background image passes the upload checks (ADR 0061).
					data, err := io.ReadAll(io.LimitReader(rc, BackgroundImageMaxBytes+1))
					if err == nil && len(data) <= BackgroundImageMaxBytes {
						_, err = sniffBackground(data)
					}
					if err != nil || len(data) > BackgroundImageMaxBytes {
						rc.Close()
						return archiveError("Attachment %s is not a valid background image.", f.ID)
					}
					body = bytes.NewReader(data)
				}
				file, err := s.attachments.Stage(workspace, id, f.ByteSize, f.Sha256, body)
				rc.Close()
				if err != nil {
					return archiveError("The file of attachment %s is not the one that was exported (its size or checksum differs).", f.ID)
				}
				if err := file.Commit(); err != nil {
					return err
				}
				staged = append(staged, id)
				progress.step(ctx, phaseFiles, lines+i+1, total)
				// The media type comes from the bytes, never from the archive.
				if tag, err := tx.Exec(ctx, `UPDATE issue_attachments SET media_type = $3 WHERE workspace_id = $1 AND id = $2`, workspace, id, file.MediaType); err != nil {
					return err
				} else if tag.RowsAffected() != 1 {
					return archiveError("Attachment %s belongs to no issue or view of the archive.", f.ID)
				}
			}
		}
		progress.step(ctx, phaseFinishing, total, total)
		current, err := getWorkspace(ctx, q, actor, workspace)
		if err != nil {
			return err
		}
		result.Workspace = current
		return record(ctx, q, actor, meta, workspace, "workspace.imported", "workspace", workspace, current.Version)
	})
	return result, err
}

// refusedRow reports whether the database refused the row itself (a constraint, a policy, a value that does not read),
// rather than failing for a reason of its own: no connection, a canceled request, a full disk.
func refusedRow(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && !slices.Contains([]string{"08", "40", "53", "57", "58", "XX"}, pg.Code[:min(2, len(pg.Code))])
}

// standsIn adds the workspace to those an account made by an import stands in for (ADR 0181); it changes no other account.
func standsIn(ctx context.Context, tx pgx.Tx, account, workspace uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE users SET import_workspaces = array_append(import_workspaces, $2) WHERE id = $1 AND import_workspaces IS NOT NULL`, account, workspace)
	return err
}

// assignIDs gives every archive id a new UUIDv7, in the same order as the archive's ids, so
// a check that compares two ids of a row (a relates link stores the lower id first) holds
// after the rewrite whatever order the rows come in (A12-1, ADR 0123).
func assignIDs(ids map[string]string) {
	old := make([]string, 0, len(ids))
	fresh := make([]string, 0, len(ids))
	for id := range ids {
		old = append(old, id)
		fresh = append(fresh, uuid.Must(uuid.NewV7()).String())
	}
	// Canonical lowercase text sorts as PostgreSQL compares uuid values (bytewise).
	slices.Sort(old)
	slices.Sort(fresh)
	for i, id := range old {
		ids[id] = fresh[i]
	}
}
