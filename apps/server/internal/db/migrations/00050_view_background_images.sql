-- +goose Up
-- V8-2 board background images (ADR 0061). An image is an attachment of a saved view instead
-- of an issue: the same store, checksum, quota, cleanup job, backup and export. Exactly one
-- owner per row; the composite key keeps the view in the attachment's organization. RLS and
-- grants are the table's existing ones.
ALTER TABLE issue_attachments
  ALTER COLUMN issue_id DROP NOT NULL,
  ADD COLUMN view_id uuid,
  ADD CONSTRAINT issue_attachments_view_fkey FOREIGN KEY (org_id, view_id) REFERENCES saved_views (org_id, id),
  ADD CONSTRAINT issue_attachments_one_owner CHECK (num_nonnulls(issue_id, view_id) = 1);
CREATE INDEX issue_attachment_view ON issue_attachments (org_id, view_id) WHERE view_id IS NOT NULL;

-- +goose Down
-- Background image objects stay on disk until removed by hand; their rows and references go.
UPDATE saved_views SET display = display - 'backgroundImage' WHERE display ? 'backgroundImage';
DELETE FROM issue_attachments WHERE view_id IS NOT NULL;
DROP INDEX issue_attachment_view;
ALTER TABLE issue_attachments
  DROP CONSTRAINT issue_attachments_one_owner,
  DROP COLUMN view_id,
  ALTER COLUMN issue_id SET NOT NULL;
