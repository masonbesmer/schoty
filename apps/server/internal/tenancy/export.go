package tenancy

import (
	"archive/zip"
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ExportFormat identifies the workspace export. Bump ExportVersion on any
// incompatible change to the line shapes or table contents.
const (
	ExportFormat  = "schoty-workspace-export"
	ExportVersion = 2 // 2: templates, recurrence, people (ADR 0038)
)

// exportTables are exported in this order (parents before children). Within a table rows
// are in primary key order, except that a table with a parent_id column referencing
// itself (issues, issue_comments) lists every parent before its children (A12-1). Anything
// not listed is not exported; ExportExcluded says why for the tables that hold workspace data.
var exportTables = []struct{ name, where string }{
	{"workspaces", "id = $1"},
	{"workspace_memberships", "workspace_id = $1"},
	{"projects", "workspace_id = $1"},
	{"project_counters", "workspace_id = $1"},
	{"project_grants", "workspace_id = $1"},
	{"issue_types", "true"},
	{"workspace_issue_types", "workspace_id = $1"},
	// Workflows before the project type configurations that bind them.
	{"workflows", "workspace_id = $1"},
	{"workflow_versions", "workspace_id = $1"},
	{"project_type_configs", "workspace_id = $1"},
	{"labels", "workspace_id = $1"},
	{"custom_field_defs", "workspace_id = $1"},
	{"custom_field_options", "workspace_id = $1"},
	{"field_bindings", "workspace_id = $1"},
	{"milestones", "workspace_id = $1"},
	{"issues", "workspace_id = $1"},
	{"issue_aliases", "workspace_id = $1"},
	{"issue_assignees", "workspace_id = $1"},
	{"issue_labels", "workspace_id = $1"},
	{"issue_field_values", "workspace_id = $1"},
	{"issue_field_option_values", "workspace_id = $1"},
	{"issue_field_user_values", "workspace_id = $1"},
	{"issue_relations", "workspace_id = $1"},
	{"issue_comments", "workspace_id = $1"},
	{"issue_activity", "workspace_id = $1"},
	{"issue_status_changes", "workspace_id = $1"},
	{"issue_templates", "workspace_id = $1"},
	{"recurrence_rules", "workspace_id = $1"},
	{"recurrence_occurrences", "workspace_id = $1"},
	{"saved_views", "workspace_id = $1 AND scope <> 'personal'"},
	// After saved_views: board background images are attachments of a view (ADR 0061).
	{"issue_attachments", "workspace_id = $1 AND state = 'ready' AND (view_id IS NULL OR view_id IN (SELECT id FROM saved_views WHERE workspace_id = $1 AND scope <> 'personal'))"},
	{"board_columns", "workspace_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE workspace_id = $1 AND scope <> 'personal')"},
	{"column_status_mappings", "workspace_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE workspace_id = $1 AND scope <> 'personal')"},
	{"board_ranks", "workspace_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE workspace_id = $1 AND scope <> 'personal')"},
	{"dashboards", "workspace_id = $1 AND scope <> 'personal'"},
	{"git_repositories", "workspace_id = $1"},
	{"project_repositories", "workspace_id = $1"},
	{"git_links", "workspace_id = $1"},
}

// ExportExcluded documents workspace data that the export leaves out.
var ExportExcluded = []struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}{
	{"users", "Only id, display name, email, and status of workspace members are exported (table members), plus id and display name of former members whose work the export references (table people); never credentials, sessions, or second factors."},
	{"notifications, notification_preferences, notification_rules, issue_watchers, issue_unfollows", "Personal inbox state and notification settings (ADR 0056, ADR 0105)."},
	{"bulk_edit_receipts", "Request idempotency records."},
	{"reschedule_plans", "Reschedule previews that expire after 10 minutes (ADR 0049)."},
	{"attachment contents", "issue_attachments is a manifest (name, size, SHA-256, media type). The archive format (format=archive) includes the files."},
	{"saved_views (personal)", "Personal views, and their board background images, are private to their owners."},
	{"dashboards (personal)", "Personal dashboards are private to their owners. Widgets of exported dashboards that use a personal view keep its id, which does not exist after import, so they show as forbidden (ADR 0050)."},
	{"workspace_invites", "Open invitations carry secret token hashes."},
	{"automation_rules, automation_rule_versions, automation_runs, automation_steps", "Rules run as a person of the source server and may call its network; export them one at a time as JSON (ADR 0043)."},
	{"service_identities, api_tokens", "Service identities are exported as members (their users have kind service on this server only); tokens are credentials and are never exported (ADR 0044)."},
	{"model_providers, ai_budgets, ai_reservations, model_invocations", "Providers hold sealed API keys and endpoints of the source server; budgets and usage are its accounting (ADR 0045)."},
	{"agent_profiles, pipelines, pipeline_versions, agent_runs, agent_run_stages, agent_run_events, agent_run_usage, agent_approvals", "Agent profiles belong to service identities of the source server; runs, leases, usage and approvals are its execution records (ADR 0046)."},
	{"plugin_installs, plugin_deliveries", "Plugin installs hold sealed webhook secrets and belong to service identities and tokens of the source server; their deliveries are its logs. Install the plugins again after import (ADR 0053)."},
	{"publications", "Public board tokens are credentials of the source server; publish again after import. The workspace's publicBoards setting is not imported and starts off (ADR 0052)."},
	{"agent_run_live_activities", "ActivityKit push tokens belong to devices and sessions of the source server (ADR 0051)."},
	{"issue_approvals", "Approvals belong to an issue's current status and to members of the source server; approve again after import (ADR 0055)."},
	{"git_checks", "Individual CI checks are read again from the Git host; each link's combined CI status is exported."},
	{"git_connections, git_deliveries", "Connections hold sealed credentials and webhook secrets; deliveries are replay protection. Repositories, mappings, and links are exported."},
	{"git_link_dismissals", "Links someone removed, kept so the issue-key match does not add them again; links are not imported, so neither are these."},
	{"audit_events", "The security audit log is instance data, not workspace content."},
	{"outbox_events, outbox_dispatches", "Event delivery state."},
	{"document_mentions", "Derived from descriptions and comments."},
	{"comment_revisions", "Earlier versions of comments: text their authors changed or removed (ADR 0173)."},
	{"issue_references", "Derived from descriptions and comments; rebuilt on import (ADR 0060)."},
	{"issue_mutation_receipts, workflow_mutation_receipts, collaboration_receipts, view_creation_receipts", "Request idempotency records."},
	{"csv_imports", "CSV import idempotency records: file SHA-256 and created issue keys, no file contents (ADR 0058)."},
	{"import_progress", "How far a running import has come, kept for a day for the person who started it (ADR 0211)."},
}

