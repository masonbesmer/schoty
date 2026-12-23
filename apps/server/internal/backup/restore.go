package backup

import (
	"bytes"
	"context"
	"crypto/hmac"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"syscall"

	"schoty/internal/db"

	"filippo.io/age"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// outboundJobKinds are the River job kinds that send outside the installation: plugin
// and automation webhooks, notification email, push and Live Activity updates. A restore
// deletes their queued jobs (V9 FS-2); kinds that only touch this database stay.
var outboundJobKinds = []string{"schoty_plugin_webhook", "schoty_automation_run", "schoty_automation_schedule",
	"schoty_notification_email", "schoty_push_notification", "schoty_push_live_activity"}

// internalJobKinds stay queued across a restore: they touch only this database, or reach
// out only for something restore pauses (Git polling of paused connections, recurrences).
// Every job kind must be in one of the two lists (TestEveryJobKindIsClassified).
var internalJobKinds = []string{"schoty_outbox_dispatch", "schoty_agent_reaper", "schoty_ai_stale_reservations", "schoty_recurrence",
	"schoty_sweep_push_tokens", "schoty_attachment_cleanup", "schoty_attachment_purge", "schoty_git_poll", "schoty_backup_tick",
	"schoty_import_cleanup"}

// Opener returns a fresh reader over the archive; restore reads it twice
// (verify, then apply).
type Opener func() (io.ReadCloser, error)

// Verify reads the whole archive and checks every entry against the manifest.
func Verify(open Opener, identities []age.Identity) (*Manifest, error) {
	r, err := open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	m, _, err := scan(r, identities, nil)
	return m, err
}

// Authenticate checks that m was written by the instance holding key: the master key
// check, then the manifest MAC (which covers every entry's checksum).
func Authenticate(m *Manifest, key []byte) error {
	switch {
	case masterKeyCheck(key) != m.MasterKeyCheck:
		return ErrMasterKey
	case m.ManifestMAC == "":
		return ErrUnauthenticated
	case !hmac.Equal([]byte(m.ManifestMAC), []byte(manifestMAC(key, *m))):
		return fmt.Errorf("%w: manifest authentication failed", ErrCorrupt)
	}
	return nil
}

func verifyRaw(open Opener, identities []age.Identity, visit func(entry) error) (*Manifest, []byte, error) {
	r, err := open()
	if err != nil {
		return nil, nil, err
	}
	defer r.Close()
	return scan(r, identities, visit)
}

// Target is an installation to restore into. It must never have been set up (no
// users) and its attachment root must be empty; restore never overwrites data.
type Target struct {
	Owner          *pgxpool.Pool // bypasses row-level security
	AppRole        string        // the runtime role; any session of it means a server is running
	AttachmentRoot string
	MasterKey      []byte
	Identities     []age.Identity
	KeepSessions   bool // default: sign everyone out and drop outstanding auth codes
	// AllowUnauthenticated accepts an archive without manifest_mac (written before the
	// 2026-12-02 security review). Only for archives the operator knows are genuine.
	AllowUnauthenticated bool
}

// Restore verifies the archive, recreates its schema version, loads every table and
// object in one database transaction, checks integrity, then migrates to this binary's
// schema. On failure the database transaction rolls back and written objects are removed.
func Restore(ctx context.Context, open Opener, t Target) (*Manifest, error) {
	m, raw, err := verifyRaw(open, t.Identities, nil)
	if err != nil {
		return nil, err
	}
	if m.SchemaVersion > db.LatestVersion() {
		return nil, fmt.Errorf("%w: schema %d, binary supports %d", ErrUnsupported, m.SchemaVersion, db.LatestVersion())
	}
	if err := Authenticate(m, t.MasterKey); err != nil && !(errors.Is(err, ErrUnauthenticated) && t.AllowUnauthenticated) {
		return nil, err
	}
	if err := checkTargetDB(ctx, t.Owner, t.AppRole, m); err != nil {
		return nil, err
	}
	if err := checkTargetFiles(t.AttachmentRoot, m); err != nil {
		return nil, err
	}
	if err := db.MigrateTo(ctx, t.Owner, m.SchemaVersion, m.RiverVersion); err != nil {
		return nil, err
	}

	root, err := os.OpenRoot(t.AttachmentRoot)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var written []string
	dirs := map[string]bool{}
	ok := false
	defer func() {
		if ok {
			return
		}
		for _, name := range written {
			_ = root.Remove(name)
		}
		for dir := range dirs {
			_ = root.Remove(dir)
		}
	}()

	err = pgx.BeginFunc(ctx, t.Owner, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SET LOCAL row_security = off`); err != nil {
			return err
		}
		current, err := tables(ctx, tx)
		if err != nil {
			return err
		}
		if !sameTables(current, m.Tables) {
			return fmt.Errorf("%w: tables differ from schema %d", ErrCorrupt, m.SchemaVersion)
		}
		// Migrations seed rows (instance settings, built-in types); the archive replaces them.
		// User triggers that seed on insert stay off while restored rows load.
		names := make([]string, len(current))
		for i, c := range current {
			names[i] = pgx.Identifier{c.Name}.Sanitize()
		}
		if _, err := tx.Exec(ctx, `TRUNCATE `+strings.Join(names, ", ")); err != nil {
			return err
		}
		for _, n := range names {
			if _, err := tx.Exec(ctx, `ALTER TABLE `+n+` DISABLE TRIGGER USER`); err != nil {
				return err
			}
		}
		byName := map[string]Table{}
		for _, tb := range m.Tables {
			byName[tb.Name] = tb
		}
		_, again, err := verifyRaw(open, t.Identities, func(e entry) error {
			if e.Table != "" {
				tb := byName[e.Table]
				tag, err := tx.Conn().PgConn().CopyFrom(ctx, e.Body, "COPY "+pgx.Identifier{tb.Name}.Sanitize()+" ("+columnList(tb.Columns)+") FROM STDIN")
				if err != nil {
					return fmt.Errorf("load %s: %w", tb.Name, err)
				}
				if tag.RowsAffected() != tb.Rows {
					return fmt.Errorf("%w: %s loaded %d rows, manifest says %d", ErrCorrupt, tb.Name, tag.RowsAffected(), tb.Rows)
				}
				return nil
			}
			if dir := e.Workspace.String(); !dirs[dir] {
				if err := root.Mkdir(dir, 0700); err != nil {
					return err
				}
				dirs[dir] = true
			}
			name := e.Workspace.String() + "/" + e.ID.String() + ".blob"
			f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return err
			}
			written = append(written, name)
			_, err = io.Copy(f, e.Body)
			if err == nil {
				err = f.Sync()
			}
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			return err
		})
		if err != nil {
			return err
		}
		if !bytes.Equal(raw, again) {
			return fmt.Errorf("%w: archive changed during restore", ErrCorrupt)
		}
		// Deferred foreign keys (issue_field_values) leave trigger events pending, and
		// ALTER TABLE refuses a table with pending events (SQLSTATE 55006): check them now.
		if _, err := tx.Exec(ctx, `SET CONSTRAINTS ALL IMMEDIATE`); err != nil {
			return err
		}
		for _, n := range names {
			if _, err := tx.Exec(ctx, `ALTER TABLE `+n+` ENABLE TRIGGER USER`); err != nil {
				return err
			}
		}
		for _, s := range m.Sequences {
			if _, err := tx.Exec(ctx, `SELECT setval($1::regclass, $2, $3)`, pgx.Identifier{s.Name}.Sanitize(), s.LastValue, s.IsCalled); err != nil {
				return fmt.Errorf("sequence %s: %w", s.Name, err)
			}
		}
		if err := checkAttachments(ctx, tx, m); err != nil {
			return err
		}
		// Restored GitHub connections stay paused until an administrator confirms that
		// polling and webhooks from this installation are wanted (ADR 0029).
		if _, ok := byName["git_connections"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE git_connections SET paused = true`); err != nil {
				return fmt.Errorf("pause git connections: %w", err)
			}
		}
		// Plugins and public boards reach outside the installation: restored installs stay
		// disabled until an administrator enables them, their queued deliveries are
		// dropped, and publications stay revoked until a publisher reactivates them (same
		// URL). Archives older than schema 40 have neither table (V6-7 F3).
		if _, ok := byName["plugin_installs"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE users u SET status = 'disabled', updated_at = now() FROM plugin_installs p
					WHERE u.id = p.user_id AND p.enabled;
				UPDATE plugin_installs SET enabled = false, version = version + 1, updated_at = now() WHERE enabled;
				UPDATE plugin_deliveries SET status = 'dropped', updated_at = now() WHERE status IN ('pending', 'retrying')`); err != nil {
				return fmt.Errorf("disable plugins: %w", err)
			}
		}
		// Automation rules, notification email, push and Live Activity updates also reach
		// outside: enabled rules are disabled ('manual', an administrator re-enables them),
		// their unfinished runs canceled, pending email dropped and the queued jobs that
		// would send anything deleted. Internal maintenance jobs stay (V9 FS-2).
		if _, ok := byName["automation_rules"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE automation_rules SET enabled = false, disabled_reason = 'manual', next_run_at = NULL,
					version = version + 1, updated_at = now() WHERE enabled;
				UPDATE automation_runs SET status = 'canceled', finished_at = now(),
					error = 'Unfinished when the restored archive was written; restored rules start disabled.'
					WHERE status IN ('queued', 'running', 'waiting')`); err != nil {
				return fmt.Errorf("disable automation: %w", err)
			}
		}
		// Recurring issues would catch up and notify (email, push): paused as an import
		// leaves them; resuming schedules from now.
		if _, ok := byName["recurrence_rules"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE recurrence_rules SET state = 'paused', pause_reason = 'manual', next_date = NULL, next_at = NULL,
					version = version + 1, updated_at = now() WHERE state = 'active'`); err != nil {
				return fmt.Errorf("pause recurrences: %w", err)
			}
		}
		if _, ok := byName["notifications"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE notifications SET email_state = 'dropped' WHERE email_state = 'pending'`); err != nil {
				return fmt.Errorf("drop pending email: %w", err)
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM river_job WHERE kind = ANY($1)`, outboundJobKinds); err != nil {
			return fmt.Errorf("drop outbound jobs: %w", err)
		}
		if _, ok := byName["publications"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE publications SET active = false, version = version + 1, updated_at = now() WHERE active`); err != nil {
				return fmt.Errorf("revoke publications: %w", err)
			}
		}
		// The archive was written while its own run (and possibly a queued one) was active.
		// Archives older than schema 15 have no run history; the table appears later.
		if _, ok := byName["backup_runs"]; ok {
			if _, err := tx.Exec(ctx, `UPDATE backup_runs SET state = 'interrupted', finished_at = now(), error = $1
				WHERE state IN ('queued', 'running')`, restoredActive); err != nil {
				return fmt.Errorf("close backup runs: %w", err)
			}
		}
		if !t.KeepSessions {
			if _, err := tx.Exec(ctx, `DELETE FROM sessions; DELETE FROM auth_codes`); err != nil {
				return fmt.Errorf("revoke sessions: %w", err)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for dir := range dirs {
		if d, err := root.Open(dir); err == nil {
			_ = d.Sync()
			d.Close()
		}
	}
	ok = true
	if err := db.Migrate(ctx, t.Owner); err != nil {
		return m, fmt.Errorf("restored schema %d, but upgrading to %d failed: %w", m.SchemaVersion, db.LatestVersion(), err)
	}
	return m, nil
}

func sameTables(a, b []Table) bool {
	if len(a) != len(b) {
		return false
	}
	cols := map[string][]string{}
	for _, t := range a {
		cols[t.Name] = t.Columns
	}
	for _, t := range b {
		c, ok := cols[t.Name]
		if !ok || !slices.Equal(c, t.Columns) {
			return false
		}
	}
	return true
}

// checkAttachments proves the restored rows and objects agree exactly.
func checkAttachments(ctx context.Context, tx pgx.Tx, m *Manifest) error {
	// The rows are still at the archive's schema: before 00060 (ADR 0083) the column was org_id.
	column := "workspace_id"
	if m.SchemaVersion < 60 {
		column = "org_id"
	}
	rows, err := tx.Query(ctx, `SELECT `+column+`, id, byte_size, sha256 FROM issue_attachments WHERE state IN ('staged', 'ready', 'deleting')`)
	if err != nil {
		return err
	}
	want := map[string]File{}
	for _, f := range m.Files {
		want[f.Path] = f
	}
	var workspace, id uuid.UUID
	var size int64
	var sum string
	n := 0
	if _, err := pgx.ForEachRow(rows, []any{&workspace, &id, &size, &sum}, func() error {
		n++
		f, ok := want[fileEntry(workspace, id)]
		if !ok || f.Size != size || f.SHA256 != sum {
			return fmt.Errorf("%w: attachment %s has no matching object", ErrCorrupt, id)
		}
		return nil
	}); err != nil {
		return err
	}
	if n != len(want) {
		return fmt.Errorf("%w: %d objects for %d attachment records", ErrCorrupt, len(want), n)
	}
	return nil
}

func checkTargetFiles(path string, m *Manifest) error {
	if err := os.MkdirAll(path, 0700); err != nil {
		return err
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return fmt.Errorf("%w: attachment directory %s has %d entries", ErrTargetInUse, path, len(entries))
	}
	var need uint64
	for _, f := range m.Files {
		need += uint64(f.Size)
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return err
	}
	if free := uint64(st.Bavail) * uint64(st.Bsize); free < need+need/10 {
		return fmt.Errorf("attachment directory has %d bytes free, restore needs about %d", free, need+need/10)
	}
	return nil
}

func checkTargetDB(ctx context.Context, owner *pgxpool.Pool, appRole string, m *Manifest) error {
	var running int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
		AND (usename = $1 OR application_name = $2)`, appRole, db.WorkerApplicationName).Scan(&running); err != nil {
		return err
	}
	if running > 0 {
		return fmt.Errorf("%w (%d sessions as %s or the backup worker); stop the server and the backup worker first", ErrTargetRunning, running, appRole)
	}
	var migrated bool
	if err := owner.QueryRow(ctx, `SELECT to_regclass('public.goose_db_version') IS NOT NULL`).Scan(&migrated); err != nil || !migrated {
		return err
	}
	var schema int64
	var users bool
	if err := owner.QueryRow(ctx, `SELECT COALESCE(max(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&schema); err != nil {
		return err
	}
	river, err := db.RiverVersion(ctx, owner)
	if err != nil {
		return err
	}
	if schema < 2 { // accounts arrive with migration 2
		return nil
	}
	if schema > m.SchemaVersion || river > m.RiverVersion {
		return fmt.Errorf("%w: database schema is newer than the archive; restore into a new empty database", ErrTargetInUse)
	}
	if err := owner.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users)`).Scan(&users); err != nil {
		return err
	}
	if users {
		return fmt.Errorf("%w: database has accounts; restore only into an installation that was never set up", ErrTargetInUse)
	}
	return nil
}
