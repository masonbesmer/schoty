package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"slices"
	"strconv"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const bulkLimit = 100

// BulkChanges are applied to every issue of a bulk edit (V2-3, ADR 0036).
type BulkChanges struct {
	Priority                      *string
	StartDate, DueDate            *pgtype.Date
	AddLabels, RemoveLabels       []uuid.UUID
	AddAssignees, RemoveAssignees []uuid.UUID
	Milestone                     *MilestoneChange
	Status                        *string
	CustomFields                  *api.IssueFieldValues // set or cleared on every issue (QA A17-4)
	AcknowledgedWarnings          *[]string
	Trash                         bool
}

type BulkItem struct {
	ID      uuid.UUID
	Version int64
}

type BulkEdit struct {
	Items   []BulkItem
	Atomic  bool
	Changes BulkChanges
}

// BulkItemResult carries either the updated issue or the problem the handler made of the
// item's error. Replays rebuild results from stored problems.
type BulkItemResult struct {
	ID      uuid.UUID    `json:"id"`
	Outcome string       `json:"outcome"`
	Problem *api.Problem `json:"problem,omitempty"`
	Issue   *Issue       `json:"-"`
}

type BulkResult struct {
	Committed bool             `json:"committed"`
	Items     []BulkItemResult `json:"items"`
}

func (c BulkChanges) fields() bool {
	return c.Priority != nil || c.StartDate != nil || c.DueDate != nil || c.AddLabels != nil || c.RemoveLabels != nil ||
		c.AddAssignees != nil || c.RemoveAssignees != nil || c.Milestone != nil || c.CustomFields != nil
}

func validateBulk(in BulkEdit) error {
	if len(in.Items) == 0 || len(in.Items) > bulkLimit {
		return IssueFieldError{Field: "items", Code: "invalid_items"}
	}
	seen := map[uuid.UUID]bool{}
	for _, item := range in.Items {
		if seen[item.ID] || item.Version < 1 {
			return IssueFieldError{Field: "items", Code: "invalid_items"}
		}
		seen[item.ID] = true
	}
	c := in.Changes
	if !c.fields() && c.Status == nil && !c.Trash {
		return IssueFieldError{Field: "changes", Code: "empty_patch"}
	}
	if c.Trash && (c.fields() || c.Status != nil) {
		return IssueFieldError{Field: "changes", Code: "trash_exclusive"}
	}
	if c.CustomFields != nil && (len(*c.CustomFields) == 0 || len(*c.CustomFields) > 50) {
		return IssueFieldError{Field: "changes", Code: "invalid_references"}
	}
	for _, ids := range [][]uuid.UUID{c.AddLabels, c.RemoveLabels, c.AddAssignees, c.RemoveAssignees} {
		if !validReferenceIDs(ids) {
			return IssueFieldError{Field: "changes", Code: "invalid_references"}
		}
	}
	return nil
}

// merge returns current plus add minus remove, sorted and unique.
func merge(current, add, remove []uuid.UUID) []uuid.UUID {
	out := slices.Clone(current)
	for _, id := range add {
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	out = slices.DeleteFunc(out, func(id uuid.UUID) bool { return slices.Contains(remove, id) })
	slices.SortFunc(out, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	return out
}

func bulkAction(c BulkChanges) string {
	switch {
	case c.Trash:
		return "issue.trashed"
	case !c.fields():
		return "issue.transitioned"
	default:
		return "issue.updated"
	}
}

// bulkChange edits one issue under its lock: fields first, then the status transition,
// both through the same validation as single edits.
func bulkChange(ctx context.Context, item BulkItem, c BulkChanges, meta AuditMeta) func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
	return func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		tag := `"` + strconv.FormatInt(item.Version, 10) + `"`
		row, p, err := m.issue(ctx, item.ID, &tag, false)
		if err != nil {
			return row, p, p.ID, err
		}
		if err := m.validateStatus(ctx, row, p.ID); err != nil {
			return row, p, p.ID, err
		}
		if c.Trash {
			if err := m.detachChildren(ctx, row, false, true, meta); err != nil {
				return row, p, p.ID, err
			}
			row, err = m.q.SetIssueTrashed(ctx, sqlcdb.SetIssueTrashedParams{WorkspaceID: m.workspace, ID: row.ID, Trashed: true})
			return row, p, p.ID, err
		}
		if c.fields() {
			changes := IssueChanges{Priority: c.Priority, StartDate: c.StartDate, DueDate: c.DueDate}
			if c.AddLabels != nil || c.RemoveLabels != nil {
				rows, err := m.q.ListIssueLabelIDs(ctx, sqlcdb.ListIssueLabelIDsParams{WorkspaceID: m.workspace, IssueIds: []uuid.UUID{row.ID}})
				if err != nil {
					return row, p, p.ID, err
				}
				current := make([]uuid.UUID, len(rows))
				for i, r := range rows {
					current[i] = r.LabelID
				}
				labels := merge(current, c.AddLabels, c.RemoveLabels)
				changes.LabelIDs = &labels
			}
			if c.AddAssignees != nil || c.RemoveAssignees != nil {
				current, err := m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: row.ID})
				if err != nil {
					return row, p, p.ID, err
				}
				people := merge(current, c.AddAssignees, c.RemoveAssignees)
				changes.AssigneeIDs = &people
			}
			if err := applyIssueChanges(&row, changes); err != nil {
				return row, p, p.ID, err
			}
			if err := m.applyMilestone(ctx, &row, p.ID, c.Milestone); err != nil {
				return row, p, p.ID, err
			}
			// Custom fields go through the single-issue rules: applicable to the type, valid, required kept (QA A17-4).
			if err := m.applyCustomFields(ctx, row, p.ID, c.CustomFields, false); err != nil {
				return row, p, p.ID, err
			}
			if err := m.replaceReferences(ctx, row.ID, p.ID, changes.IssueReferences); err != nil {
				return row, p, p.ID, err
			}
			row, err = m.q.UpdateIssue(ctx, sqlcdb.UpdateIssueParams{WorkspaceID: m.workspace, ID: row.ID, Title: row.Title, Priority: row.Priority,
				Description: row.Description, StartDate: row.StartDate, DueDate: row.DueDate, ParentID: row.ParentID, MilestoneID: row.MilestoneID})
			if err != nil {
				return row, p, p.ID, err
			}
		}
		if c.Status != nil && *c.Status != row.Status {
			def, open, err := m.boundFlow(ctx, p.ID, row.TypeKey, true)
			if err != nil {
				return row, p, p.ID, err
			}
			var choice TransitionChoiceError
			if row, err = m.moveToStatus(ctx, row, p, def, open, *c.Status, nil, c.AcknowledgedWarnings); errors.As(err, &choice) {
				return row, p, p.ID, IssueFieldError{Field: "status", Code: "ambiguous_transition"}
			} else if err != nil {
				return row, p, p.ID, err
			}
		}
		return row, p, p.ID, nil
	}
}

