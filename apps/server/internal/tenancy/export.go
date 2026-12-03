package tenancy

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ExportFormat identifies the organization export. Bump ExportVersion on any
// incompatible change to the line shapes or table contents.
const (
	ExportFormat  = "schoty-org-export"
	ExportVersion = 1
)

// exportTables are exported in this order (parents before children). Anything not
// listed is not exported; ExportExcluded says why for the tables that hold org data.
var exportTables = []struct{ name, where string }{
	{"organizations", "id = $1"},
	{"org_memberships", "org_id = $1"},
	{"teams", "org_id = $1"},
	{"team_memberships", "org_id = $1"},
	{"projects", "org_id = $1"},
	{"project_counters", "org_id = $1"},
	{"project_grants", "org_id = $1"},
	{"issue_types", "true"},
	{"org_issue_types", "org_id = $1"},
	{"project_type_configs", "org_id = $1"},
	{"labels", "org_id = $1"},
	{"custom_field_defs", "org_id = $1"},
	{"custom_field_options", "org_id = $1"},
	{"field_bindings", "org_id = $1"},
	{"workflows", "org_id = $1"},
	{"workflow_versions", "org_id = $1"},
	{"issues", "org_id = $1"},
	{"issue_aliases", "org_id = $1"},
	{"issue_assignees", "org_id = $1"},
	{"issue_labels", "org_id = $1"},
	{"issue_field_values", "org_id = $1"},
	{"issue_field_option_values", "org_id = $1"},
	{"issue_field_user_values", "org_id = $1"},
	{"issue_relations", "org_id = $1"},
	{"issue_comments", "org_id = $1"},
	{"comment_revisions", "org_id = $1"},
	{"issue_activity", "org_id = $1"},
	{"issue_attachments", "org_id = $1 AND state = 'ready'"},
	{"saved_views", "org_id = $1 AND scope <> 'personal'"},
	{"board_columns", "org_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE org_id = $1 AND scope <> 'personal')"},
	{"column_status_mappings", "org_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE org_id = $1 AND scope <> 'personal')"},
	{"board_ranks", "org_id = $1 AND view_id IN (SELECT id FROM saved_views WHERE org_id = $1 AND scope <> 'personal')"},
	{"git_repositories", "org_id = $1"},
	{"project_repositories", "org_id = $1"},
	{"git_links", "org_id = $1"},
}

// ExportExcluded documents organization data that the export leaves out.
var ExportExcluded = []struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}{
	{"users", "Only id, display name, email, and status of organization members are exported (table members); never credentials, sessions, or second factors."},
	{"attachment contents", "issue_attachments is a manifest (name, size, SHA-256, media type). Download each file through the attachment API."},
	{"saved_views (personal)", "Personal views are private to their owners."},
	{"org_invites", "Open invitations carry secret token hashes."},
	{"git_connections, git_deliveries", "Connections hold sealed credentials and webhook secrets; deliveries are replay protection. Repositories, mappings, and links are exported."},
	{"audit_events", "The security audit log is instance data, not organization content."},
	{"outbox_events, outbox_dispatches", "Event delivery state."},
	{"document_mentions", "Derived from descriptions and comments."},
	{"issue_mutation_receipts, workflow_mutation_receipts, collaboration_receipts, view_creation_receipts", "Request idempotency records."},
}

// BeginExport authorizes an organization owner or admin and records the export in the
// audit log. The returned function streams NDJSON from one repeatable-read snapshot and
// re-checks access inside that snapshot.
func (s *Service) BeginExport(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, appVersion string) (func(context.Context, io.Writer) error, error) {
	err := s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		target, details := org.String(), []byte(`{"format":"`+ExportFormat+`","version":1}`)
		row := sqlcdb.InsertAuditParams{ActorUserID: &actor, OrgID: &org, Action: "organization.exported",
			TargetType: new(string), TargetID: &target, Details: details}
		*row.TargetType = "organization"
		if meta.IP.IsValid() {
			row.ClientIp = &meta.IP
		}
		if meta.RequestID != "" {
			row.RequestID = &meta.RequestID
		}
		return q.InsertAudit(ctx, row)
	})
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, out io.Writer) error {
		tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
		if err := db.ScopeOrg(ctx, tx, org); err != nil {
			return err
		}
		if _, err := managedOrganization(ctx, s.tenantTx(tx), actor, org); err != nil {
			return err
		}
		w := bufio.NewWriterSize(out, 64<<10)
		enc := json.NewEncoder(w)
		if err := enc.Encode(map[string]any{"kind": "header", "format": ExportFormat, "version": ExportVersion,
			"exportedAt": time.Now().UTC(), "appVersion": appVersion, "schemaVersion": db.LatestVersion(), "organizationId": org,
			"excluded": ExportExcluded}); err != nil {
			return err
		}
		counts := map[string]int{}
		emit := func(table, query string) error {
			rows, err := tx.Query(ctx, query, org)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var row json.RawMessage
				if err := rows.Scan(&row); err != nil {
					return err
				}
				if err := enc.Encode(map[string]any{"kind": "row", "table": table, "row": row}); err != nil {
					return err
				}
				counts[table]++
			}
			return rows.Err()
		}
		if err := emit("members", `SELECT jsonb_build_object('id', u.id, 'displayName', u.display_name, 'email', u.email, 'status', u.status)
			FROM org_memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.id`); err != nil {
			return err
		}
		for _, t := range exportTables {
			name := pgx.Identifier{t.name}.Sanitize()
			if err := emit(t.name, `SELECT to_jsonb(t) FROM `+name+` t WHERE `+t.where+` AND $1::uuid IS NOT NULL`); err != nil {
				return err
			}
		}
		if err := enc.Encode(map[string]any{"kind": "footer", "rows": counts}); err != nil {
			return err
		}
		return w.Flush()
	}, nil
}

// Usage is attachment storage counted against the organization quota.
type Usage struct{ AttachmentBytes, QuotaBytes, MaxFileBytes int64 }

// OrganizationUsage reports quota use to an organization owner or admin.
func (s *Service) OrganizationUsage(ctx context.Context, actor, org uuid.UUID) (Usage, error) {
	if s.attachments == nil {
		return Usage{}, ErrStorageUnavailable
	}
	u := Usage{QuotaBytes: s.attachments.QuotaBytes, MaxFileBytes: s.attachments.MaxBytes}
	err := s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		var err error
		u.AttachmentBytes, err = q.AttachmentQuotaBytes(ctx, org)
		return err
	})
	return u, err
}
