-- name: GetNotificationDeliveryScope :one
SELECT n.recipient_id, i.project_id, (i.deleted_at IS NOT NULL)::boolean AS trashed FROM notifications n
JOIN issues i ON (i.org_id, i.id) = (n.org_id, n.issue_id)
WHERE n.org_id = $1 AND n.id = $2 AND n.in_app;

-- name: GetAgentRunDeliveryScope :one
SELECT project_id FROM agent_runs WHERE org_id = $1 AND id = $2;
