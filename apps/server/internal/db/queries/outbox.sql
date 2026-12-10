-- name: AppendTenantEvent :one
INSERT INTO outbox_events (workspace_id, type, resource_type, resource_id, version)
VALUES ($1, $2, $3, $4, $5)
RETURNING seq;

-- name: StageOutboxDispatch :exec
INSERT INTO outbox_dispatches (workspace_id, event_seq)
SELECT e.workspace_id, e.seq FROM outbox_events e WHERE e.workspace_id = $1 AND e.seq = $2
ON CONFLICT ON CONSTRAINT outbox_dispatches_pkey DO NOTHING;

-- name: ListStagedOutboxEvents :many
SELECT d.position, e.event_id, e.type, e.resource_type, e.resource_id, e.version, e.occurred_at, e.project_id
FROM outbox_dispatches d
JOIN outbox_events e ON e.workspace_id = d.workspace_id AND e.seq = d.event_seq
WHERE d.workspace_id = sqlc.arg(workspace_id) AND d.position > sqlc.arg(after_position)
ORDER BY d.position LIMIT sqlc.arg(page_size);

-- name: LockOutboxRecipient :one
SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.id = sqlc.arg(session_id) AND s.user_id = sqlc.arg(user_id)
  AND u.status = 'active' AND s.revoked_at IS NULL AND NOT s.mfa_pending
  AND LEAST(s.idle_expires_at, s.absolute_expires_at) > clock_timestamp()
  AND (s.kind = 'browser' OR sqlc.narg(access_expires_at)::timestamptz > clock_timestamp())
FOR SHARE OF s, u;

-- name: OutboxHeadPosition :one
SELECT COALESCE(max(position), 0)::bigint FROM outbox_dispatches WHERE workspace_id = $1;
