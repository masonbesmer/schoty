-- +goose Up
-- V4-2 review fixes (ADR 0045).
-- A settled actual can exceed its estimate and push spend past a limit: the budget
-- records when that last happened.
ALTER TABLE ai_budgets ADD COLUMN breached_at timestamptz;

-- Spend sums read only live reservations of one organization and scope.
DROP INDEX ai_reservations_period;
CREATE INDEX ai_reservations_spend ON ai_reservations (org_id, created_at) WHERE status <> 'released';
CREATE INDEX ai_reservations_spend_project ON ai_reservations (org_id, project_id, created_at) WHERE status <> 'released' AND project_id IS NOT NULL;
CREATE INDEX ai_reservations_spend_user ON ai_reservations (org_id, user_id, created_at) WHERE status <> 'released' AND user_id IS NOT NULL;
CREATE INDEX ai_reservations_spend_agent ON ai_reservations (org_id, agent_id, created_at) WHERE status <> 'released' AND agent_id IS NOT NULL;
CREATE INDEX ai_reservations_open ON ai_reservations (created_at) WHERE status = 'reserved';

-- The reconciler finds model call reservations left open (a crash between reservation
-- and settlement) across organizations, then settles each inside its organization's
-- scope. Only identifiers leave this function.
-- +goose StatementBegin
CREATE FUNCTION stale_ai_reservations(older_than interval, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM ai_reservations r
  WHERE r.status = 'reserved' AND r.subject_kind = 'model_invocation' AND r.created_at < now() - older_than
  ORDER BY r.created_at LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION stale_ai_reservations(interval, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stale_ai_reservations(interval, integer) TO schoty_app;

-- +goose Down
DROP FUNCTION stale_ai_reservations(interval, integer);
DROP INDEX ai_reservations_open, ai_reservations_spend_agent, ai_reservations_spend_user, ai_reservations_spend_project, ai_reservations_spend;
CREATE INDEX ai_reservations_period ON ai_reservations (org_id, created_at);
ALTER TABLE ai_budgets DROP COLUMN breached_at;