// BeginExport authorizes a workspace owner or admin and records the export in the
// audit log. It returns the workspace's slug, for the file name, and a function that streams
// NDJSON from one repeatable-read snapshot and re-checks access inside that snapshot.
func (s *Service) BeginExport(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, appVersion string) (string, func(context.Context, io.Writer) error, error) {
	slug, err := s.auditExport(ctx, actor, workspace, meta, false)
	return slug, func(ctx context.Context, out io.Writer) error {
		return s.writeExport(ctx, actor, workspace, appVersion, out, nil)
	}, err
}

// auditExport authorizes and records an export before it starts: the entry says who asked for the data, also when
// the download then breaks off. It returns the workspace's slug.
func (s *Service) auditExport(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, archive bool) (slug string, err error) {
	err = s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, current Workspace) error {
		slug = current.Slug
		target, details := workspace.String(), fmt.Appendf(nil, `{"format":%q,"version":%d,"archive":%t}`, ExportFormat, ExportVersion, archive)
		row := sqlcdb.InsertAuditParams{ActorUserID: &actor, WorkspaceID: &workspace, Action: "workspace.exported",
			TargetType: new(string), TargetID: &target, Details: details}
		*row.TargetType = "workspace"
		meta.apply(&row)
		return q.InsertAudit(ctx, row)
	})
	return slug, err
}

// exportFile is an attachment the archive must carry.
type exportFile struct {
	ID       uuid.UUID `json:"id"`
	ByteSize int64     `json:"byte_size"`
	Sha256   string    `json:"sha256"`
}

