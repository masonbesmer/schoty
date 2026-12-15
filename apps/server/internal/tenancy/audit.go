package tenancy

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrInvalidAuditQuery is a bad cursor, a limit outside 1–200 or an oversized filter (ADR 0054).
var ErrInvalidAuditQuery = errors.New("tenancy: invalid audit query")

// AuditFilter narrows an audit page; nil fields do not filter.
type AuditFilter struct {
	Actor        *uuid.UUID
	ActionPrefix *string
	TargetType   *string
	From, To     *time.Time
}

// ListWorkspaceAuditEvents pages the workspace's audit events, newest first, for its
// owners and admins, without client addresses. The actor's display name is shown while
// the actor is a member, or an instance administrator, who may act in a workspace without
// joining it (ADR 0082); such an actor is marked (ADR 0098).
func (s *Service) ListWorkspaceAuditEvents(ctx context.Context, actor, workspace uuid.UUID, f AuditFilter, cursor *string, limit int32) (api.AuditEventPage, error) {
	var page api.AuditEventPage
	if err := checkAuditQuery(f, limit); err != nil {
		return page, err
	}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		var err error
		page, err = auditPage(ctx, q.tx, `m.user_id IS NULL AND u.id IS NOT NULL`, `LEFT JOIN workspace_memberships m ON m.workspace_id = a.workspace_id AND m.user_id = a.actor_user_id
			LEFT JOIN users u ON u.id = a.actor_user_id AND (m.user_id IS NOT NULL OR u.is_instance_admin) WHERE a.workspace_id = $1`, workspace, f, cursor, limit)
		// Client addresses stay with instance administrators (ADR 0054).
		for i := range page.Items {
			page.Items[i].ClientIp = nil
		}
		return err
	})
	return page, err
}

// ListInstanceAuditEvents pages instance-level audit events (no workspace), newest
// first. The caller must already be an instance administrator.
func (s *Service) ListInstanceAuditEvents(ctx context.Context, f AuditFilter, cursor *string, limit int32) (api.AuditEventPage, error) {
	var page api.AuditEventPage
	if err := checkAuditQuery(f, limit); err != nil {
		return page, err
	}
	// No workspace scope: RLS shows only rows whose workspace_id is NULL.
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		page, err = auditPage(ctx, tx, `false`, `LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.workspace_id IS NULL AND $1::uuid IS NULL`, nil, f, cursor, limit)
		return err
	})
	return page, err
}

func checkAuditQuery(f AuditFilter, limit int32) error {
	if limit < 1 || limit > 200 {
		return ErrInvalidAuditQuery
	}
	for _, v := range []*string{f.ActionPrefix, f.TargetType} {
		if v != nil && (*v == "" || len(*v) > 100 || !utf8.ValidString(*v) || strings.ContainsRune(*v, 0)) {
			return ErrInvalidAuditQuery
		}
	}
	return nil
}

// auditPage runs one keyset page ordered by (occurred_at, id) descending. from joins users
// as u (for the display name) and filters a.workspace_id by $1; instanceAdmin is the SQL
// condition that marks an actor named as an instance administrator.
func auditPage(ctx context.Context, tx pgx.Tx, instanceAdmin, from string, workspace any, f AuditFilter, cursor *string, limit int32) (api.AuditEventPage, error) {
	page := api.AuditEventPage{Items: []api.AuditEvent{}}
	var at *time.Time
	var after *uuid.UUID
	if cursor != nil {
		t, id, err := decodeAuditCursor(*cursor)
		if err != nil {
			return page, err
		}
		at, after = &t, &id
	}
	// A generic plan would turn the optional filters and the keyset condition into a
	// filter step; a custom plan keeps the cursor an index condition (ADR 0054).
	if _, err := tx.Exec(ctx, `SET LOCAL plan_cache_mode = force_custom_plan`); err != nil {
		return page, err
	}
	rows, err := tx.Query(ctx, `SELECT a.id, a.occurred_at, a.actor_user_id, u.display_name, `+instanceAdmin+`, a.action, a.target_type, a.target_id,
			host(a.client_ip), a.request_id, a.details
		FROM audit_events a `+from+`
		AND ($2::uuid IS NULL OR a.actor_user_id = $2)
		AND ($3::text IS NULL OR starts_with(a.action, $3))
		AND ($4::text IS NULL OR a.target_type = $4)
		AND ($5::timestamptz IS NULL OR a.occurred_at >= $5)
		AND ($6::timestamptz IS NULL OR a.occurred_at < $6)
		AND ($7::timestamptz IS NULL OR (a.occurred_at, a.id) < ($7, $8::uuid))
		ORDER BY a.occurred_at DESC, a.id DESC LIMIT $9`,
		workspace, f.Actor, f.ActionPrefix, f.TargetType, f.From, f.To, at, after, limit+1)
	if err != nil {
		return page, err
	}
	page.Items, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.AuditEvent, error) {
		var e api.AuditEvent
		var admin bool
		err := r.Scan(&e.Id, &e.OccurredAt, &e.ActorId, &e.ActorDisplayName, &admin, &e.Action, &e.TargetType, &e.TargetId,
			&e.ClientIp, &e.RequestId, &e.Details)
		if admin {
			e.ActorInstanceAdmin = &admin
		}
		return e, err
	})
	if err != nil {
		return page, err
	}
	if len(page.Items) > int(limit) {
		page.Items = page.Items[:limit]
		last := page.Items[limit-1]
		page.NextCursor = encodeAuditCursor(last.OccurredAt, last.Id)
	}
	return page, nil
}

// An audit cursor is the last row's occurred_at (Unix microseconds) and id, base64url.
func encodeAuditCursor(t time.Time, id uuid.UUID) *string {
	raw := binary.BigEndian.AppendUint64(nil, uint64(t.UnixMicro()))
	value := base64.RawURLEncoding.EncodeToString(append(raw, id[:]...))
	return &value
}

func decodeAuditCursor(cursor string) (time.Time, uuid.UUID, error) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil || len(raw) != 24 {
		return time.Time{}, uuid.Nil, ErrInvalidAuditQuery
	}
	t := time.UnixMicro(int64(binary.BigEndian.Uint64(raw))).UTC()
	if t.Year() < 1 || t.Year() > 9999 {
		return time.Time{}, uuid.Nil, ErrInvalidAuditQuery
	}
	return t, uuid.UUID(raw[8:]), nil
}
