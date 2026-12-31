-- name: CreateIssueComment :one
INSERT INTO issue_comments (workspace_id,issue_id,parent_id,author_id,body) VALUES ($1,$2,$3,$4,$5) RETURNING *;

-- name: GetIssueComment :one
SELECT * FROM issue_comments WHERE workspace_id=$1 AND issue_id=$2 AND id=$3;

-- name: ListIssueComments :many
SELECT * FROM issue_comments WHERE workspace_id=$1 AND issue_id=$2 AND id > sqlc.arg(after_id)
AND parent_id IS NOT DISTINCT FROM sqlc.narg(parent_id)::uuid ORDER BY id LIMIT sqlc.arg(page_size);

-- name: ListNewestIssueComments :many
SELECT * FROM issue_comments WHERE workspace_id=$1 AND issue_id=$2 AND (sqlc.narg(before_id)::uuid IS NULL OR id < sqlc.narg(before_id)::uuid)
AND parent_id IS NOT DISTINCT FROM sqlc.narg(parent_id)::uuid ORDER BY id DESC LIMIT sqlc.arg(page_size);

-- name: CountIssueComments :one
-- What ListIssueComments pages through, in all pages (ADR 0210).
SELECT count(*) FROM issue_comments WHERE workspace_id=$1 AND issue_id=$2 AND parent_id IS NOT DISTINCT FROM sqlc.narg(parent_id)::uuid;

-- name: ListRecentIssueComments :many
SELECT * FROM issue_comments WHERE workspace_id=$1 AND issue_id=$2 AND parent_id IS NULL AND deleted_at IS NULL
ORDER BY id DESC LIMIT sqlc.arg(page_size);

-- name: SaveCommentRevision :exec
INSERT INTO comment_revisions (workspace_id,issue_id,comment_id,version,body,edited_by) VALUES ($1,$2,$3,$4,$5,$6);

-- name: BlankCommentRevisions :exec
-- A deleted comment keeps when and by whom it was edited, not what it said (ADR 0173).
UPDATE comment_revisions SET body='{"type":"doc","schemaVersion":1,"content":[]}' WHERE workspace_id=$1 AND issue_id=$2 AND comment_id=$3;

-- name: UpdateIssueComment :one
UPDATE issue_comments SET body=$4, version=version+1, updated_at=statement_timestamp()
WHERE workspace_id=$1 AND issue_id=$2 AND id=$3 RETURNING *;

-- name: DeleteIssueComment :one
UPDATE issue_comments SET body=NULL, version=version+1, updated_at=statement_timestamp(), deleted_at=statement_timestamp()
WHERE workspace_id=$1 AND issue_id=$2 AND id=$3 RETURNING *;

-- name: DeleteDocumentMentions :exec
DELETE FROM document_mentions WHERE workspace_id=$1 AND issue_id=$2 AND comment_id IS NOT DISTINCT FROM sqlc.narg(comment_id)::uuid;

-- name: InsertDocumentMentions :exec
INSERT INTO document_mentions (workspace_id,issue_id,comment_id,user_id)
SELECT sqlc.arg(workspace_id),sqlc.arg(issue_id),sqlc.narg(comment_id)::uuid,unnest(sqlc.arg(user_ids)::uuid[]);

-- name: InsertIssueActivity :exec
INSERT INTO issue_activity (workspace_id,issue_id,actor_id,kind,version,changes) VALUES ($1,$2,$3,$4,$5,sqlc.narg(changes)::jsonb);

-- name: ListIssueActivity :many
-- With the status change of the same issue version, if any (ADR 0093).
-- changes: the fields an issue.updated entry changed (ADR 0111).
SELECT DISTINCT ON (a.id) a.id, a.actor_id, a.kind, a.version, a.occurred_at, s.from_status, s.to_status, a.changes
FROM issue_activity a
LEFT JOIN issue_status_changes s ON (s.workspace_id, s.issue_id, s.version) = (a.workspace_id, a.issue_id, a.version)
WHERE a.workspace_id=$1 AND a.issue_id=$2 AND a.id > sqlc.arg(after_id) ORDER BY a.id, s.id DESC LIMIT sqlc.arg(page_size);

-- name: ListNewestIssueActivity :many
SELECT DISTINCT ON (a.id) a.id, a.actor_id, a.kind, a.version, a.occurred_at, s.from_status, s.to_status, a.changes
FROM issue_activity a
LEFT JOIN issue_status_changes s ON (s.workspace_id, s.issue_id, s.version) = (a.workspace_id, a.issue_id, a.version)
WHERE a.workspace_id=$1 AND a.issue_id=$2 AND (sqlc.narg(before_id)::uuid IS NULL OR a.id < sqlc.narg(before_id)::uuid)
ORDER BY a.id DESC, s.id DESC LIMIT sqlc.arg(page_size);