// BeginArchiveExport is BeginExport as a ZIP with the attachment files (ADR 0038).
func (s *Service) BeginArchiveExport(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, appVersion string) (string, func(context.Context, io.Writer) error, error) {
	if s.attachments == nil {
		return "", nil, ErrStorageUnavailable
	}
	slug, err := s.auditExport(ctx, actor, workspace, meta, true)
	return slug, func(ctx context.Context, out io.Writer) error {
		z := zip.NewWriter(out)
		entry, err := z.CreateHeader(&zip.FileHeader{Name: "export.ndjson", Method: zip.Deflate, Modified: time.Now().UTC()})
		if err != nil {
			return err
		}
		var files []exportFile
		if err := s.writeExport(ctx, actor, workspace, appVersion, entry, func(f exportFile) { files = append(files, f) }); err != nil {
			return err
		}
		for _, f := range files {
			src, err := s.attachments.Read(workspace, f.ID, f.ByteSize)
			if err != nil {
				return fmt.Errorf("attachment %s: %w", f.ID, err)
			}
			w, err := z.CreateHeader(&zip.FileHeader{Name: "attachments/" + f.ID.String(), Method: zip.Store, Modified: time.Now().UTC()})
			if err == nil {
				hash := sha256.New()
				_, err = io.Copy(io.MultiWriter(w, hash), io.LimitReader(src, f.ByteSize))
				if err == nil && hex.EncodeToString(hash.Sum(nil)) != f.Sha256 {
					err = fmt.Errorf("attachment %s does not match its checksum", f.ID)
				}
			}
			src.Close()
			if err != nil {
				return err
			}
		}
		return z.Close()
	}, err
}

// writeExport streams NDJSON from one repeatable-read snapshot after re-checking access.
// file, when set, receives every exported ready attachment.
func (s *Service) writeExport(ctx context.Context, actor, workspace uuid.UUID, appVersion string, out io.Writer, file func(exportFile)) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if err := db.ScopeWorkspace(ctx, tx, workspace); err != nil {
		return err
	}
	if _, err := managedWorkspace(ctx, s.tenantTx(tx), actor, workspace); err != nil {
		return err
	}
	w := bufio.NewWriterSize(out, 64<<10)
	enc := json.NewEncoder(w)
	if err := enc.Encode(map[string]any{"kind": "header", "format": ExportFormat, "version": ExportVersion,
		"exportedAt": time.Now().UTC(), "appVersion": appVersion, "schemaVersion": db.LatestVersion(), "workspaceId": workspace,
		"excluded": ExportExcluded}); err != nil {
		return err
	}
	counts := map[string]int{}
	emit := func(table, query string) error {
		rows, err := tx.Query(ctx, query, workspace)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row json.RawMessage
			if err := rows.Scan(&row); err != nil {
				return err
			}
			if table == "issue_attachments" && file != nil {
				var f exportFile
				if err := json.Unmarshal(row, &f); err != nil {
					return err
				}
				file(f)
			}
			if err := enc.Encode(map[string]any{"kind": "row", "table": table, "row": row}); err != nil {
				return err
			}
			counts[table]++
		}
		return rows.Err()
	}
	if err := emit("members", `SELECT jsonb_build_object('id', u.id, 'displayName', u.display_name, 'email', u.email, 'status', u.status)
		FROM workspace_memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 ORDER BY u.id`); err != nil {
		return err
	}
	people, err := peopleQuery(ctx, tx)
	if err != nil {
		return err
	}
	if err := emit("people", people); err != nil {
		return err
	}
	for _, t := range exportTables {
		query, err := exportQuery(ctx, tx, t.name, t.where)
		if err != nil {
			return err
		}
		if err := emit(t.name, query); err != nil {
			return err
		}
	}
	if err := enc.Encode(map[string]any{"kind": "footer", "rows": counts}); err != nil {
		return err
	}
	return w.Flush()
}

// selfParents are the exported tables whose parent_id references a row of the same table.
var selfParents = map[string]bool{"issues": true, "issue_comments": true}