// errRollback ends an atomic bulk transaction after the first failure.
var errRollback = errors.New("bulk: rolled back")

// BulkEditIssues applies the changes to every item and reports each result. describe turns
// an item error into the problem stored for replays.
func (s *Service) BulkEditIssues(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, in BulkEdit, describe func(error) api.Problem) (BulkResult, error) {
	if err := validateBulk(in); err != nil {
		return BulkResult{}, err
	}
	digest, err := issueRequestDigest(key, in)
	if err != nil {
		return BulkResult{}, err
	}
	// Identical requests arriving together run one after the other: the second waits on this
	// lock and then finds the first one's receipt.
	guard, err := s.pool.Begin(ctx)
	if err != nil {
		return BulkResult{}, err
	}
	defer func() { _ = guard.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := guard.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
		"bulk:"+workspace.String()+":"+actor.String()+":"+key); err != nil {
		return BulkResult{}, err
	}
	if result, found, err := s.bulkReplay(ctx, actor, workspace, key, digest); found || err != nil {
		return result, err
	}
	action := bulkAction(in.Changes)
	result := BulkResult{Committed: true, Items: make([]BulkItemResult, len(in.Items))}
	run := func(q *tenantTx, current Workspace, i int) error {
		issue, err := issueMutationIn(ctx, q, current, actor, workspace, meta, action, "", false, [32]byte{}, bulkActivity(in.Changes), bulkChange(ctx, in.Items[i], in.Changes, meta))
		if err != nil {
			return err
		}
		result.Items[i] = BulkItemResult{ID: in.Items[i].ID, Outcome: "updated", Issue: &issue}
		return nil
	}
	fail := func(i int, err error) {
		problem := describe(err)
		result.Items[i] = BulkItemResult{ID: in.Items[i].ID, Outcome: "failed", Problem: &problem}
	}
	if in.Atomic {
		failed := -1
		var cause error
		err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
			for i := range in.Items {
				if err := run(q, current, i); err != nil {
					failed, cause = i, err
					return errRollback
				}
			}
			return nil
		})
		if failed >= 0 {
			result.Committed = false
			for i := range result.Items {
				result.Items[i] = BulkItemResult{ID: in.Items[i].ID, Outcome: "not_applied"}
			}
			fail(failed, cause)
		} else if err != nil {
			return BulkResult{}, err
		}
	} else {
		for i := range in.Items {
			err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
				return run(q, current, i)
			})
			if err != nil {
				fail(i, err)
			}
		}
	}
	return result, s.saveBulkReceipt(ctx, actor, workspace, key, digest, result)
}

func (s *Service) saveBulkReceipt(ctx context.Context, actor, workspace uuid.UUID, key string, digest [32]byte, result BulkResult) error {
	raw, err := json.Marshal(result)
	if err != nil {
		return err
	}
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		_, err := q.tx.Exec(ctx, `INSERT INTO bulk_edit_receipts (workspace_id, actor_id, request_key, request_digest, result)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, workspace, actor, key, digest[:], raw)
		return err
	})
}

// bulkReplay returns the recorded results of a retried request, with issues reloaded
// under current authorization (an issue the caller can no longer read is left out).
func (s *Service) bulkReplay(ctx context.Context, actor, workspace uuid.UUID, key string, digest [32]byte) (BulkResult, bool, error) {
	var result BulkResult
	var stored, raw []byte
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		return q.tx.QueryRow(ctx, `SELECT request_digest, result FROM bulk_edit_receipts WHERE workspace_id = $1 AND actor_id = $2 AND request_key = $3`,
			workspace, actor, key).Scan(&stored, &raw)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return result, false, nil
	}
	if err != nil {
		return result, false, err
	}
	if sha256.Size != len(stored) || [32]byte(stored) != digest {
		return result, true, ErrIssueIdempotency
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return result, true, err
	}
	for i, item := range result.Items {
		if item.Outcome != "updated" {
			continue
		}
		if issue, err := s.GetIssue(ctx, actor, workspace, item.ID); err == nil {
			result.Items[i].Issue = &issue
		} else if !errors.Is(err, ErrNotFound) && !errors.Is(err, ErrForbidden) {
			return result, true, err
		}
	}
	return result, true, nil
}
