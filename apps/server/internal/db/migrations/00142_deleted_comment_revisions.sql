-- +goose Up
-- ADR 0173: what a deleted comment said does not stay behind in its revisions. Deleting a comment now
-- blanks their bodies, so the app may update that one column; the comments deleted before get the same
-- here. comment_revisions and issue_comments force row-level security with a policy only for the app
-- role; lift it for this update (as 00092 does). Who edited, when and which version stay.
GRANT UPDATE (body) ON comment_revisions TO schoty_app;
ALTER TABLE comment_revisions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE issue_comments NO FORCE ROW LEVEL SECURITY;
UPDATE comment_revisions r SET body = '{"type":"doc","schemaVersion":1,"content":[]}'
FROM issue_comments c
WHERE (c.workspace_id, c.issue_id, c.id) = (r.workspace_id, r.issue_id, r.comment_id) AND c.deleted_at IS NOT NULL;
ALTER TABLE issue_comments FORCE ROW LEVEL SECURITY;
ALTER TABLE comment_revisions FORCE ROW LEVEL SECURITY;

-- +goose Down
-- The text is gone for good; only the grant goes back.
REVOKE UPDATE (body) ON comment_revisions FROM schoty_app;
