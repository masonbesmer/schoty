-- +goose Up
-- Recurring issues (V2-2, ADR 0035).
CREATE TABLE recurrence_rules (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  template_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES users (id),
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  interval_count integer NOT NULL CHECK (interval_count BETWEEN 1 AND 365),
  by_day smallint[] NOT NULL DEFAULT '{}' CHECK (cardinality(by_day) <= 7 AND by_day <@ '{0,1,2,3,4,5,6}'),
  by_month_day smallint[] NOT NULL DEFAULT '{}' CHECK (cardinality(by_month_day) <= 31),
  start_date date NOT NULL,
  local_time time NOT NULL CHECK (date_trunc('minute', local_time) = local_time),
  time_zone text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused')),
  pause_reason text CHECK (pause_reason IN ('manual', 'owner_lost_access', 'template_invalid')),
  next_date date,
  next_at timestamptz,
  last_date date,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, template_id) REFERENCES issue_templates (org_id, id),
  CHECK ((state = 'active') = (pause_reason IS NULL)),
  CHECK (state = 'paused' OR (next_date IS NOT NULL AND next_at IS NOT NULL))
);
CREATE INDEX recurrence_rules_by_project ON recurrence_rules (org_id, project_id, id);
CREATE INDEX recurrence_rules_due ON recurrence_rules (next_at) WHERE state = 'active';

-- One row per rule and local occurrence date: the uniqueness that keeps retries,
-- restarts and concurrent workers from creating a second issue.
CREATE TABLE recurrence_occurrences (
  org_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  occurrence_date date NOT NULL,
  occurs_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('created', 'skipped')),
  issue_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, rule_id, occurrence_date),
  FOREIGN KEY (org_id, rule_id) REFERENCES recurrence_rules (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  CHECK ((state = 'created') = (issue_id IS NOT NULL))
);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recurrence_rules','recurrence_occurrences'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON recurrence_rules, recurrence_occurrences TO schoty_app;

-- The job finds due rules across organizations, then works inside each organization's
-- scope. Only identifiers leave this function.
-- +goose StatementBegin
CREATE FUNCTION due_recurrence_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM recurrence_rules r
  WHERE r.state = 'active' AND r.next_at <= at
  ORDER BY r.next_at LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_recurrence_rules(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_recurrence_rules(timestamptz, integer) TO schoty_app;

-- +goose Down
DROP FUNCTION due_recurrence_rules(timestamptz, integer);
DROP TABLE recurrence_occurrences, recurrence_rules;
