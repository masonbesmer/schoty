-- +goose Up
-- Soft delete (ADR 0081): an organization or project with deleted_at set is hidden at once.
-- db.ScopeOrg refuses a deleted organization, so no tenant row in it is visible; project
-- access ignores deleted projects; background jobs and public lookups skip both.
ALTER TABLE organizations ADD COLUMN deleted_at timestamptz;
ALTER TABLE projects ADD COLUMN deleted_at timestamptz;
GRANT UPDATE (deleted_at) ON organizations TO schoty_app;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_git_repositories(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM git_repositories r
  JOIN git_connections c ON (c.org_id, c.id) = (r.org_id, r.connection_id)
  WHERE NOT c.paused AND r.next_poll_at <= now() AND (r.rate_limited_until IS NULL OR r.rate_limited_until <= now())
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.next_poll_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION due_recurrence_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM recurrence_rules r
  WHERE r.state = 'active' AND r.next_at <= at
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (r.org_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION pending_notification_emails(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT n.org_id, n.id FROM notifications n WHERE n.email_state = 'pending'
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = n.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY n.id LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION due_automation_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM automation_rules r
  WHERE r.enabled AND r.next_run_at <= at
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (r.org_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_run_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION stale_ai_reservations(older_than interval, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM ai_reservations r
  WHERE r.status = 'reserved' AND r.subject_kind = 'model_invocation' AND r.created_at < now() - older_than
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.created_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION expired_agent_leases(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM agent_runs r
  WHERE r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND r.lease_expires_at < now()
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.lease_expires_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION expired_agent_approvals(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT a.org_id, a.id FROM agent_approvals a WHERE a.state = 'pending' AND a.expires_at < now()
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = a.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY a.expires_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION public_publication(hash bytea, public_slug text)
RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT p.org_id, p.id FROM publications p
  WHERE p.active AND p.deleted_at IS NULL AND (p.token_hash = hash OR p.slug = public_slug)
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = p.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (p.org_id, p.project_id) AND pr.deleted_at IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION api_token_principal(hash bytea)
RETURNS TABLE (id uuid, org_id uuid, user_id uuid, scopes text[], last_used_at timestamptz,
  run_id uuid, run_project uuid, run_tools text[], plan_hash bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT t.id, t.org_id, t.user_id, t.scopes, t.last_used_at, t.run_id, r.project_id, t.run_tools, t.plan_hash
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  LEFT JOIN agent_runs r ON r.org_id = t.org_id AND r.id = t.run_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
    AND (t.run_id IS NULL OR r.fence = t.run_fence AND r.state IN ('leased', 'running', 'waiting_approval') AND r.lease_expires_at > now())
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = t.org_id AND o.deleted_at IS NOT NULL)
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_git_repositories(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM git_repositories r
  JOIN git_connections c ON (c.org_id, c.id) = (r.org_id, r.connection_id)
  WHERE NOT c.paused AND r.next_poll_at <= now() AND (r.rate_limited_until IS NULL OR r.rate_limited_until <= now())
  ORDER BY r.next_poll_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION due_recurrence_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM recurrence_rules r
  WHERE r.state = 'active' AND r.next_at <= at
  ORDER BY r.next_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION pending_notification_emails(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT n.org_id, n.id FROM notifications n WHERE n.email_state = 'pending' ORDER BY n.id LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION due_automation_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM automation_rules r
  WHERE r.enabled AND r.next_run_at <= at ORDER BY r.next_run_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION stale_ai_reservations(older_than interval, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM ai_reservations r
  WHERE r.status = 'reserved' AND r.subject_kind = 'model_invocation' AND r.created_at < now() - older_than
  ORDER BY r.created_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION expired_agent_leases(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM agent_runs r
  WHERE r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND r.lease_expires_at < now()
  ORDER BY r.lease_expires_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION expired_agent_approvals(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT a.org_id, a.id FROM agent_approvals a WHERE a.state = 'pending' AND a.expires_at < now()
  ORDER BY a.expires_at LIMIT max_rows
$$;

CREATE OR REPLACE FUNCTION public_publication(hash bytea, public_slug text)
RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT p.org_id, p.id FROM publications p
  WHERE p.active AND p.deleted_at IS NULL AND (p.token_hash = hash OR p.slug = public_slug)
$$;

CREATE OR REPLACE FUNCTION api_token_principal(hash bytea)
RETURNS TABLE (id uuid, org_id uuid, user_id uuid, scopes text[], last_used_at timestamptz,
  run_id uuid, run_project uuid, run_tools text[], plan_hash bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT t.id, t.org_id, t.user_id, t.scopes, t.last_used_at, t.run_id, r.project_id, t.run_tools, t.plan_hash
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  LEFT JOIN agent_runs r ON r.org_id = t.org_id AND r.id = t.run_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
    AND (t.run_id IS NULL OR r.fence = t.run_fence AND r.state IN ('leased', 'running', 'waiting_approval') AND r.lease_expires_at > now())
$$;
-- +goose StatementEnd
REVOKE UPDATE (deleted_at) ON organizations FROM schoty_app;
ALTER TABLE projects DROP COLUMN deleted_at;
ALTER TABLE organizations DROP COLUMN deleted_at;
