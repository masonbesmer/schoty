-- name: CreateRecurrence :one
INSERT INTO recurrence_rules (workspace_id,project_id,template_id,owner_id,frequency,interval_count,by_day,by_month_day,
  start_date,local_time,time_zone,next_date,next_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *;

-- name: GetRecurrence :one
SELECT * FROM recurrence_rules WHERE workspace_id=$1 AND id=$2;

-- name: LockRecurrence :one
SELECT * FROM recurrence_rules WHERE workspace_id=$1 AND id=$2 FOR UPDATE;

-- name: ListRecurrences :many
SELECT * FROM recurrence_rules WHERE workspace_id=$1 AND project_id=$2 AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: UpdateRecurrence :one
UPDATE recurrence_rules SET template_id=$3, owner_id=$4, frequency=$5, interval_count=$6, by_day=$7, by_month_day=$8,
  start_date=$9, local_time=$10, time_zone=$11, state='active', pause_reason=NULL, next_date=$12, next_at=$13,
  version=version+1, updated_at=statement_timestamp()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: SetRecurrenceState :one
UPDATE recurrence_rules SET state=$3, pause_reason=$4, owner_id=$5, next_date=$6, next_at=$7,
  version=version+1, updated_at=statement_timestamp()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: AdvanceRecurrence :one
UPDATE recurrence_rules SET next_date=$3, next_at=$4, last_date=$5, version=version+1, updated_at=statement_timestamp()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: TouchRecurrence :one
UPDATE recurrence_rules SET version=version+1, updated_at=statement_timestamp() WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: DeleteRecurrence :exec
DELETE FROM recurrence_rules WHERE workspace_id=$1 AND id=$2;

-- name: RecordOccurrence :exec
INSERT INTO recurrence_occurrences (workspace_id,rule_id,occurrence_date,occurs_at,state,issue_id) VALUES ($1,$2,$3,$4,$5,$6);

-- name: FillSkippedOccurrence :exec
UPDATE recurrence_occurrences SET state='created', issue_id=$4, recorded_at=statement_timestamp()
WHERE workspace_id=$1 AND rule_id=$2 AND occurrence_date=$3 AND state='skipped';

-- name: ListSkippedOccurrences :many
SELECT * FROM recurrence_occurrences WHERE workspace_id=$1 AND rule_id=$2 AND state='skipped'
ORDER BY occurrence_date LIMIT sqlc.arg(max_rows);

-- name: CountSkippedOccurrences :one
SELECT count(*) FROM recurrence_occurrences WHERE workspace_id=$1 AND rule_id=$2 AND state='skipped';

-- name: ListOccurrences :many
SELECT * FROM recurrence_occurrences WHERE workspace_id=$1 AND rule_id=$2
AND (sqlc.narg(before)::date IS NULL OR occurrence_date < sqlc.narg(before)::date)
ORDER BY occurrence_date DESC LIMIT sqlc.arg(page_size);