-- name: CountIssueActivity :one
-- What ListIssueActivity pages through, in all pages, and how many of those entries are about comments (ADR 0210).
SELECT count(*) AS total, count(*) FILTER (WHERE kind LIKE 'comment.%') AS comment_entries FROM issue_activity WHERE workspace_id=$1 AND issue_id=$2;

-- name: AttachmentQuotaBytes :one
SELECT COALESCE(sum(byte_size),0)::bigint FROM issue_attachments WHERE workspace_id=$1 AND state <> 'deleted';

-- name: InitiateIssueAttachment :one
INSERT INTO issue_attachments (workspace_id,issue_id,uploader_id,name,byte_size,sha256) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *;

-- name: GetIssueAttachment :one
SELECT * FROM issue_attachments WHERE workspace_id=$1 AND id=$2;

-- name: ListIssueAttachments :many
SELECT * FROM issue_attachments WHERE workspace_id=$1 AND issue_id=$2 AND state='ready' AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: ListUnfinishedIssueAttachments :many
-- One uploader's own reservations on an issue that are not completed yet.
SELECT * FROM issue_attachments WHERE workspace_id=$1 AND issue_id=$2 AND uploader_id=sqlc.arg(uploader_id) AND state IN ('pending','staged') AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: StageIssueAttachment :one
UPDATE issue_attachments SET state='staged', media_type=$3, version=version+1
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: SetIssueAttachmentState :one
UPDATE issue_attachments SET state=$3, expires_at=NULL, version=version+1
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: FindCollaborationReceipt :one
SELECT * FROM collaboration_receipts WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND request_key=$4;

-- name: SaveCollaborationReceipt :exec
INSERT INTO collaboration_receipts (workspace_id,actor_id,operation,request_key,digest,issue_id,resource_id,version)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8);

-- name: GetCommentDeliveryScope :one
SELECT c.deleted_at,i.project_id FROM issue_comments c
JOIN issues i ON (i.workspace_id,i.id)=(c.workspace_id,c.issue_id)
WHERE c.workspace_id=$1 AND c.id=$2 AND i.deleted_at IS NULL;

-- name: GetAttachmentDeliveryScope :one
SELECT a.state,i.project_id FROM issue_attachments a
JOIN issues i ON (i.workspace_id,i.id)=(a.workspace_id,a.issue_id)
WHERE a.workspace_id=$1 AND a.id=$2 AND i.deleted_at IS NULL;

-- name: DeleteIssueReferences :exec
DELETE FROM issue_references WHERE workspace_id=$1 AND source_issue_id=$2 AND source_comment_id IS NOT DISTINCT FROM sqlc.narg(comment_id)::uuid
AND target_issue_id <> ALL(sqlc.arg(keep_ids)::uuid[]);

-- name: InsertIssueReferences :exec
INSERT INTO issue_references (workspace_id,source_issue_id,source_comment_id,target_issue_id)
SELECT sqlc.arg(workspace_id),sqlc.arg(source_issue_id),sqlc.narg(comment_id)::uuid,i.id
FROM issues i WHERE i.workspace_id=sqlc.arg(workspace_id) AND i.id = ANY(sqlc.arg(target_ids)::uuid[])
ON CONFLICT DO NOTHING;

-- name: ListIssueBacklinks :many
SELECT r.id, r.source_comment_id, i.id AS issue_id, i.project_id, i.number, i.title, i.status, i.type_key
FROM issue_references r JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.source_issue_id)
WHERE r.workspace_id=$1 AND r.target_issue_id=$2 AND i.deleted_at IS NULL AND i.project_id = ANY(sqlc.arg(readable_project_ids)::uuid[])
AND (sqlc.arg(before_id)::uuid = '00000000-0000-0000-0000-000000000000'::uuid OR r.id < sqlc.arg(before_id)::uuid)
ORDER BY r.id DESC LIMIT sqlc.arg(page_size);

-- name: CountIssueBacklinks :one
-- What ListIssueBacklinks pages through, in all pages: only references from readable issues (ADR 0210).
SELECT count(*) FROM issue_references r JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.source_issue_id)
WHERE r.workspace_id=$1 AND r.target_issue_id=$2 AND i.deleted_at IS NULL AND i.project_id = ANY(sqlc.arg(readable_project_ids)::uuid[]);

-- name: InitiateViewBackground :one
INSERT INTO issue_attachments (workspace_id,view_id,uploader_id,name,byte_size,sha256,media_type) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *;

-- name: ReleaseViewBackgrounds :many
UPDATE issue_attachments SET state='deleting', version=version+1
WHERE workspace_id=$1 AND view_id=$2 AND state='ready' RETURNING id;
