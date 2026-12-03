-- +goose Up
CREATE TABLE issue_comments (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  parent_id uuid,
  author_id uuid NOT NULL REFERENCES users (id),
  body jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  deleted_at timestamptz,
  PRIMARY KEY (org_id, issue_id, id),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, issue_id, parent_id) REFERENCES issue_comments (org_id, issue_id, id),
  CHECK (parent_id <> id),
  CHECK ((body IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX comments_by_parent ON issue_comments (org_id, issue_id, parent_id, id);

CREATE TABLE comment_revisions (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  version bigint NOT NULL,
  body jsonb NOT NULL,
  edited_by uuid NOT NULL REFERENCES users (id),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, issue_id, comment_id, version),
  FOREIGN KEY (org_id, issue_id, comment_id) REFERENCES issue_comments (org_id, issue_id, id)
);

CREATE TABLE document_mentions (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  comment_id uuid,
  user_id uuid NOT NULL REFERENCES users (id),
  UNIQUE NULLS NOT DISTINCT (org_id, issue_id, comment_id, user_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, issue_id, comment_id) REFERENCES issue_comments (org_id, issue_id, id)
);

CREATE TABLE issue_activity (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  actor_id uuid NOT NULL REFERENCES users (id),
  kind text NOT NULL,
  version bigint NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, issue_id, id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);

CREATE TABLE issue_attachments (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  uploader_id uuid NOT NULL REFERENCES users (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  media_type text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','staged','ready','deleting','deleted')),
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz DEFAULT statement_timestamp() + interval '30 minutes',
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  CHECK ((expires_at IS NOT NULL) = (state IN ('pending','staged')))
);
CREATE INDEX issue_attachment_list ON issue_attachments (org_id, issue_id, id) WHERE state = 'ready';
CREATE INDEX attachment_quota ON issue_attachments (org_id) INCLUDE (byte_size) WHERE state <> 'deleted';

CREATE TABLE collaboration_receipts (
  org_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users (id),
  operation text NOT NULL,
  request_key text NOT NULL,
  digest bytea NOT NULL CHECK (length(digest) = 32),
  issue_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  version bigint NOT NULL,
  PRIMARY KEY (org_id, actor_id, operation, request_key),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['issue_comments','comment_revisions','document_mentions','issue_activity','issue_attachments','collaboration_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT ON comment_revisions, issue_activity, collaboration_receipts TO schoty_app;
GRANT SELECT, INSERT, UPDATE ON issue_comments, issue_attachments TO schoty_app;
GRANT SELECT, INSERT, DELETE ON document_mentions TO schoty_app;

-- +goose Down
DROP TABLE collaboration_receipts, issue_attachments, issue_activity, document_mentions, comment_revisions, issue_comments;