// exportQuery selects a table's rows in a fixed order: by primary key, and for a table
// in selfParents by depth first, so an importer inserting rows in file order always finds
// the parent already inserted, however the rows lie on disk (A12-1).
func exportQuery(ctx context.Context, tx pgx.Tx, table, where string) (string, error) {
	name := pgx.Identifier{table}.Sanitize()
	var key []string
	if err := tx.QueryRow(ctx, `SELECT coalesce(array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum)), '{}')
		FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
		WHERE i.indrelid = $1::regclass AND i.indisprimary`, name).Scan(&key); err != nil {
		return "", err
	}
	order := make([]string, 0, len(key)+1)
	for _, c := range key {
		order = append(order, "t."+pgx.Identifier{c}.Sanitize())
	}
	if len(order) == 0 {
		order = append(order, "t::text")
	}
	if !selfParents[table] {
		return `SELECT to_jsonb(t) FROM ` + name + ` t WHERE ` + where + ` AND $1::uuid IS NOT NULL ORDER BY ` + strings.Join(order, ", "), nil
	}
	// A row the tree does not reach (only possible in a damaged database) comes last, and
	// the importer refuses it rather than the export dropping it.
	return `WITH RECURSIVE depth AS (SELECT t.id, 0 AS n FROM ` + name + ` t WHERE ` + where + ` AND t.parent_id IS NULL
		UNION ALL SELECT t.id, d.n + 1 FROM ` + name + ` t JOIN depth d ON t.parent_id = d.id WHERE ` + where + `)
		SELECT to_jsonb(t) FROM ` + name + ` t LEFT JOIN depth d ON d.id = t.id WHERE ` + where + ` AND $1::uuid IS NOT NULL
		ORDER BY d.n NULLS LAST, ` + strings.Join(order, ", "), nil
}

// peopleQuery selects users that exported rows reference through a foreign key to
// users but who are no longer members, found from the catalog so new tables count too.
func peopleQuery(ctx context.Context, tx pgx.Tx) (string, error) {
	rows, err := tx.Query(ctx, `SELECT c.conrelid::regclass::text, a.attname FROM pg_constraint c
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
		WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND cardinality(c.conkey) = 1 ORDER BY 1, 2`)
	if err != nil {
		return "", err
	}
	type ref struct{ table, column string }
	refs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ref, error) {
		var x ref
		return x, r.Scan(&x.table, &x.column)
	})
	if err != nil {
		return "", err
	}
	var parts []string
	for _, r := range refs {
		for _, t := range exportTables {
			if t.name == r.table && t.where != "true" {
				parts = append(parts, `SELECT `+pgx.Identifier{r.column}.Sanitize()+` AS id FROM `+pgx.Identifier{t.name}.Sanitize()+
					` t WHERE `+t.where)
			}
		}
	}
	if len(parts) == 0 {
		return `SELECT NULL::jsonb WHERE false AND $1::uuid IS NOT NULL`, nil
	}
	return `SELECT jsonb_build_object('id', u.id, 'displayName', u.display_name) FROM users u WHERE u.id IN (` +
		strings.Join(parts, " UNION ") + `) AND u.id NOT IN (SELECT user_id FROM workspace_memberships WHERE workspace_id = $1) ORDER BY u.id`, nil
}

// Usage is attachment storage counted against the workspace quota.
type Usage struct{ AttachmentBytes, QuotaBytes, MaxFileBytes int64 }

// AttachmentMaxBytes is the per-file attachment limit, or 0 when attachment storage is not configured.
func (s *Service) AttachmentMaxBytes() int64 {
	if s.attachments == nil {
		return 0
	}
	return s.attachments.MaxBytes
}

// WorkspaceUsage reports quota use to a workspace owner or admin.
func (s *Service) WorkspaceUsage(ctx context.Context, actor, workspace uuid.UUID) (Usage, error) {
	if s.attachments == nil {
		return Usage{}, ErrStorageUnavailable
	}
	u := Usage{QuotaBytes: s.attachments.QuotaBytes, MaxFileBytes: s.attachments.MaxBytes}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		var err error
		u.AttachmentBytes, err = q.AttachmentQuotaBytes(ctx, workspace)
		return err
	})
	return u, err
}
