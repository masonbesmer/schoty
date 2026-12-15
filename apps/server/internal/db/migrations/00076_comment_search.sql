-- +goose Up
-- ADR 0110: search finds issues by the text of their comments. Like a description (00013), only a comment's authored
-- text nodes are indexed (schoty_document_text): mention labels, issue references, images and link addresses are not.
-- Deleted comments (body NULL) are left out. A match lists the issue, never the comment, so it is readable exactly when
-- the issue is.
CREATE INDEX issue_comments_search ON issue_comments USING gin (to_tsvector('simple', schoty_document_text(body))) WHERE deleted_at IS NULL;

-- +goose Down
DROP INDEX issue_comments_search;
