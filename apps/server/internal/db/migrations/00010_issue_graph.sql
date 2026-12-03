-- +goose Up
ALTER TABLE issues
  ADD COLUMN parent_id uuid,
  ADD CONSTRAINT issues_org_project_id_unique UNIQUE (org_id, project_id, id),
  ADD CONSTRAINT issues_no_self_parent CHECK (parent_id <> id),
  ADD CONSTRAINT issues_parent_same_project FOREIGN KEY (org_id, project_id, parent_id)
    REFERENCES issues (org_id, project_id, id);
CREATE INDEX issues_direct_children ON issues (org_id, parent_id, id) WHERE parent_id IS NOT NULL;

CREATE TABLE issue_relations (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  kind text NOT NULL CHECK (kind IN ('blocks', 'relates', 'duplicates')),
  from_issue_id uuid NOT NULL,
  to_issue_id uuid NOT NULL,
  removed_at timestamptz,
  PRIMARY KEY (org_id, id),
  CHECK (from_issue_id <> to_issue_id),
  CHECK (kind <> 'relates' OR from_issue_id < to_issue_id),
  FOREIGN KEY (org_id, from_issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, to_issue_id) REFERENCES issues (org_id, id)
);
CREATE UNIQUE INDEX issue_relations_live_pairs
  ON issue_relations (org_id, kind, from_issue_id, to_issue_id) WHERE removed_at IS NULL;
CREATE INDEX issue_relations_live_from ON issue_relations (org_id, from_issue_id, id) WHERE removed_at IS NULL;
CREATE INDEX issue_relations_live_to ON issue_relations (org_id, to_issue_id, id) WHERE removed_at IS NULL;

ALTER TABLE issue_relations ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_relations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_relations TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (removed_at) ON issue_relations TO schoty_app;

ALTER TABLE issue_mutation_receipts ADD COLUMN relation_id uuid,
  ADD FOREIGN KEY (org_id, relation_id) REFERENCES issue_relations (org_id, id),
  ADD CHECK ((operation IN ('issue_relation.created', 'issue_relation.removed')) = (relation_id IS NOT NULL));

-- +goose Down
ALTER TABLE issue_mutation_receipts DROP COLUMN relation_id;
DROP TABLE issue_relations;
DROP INDEX issues_direct_children;
ALTER TABLE issues DROP COLUMN parent_id, DROP CONSTRAINT issues_org_project_id_unique;
