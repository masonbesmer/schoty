package tenancy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"time"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

var (
	ErrIssueIdempotency = errors.New("issue: idempotency conflict")
	ErrIssueState       = errors.New("issue: incompatible state")
	ErrIssueWorkflow    = errors.New("issue: incompatible project type or status")
)

var requestKeyPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

type IssueFieldError struct {
	Field string
	Code  string
	// Message, if set, says the reason in words (FieldError.message).
	Message string
}

func (e IssueFieldError) Error() string { return "issue: invalid " + e.Field }

type IssueVersionError struct{ Current int64 }

func (e IssueVersionError) Error() string { return ErrVersionStale.Error() }

type IssueReferences struct {
	AssigneeIDs *[]uuid.UUID
	LabelIDs    *[]uuid.UUID
}

type IssueChanges struct {
	Title        *string
	Priority     *string
	Description  *api.RichTextDoc
	StartDate    *pgtype.Date
	DueDate      *pgtype.Date
	CustomFields *api.IssueFieldValues `json:"CustomFields,omitempty"`
	ParentChange *ParentChange         `json:"-"`
	Milestone    *MilestoneChange      `json:"Milestone,omitempty"`
	IssueReferences
}

type ParentChange struct{ ID *uuid.UUID }

type IssueCreate struct {
	ProjectID  uuid.UUID
	ParentID   *uuid.UUID `json:"ParentID,omitempty"`
	TemplateID *uuid.UUID `json:"TemplateID,omitempty"`
	TypeKey    *string
	Changes    IssueChanges
	// NoStartDate and NoDueDate say the caller asked for no date, so the template's does not apply.
	NoStartDate bool `json:"NoStartDate,omitempty"`
	NoDueDate   bool `json:"NoDueDate,omitempty"`
	// BaseDate anchors template date offsets; zero means today in UTC.
	BaseDate time.Time `json:"BaseDate,omitzero"`
	// hidden are the template description's references the creator cannot read (ADR 0064).
	hidden []*api.RichTextNode
}

type IssueMove struct {
	ProjectID       uuid.UUID
	DetachHierarchy bool                  `json:"DetachHierarchy,omitempty"`
	CustomFields    *api.IssueFieldValues `json:"CustomFields,omitempty"`
	IssueReferences
}

type issueMutation struct {
	q         *tenantTx
	actor     uuid.UUID
	workspace uuid.UUID
	policy    access.Workspace
	// quiet status changes notify nobody: a CSV import's move of a new issue to the file's
	// status is part of creating it (ADR 0105).
	quiet bool
	// details are the audit details the change adds (ADR 0114: issue.moved names both projects, keys and the
	// status); issueMutationIn creates the map.
	details map[string]any
}

func (m issueMutation) project(ctx context.Context, id uuid.UUID, hidden bool) (Project, error) {
	p, err := getProject(ctx, m.q, m.actor, m.workspace, id, m.policy)
	if err != nil {
		return Project{}, err
	}
	if !p.Policy.CanMutateIssues() {
		if hidden {
			return Project{}, ErrNotFound
		}
		if p.Policy.CanRead() && !p.Policy.Archived {
			return Project{}, ErrViewOnly
		}
		return Project{}, ErrForbidden
	}
	return p, nil
}

func (m issueMutation) issue(ctx context.Context, id uuid.UUID, tag *string, allowTrash bool) (sqlcdb.Issue, Project, error) {
	row, err := m.q.LockIssue(ctx, sqlcdb.LockIssueParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, Project{}, missingIssue(err)
	}
	if row.DeletedAt != nil && !allowTrash {
		return row, Project{}, ErrNotFound
	}
	project, err := m.project(ctx, row.ProjectID, row.DeletedAt != nil)
	if err != nil {
		return row, Project{}, err
	}
	if err := checkVersion(tag, row.Version); errors.Is(err, ErrVersionStale) {
		return row, Project{}, IssueVersionError{Current: row.Version}
	} else if err != nil {
		return row, Project{}, err
	}
	return row, project, nil
}

func (m issueMutation) validateStatus(ctx context.Context, row sqlcdb.Issue, project uuid.UUID) error {
	target, err := m.boundWorkflow(ctx, project, row.TypeKey, project == row.ProjectID)
	if err != nil {
		return err
	}
	status, ok := flow.Status(target, row.Status)
	if !ok {
		return ErrIssueWorkflow
	}
	if project != row.ProjectID {
		source, err := m.boundWorkflow(ctx, row.ProjectID, row.TypeKey, true)
		if err != nil {
			return err
		}
		previous, ok := flow.Status(source, row.Status)
		if !ok || previous.Category != status.Category {
			return ErrIssueWorkflow
		}
	}
	return nil
}

func (m issueMutation) alias(ctx context.Context, p Project, number int64, issue uuid.UUID) error {
	return m.q.AddIssueAlias(ctx, sqlcdb.AddIssueAliasParams{WorkspaceID: m.workspace, Prefix: p.Key, Number: number, IssueID: issue})
}

func (s *Service) CreateIssue(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, input IssueCreate) (Issue, error) {
	return s.runIssueMutation(ctx, actor, workspace, meta, "issue.created", key, input, createIssueChange(ctx, input))
}

// createIssueChange creates an issue inside a mutation; recurrence runs it in its own transaction.
func createIssueChange(ctx context.Context, input IssueCreate) func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
	return func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		var row sqlcdb.Issue
		p, err := m.project(ctx, input.ProjectID, false)
		if err != nil {
			return row, p, p.ID, err
		}
		if err := m.applyTemplate(ctx, &input); err != nil {
			return row, p, p.ID, err
		}
		if err := m.applyDefaultAssignee(ctx, p, &input.Changes.IssueReferences); err != nil {
			return row, p, p.ID, err
		}
		parent, err := m.parent(ctx, p.ID, input.ParentID)
		if err != nil {
			return row, p, p.ID, err
		}
		typeKey := "task"
		if input.ParentID != nil {
			typeKey = parent.TypeKey
		}
		if input.TypeKey != nil {
			typeKey = *input.TypeKey
		}
		definition, err := m.boundWorkflow(ctx, p.ID, typeKey, false)
		if err != nil {
			return row, p, p.ID, err
		}
		fields := sqlcdb.Issue{Priority: "none", Description: []byte(`{"type":"doc","schemaVersion":1,"content":[]}`)}
		if err := applyIssueChanges(&fields, input.Changes); err != nil {
			return row, p, p.ID, err
		}
		var links documentLinks
		if input.Changes.Description != nil {
			fields.ProjectID = p.ID
			fields.Description, links, err = m.prepareDocument(ctx, fields, *input.Changes.Description, "description", input.hidden)
			if err != nil {
				return row, p, p.ID, err
			}
		}
		if err := m.applyMilestone(ctx, &fields, p.ID, input.Changes.Milestone); err != nil {
			return row, p, p.ID, err
		}
		number, err := m.q.AllocateIssueNumber(ctx, sqlcdb.AllocateIssueNumberParams{WorkspaceID: m.workspace, ProjectID: p.ID})
		if err != nil {
			return row, p, p.ID, err
		}
		row, err = m.q.CreateIssue(ctx, sqlcdb.CreateIssueParams{WorkspaceID: m.workspace, ProjectID: p.ID, Number: number, Title: fields.Title,
			TypeKey: typeKey, Status: definition.InitialStatus, Priority: fields.Priority, Description: fields.Description,
			StartDate: fields.StartDate, DueDate: fields.DueDate, CreatorID: &m.actor, ParentID: input.ParentID, MilestoneID: fields.MilestoneID})
		if err != nil {
			return row, p, p.ID, err
		}
		if len(links.mentions)+len(links.issues)+len(links.kept) > 0 {
			if err := m.indexDocument(ctx, row.ID, nil, links); err != nil {
				return row, p, p.ID, err
			}
		}
		if err := m.applyCustomFields(ctx, row, p.ID, input.Changes.CustomFields, true); err != nil {
			return row, p, p.ID, err
		}
		if err := m.alias(ctx, p, row.Number, row.ID); err != nil {
			return row, p, p.ID, err
		}
		if err := m.replaceReferences(ctx, row.ID, p.ID, input.Changes.IssueReferences); err != nil {
			return row, p, p.ID, err
		}
		// People whose level for the project is `all` hear of the new issue; assignees and
		// mentioned people already got their own notification.
		followers, err := m.followers(ctx, row.ID, p.ID, true, nil)
		if err != nil {
			return row, p, p.ID, err
		}
		followers = slices.DeleteFunc(followers, func(u uuid.UUID) bool {
			return slices.Contains(links.mentions, u) || input.Changes.AssigneeIDs != nil && slices.Contains(*input.Changes.AssigneeIDs, u)
		})
		return row, p, p.ID, m.notify(ctx, "created", row.ID, p.ID, nil, followers)
	}
}

func (s *Service) UpdateIssue(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, changes IssueChanges) (Issue, error) {
	return s.runIssueEdit(ctx, actor, workspace, meta, "issue.updated", "", nil, activityChanges(changes), updateIssueChange(ctx, id, tag, changes))
}

// updateIssueChange edits one issue inside a mutation; reschedule runs it for each planned issue.
func updateIssueChange(ctx context.Context, id uuid.UUID, tag *string, changes IssueChanges) func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
	return func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		row, p, err := m.issue(ctx, id, tag, false)
		if err != nil {
			return row, p, p.ID, err
		}
		if err := m.validateStatus(ctx, row, p.ID); err != nil {
			return row, p, p.ID, err
		}
		if changes.Title == nil && changes.Priority == nil && changes.Description == nil && changes.StartDate == nil &&
			changes.DueDate == nil && changes.AssigneeIDs == nil && changes.LabelIDs == nil && changes.CustomFields == nil && changes.ParentChange == nil && changes.Milestone == nil {
			return row, p, p.ID, IssueFieldError{Field: "body", Code: "empty_patch"}
		}
		stored, before := row, ""
		related := changes.AssigneeIDs != nil || changes.LabelIDs != nil || changes.CustomFields != nil
		if related {
			if before, err = m.relatedValues(ctx, id); err != nil {
				return row, p, p.ID, err
			}
		}
		if err := applyIssueChanges(&row, changes); err != nil {
			return row, p, p.ID, err
		}
		if err := m.applyMilestone(ctx, &row, p.ID, changes.Milestone); err != nil {
			return row, p, p.ID, err
		}
		if err := m.replaceReferences(ctx, id, p.ID, changes.IssueReferences); err != nil {
			return row, p, p.ID, err
		}
		if err := m.applyCustomFields(ctx, row, p.ID, changes.CustomFields, false); err != nil {
			return row, p, p.ID, err
		}
		if changes.ParentChange != nil {
			if err := m.validateParent(ctx, row, changes.ParentChange.ID); err != nil {
				return row, p, p.ID, err
			}
			row.ParentID = changes.ParentChange.ID
		}
		if changes.Description != nil {
			hidden, err := m.hiddenReferences(ctx, row, row.Description, false)
			if err != nil {
				return row, p, p.ID, err
			}
			raw, links, err := m.prepareDocument(ctx, row, *changes.Description, "description", hidden)
			if err != nil {
				return row, p, p.ID, err
			}
			row.Description = raw
			if err := m.indexDocument(ctx, row.ID, nil, links); err != nil {
				return row, p, p.ID, err
			}
		}
		if unchanged, err := sameIssue(stored, row); err != nil {
			return row, p, p.ID, err
		} else if unchanged {
			after := before
			if related {
				if after, err = m.relatedValues(ctx, id); err != nil {
					return row, p, p.ID, err
				}
			}
			if after == before {
				return stored, p, p.ID, errIssueUnchanged
			}
		}
		row, err = m.q.UpdateIssue(ctx, sqlcdb.UpdateIssueParams{WorkspaceID: m.workspace, ID: id, Title: row.Title, Priority: row.Priority,
			Description: row.Description, StartDate: row.StartDate, DueDate: row.DueDate, ParentID: row.ParentID, MilestoneID: row.MilestoneID})
		return row, p, p.ID, err
	}
}

// errIssueUnchanged ends an update that sets what the issue already has: it succeeds and changes
// nothing, not the version either, so text read and written back stays a no-op (ADR 0140).
var errIssueUnchanged = errors.New("issue: unchanged")

// sameIssue reports whether an update left the issue's own columns as they were.
func sameIssue(a, b sqlcdb.Issue) (bool, error) {
	if a.Title != b.Title || a.Priority != b.Priority || !sameDate(a.StartDate, b.StartDate) || !sameDate(a.DueDate, b.DueDate) ||
		!sameID(a.ParentID, b.ParentID) || !sameID(a.MilestoneID, b.MilestoneID) {
		return false, nil
	}
	// PostgreSQL stores the document's keys in its own order.
	var x, y any
	if err := errors.Join(json.Unmarshal(a.Description, &x), json.Unmarshal(b.Description, &y)); err != nil {
		return false, err
	}
	return reflect.DeepEqual(x, y), nil
}

func sameID(a, b *uuid.UUID) bool { return a == b || a != nil && b != nil && *a == *b }

func sameDate(a, b pgtype.Date) bool {
	return a.Valid == b.Valid && (!a.Valid || a.Time.Equal(b.Time))
}

// relatedValues is an issue's assignees, labels and custom field values as one comparable text.
func (m issueMutation) relatedValues(ctx context.Context, id uuid.UUID) (string, error) {
	var out string
	err := m.q.tx.QueryRow(ctx, `SELECT jsonb_build_array(
		(SELECT jsonb_agg(user_id ORDER BY user_id) FROM issue_assignees WHERE workspace_id = $1 AND issue_id = $2),
		(SELECT jsonb_agg(label_id ORDER BY label_id) FROM issue_labels WHERE workspace_id = $1 AND issue_id = $2),
		(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.field_id) FROM issue_field_values v WHERE workspace_id = $1 AND issue_id = $2),
		(SELECT jsonb_agg(to_jsonb(v) ORDER BY v::text) FROM issue_field_option_values v WHERE workspace_id = $1 AND issue_id = $2),
		(SELECT jsonb_agg(to_jsonb(v) ORDER BY v::text) FROM issue_field_user_values v WHERE workspace_id = $1 AND issue_id = $2))::text`, m.workspace, id).Scan(&out)
	return out, err
}

func (s *Service) MoveIssue(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input IssueMove) (Issue, error) {
	request := struct {
		ID  uuid.UUID
		Tag *string
		IssueMove
	}{id, tag, input}
	return s.runIssueMutation(ctx, actor, workspace, meta, "issue.moved", key, request, func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		row, source, err := m.issue(ctx, id, tag, false)
		if err != nil {
			return row, source, source.ID, err
		}
		target, err := m.project(ctx, input.ProjectID, false)
		if err != nil {
			return row, target, source.ID, err
		}
		if source.ID == target.ID {
			return row, target, source.ID, ErrIssueState
		}
		if err := m.validateStatus(ctx, row, target.ID); err != nil {
			return row, target, source.ID, err
		}
		if row.ParentID != nil && !input.DetachHierarchy {
			return row, target, source.ID, ErrIssueHierarchy
		}
		if err := m.detachChildren(ctx, row, input.DetachHierarchy, false, meta); err != nil {
			return row, target, source.ID, err
		}
		if err := m.validateMoveReferences(ctx, row, target.ID, input.IssueReferences); err != nil {
			return row, target, source.ID, err
		}
		if err := m.applyCustomFields(ctx, row, target.ID, input.CustomFields, true); err != nil {
			return row, target, source.ID, err
		}
		if err := m.checkArrival(ctx, row, source.ID, target); err != nil {
			return row, target, source.ID, err
		}
		number, err := m.q.AllocateIssueNumber(ctx, sqlcdb.AllocateIssueNumberParams{WorkspaceID: workspace, ProjectID: target.ID})
		if err != nil {
			return row, target, source.ID, err
		}
		m.details["fromProjectId"], m.details["fromKey"] = source.ID, source.Key+"-"+strconv.FormatInt(row.Number, 10)
		m.details["toProjectId"], m.details["toKey"], m.details["status"] = target.ID, target.Key+"-"+strconv.FormatInt(number, 10), row.Status
		row, err = m.q.MoveIssue(ctx, sqlcdb.MoveIssueParams{WorkspaceID: workspace, ID: id, ProjectID: target.ID, Number: number, Status: row.Status})
		if err != nil {
			return row, target, source.ID, err
		}
		if err := m.moveAgentRuns(ctx, id, target.ID, meta); err != nil {
			return row, target, source.ID, err
		}
		if err := m.unpublishMovedIssue(ctx, id, source.ID, meta); err != nil {
			return row, target, source.ID, err
		}
		return row, target, source.ID, m.alias(ctx, target, row.Number, id)
	})
}

func (s *Service) SetIssueTrashed(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, trashed, detachChildren bool) (Issue, error) {
	request := struct {
		ID             uuid.UUID
		Tag            *string
		DetachChildren bool `json:"DetachChildren,omitempty"`
	}{id, tag, detachChildren}
	action := "issue.restored"
	if trashed {
		action = "issue.trashed"
	}
	return s.runIssueMutation(ctx, actor, workspace, meta, action, key, request, func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		row, p, err := m.issue(ctx, id, tag, true)
		if err != nil {
			return row, p, p.ID, err
		}
		if (row.DeletedAt != nil) == trashed {
			return row, p, p.ID, ErrIssueState
		}
		if err := m.validateStatus(ctx, row, p.ID); err != nil {
			return row, p, p.ID, err
		}
		if trashed {
			if err := m.detachChildren(ctx, row, detachChildren, true, meta); err != nil {
				return row, p, p.ID, err
			}
		} else {
			// A child trashed before its parent keeps the link: restore the parent first.
			if row.ParentID != nil {
				parent, err := m.q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: workspace, ID: *row.ParentID})
				if err == nil && parent.DeletedAt != nil {
					return row, p, p.ID, ErrIssueHierarchy
				}
			}
			if err := m.validateParent(ctx, row, row.ParentID); err != nil {
				return row, p, p.ID, err
			}
		}
		row, err = m.q.SetIssueTrashed(ctx, sqlcdb.SetIssueTrashedParams{WorkspaceID: workspace, ID: id, Trashed: trashed})
		return row, p, p.ID, err
	})
}

func issueRequestDigest(key string, request any) ([32]byte, error) {
	if !requestKeyPattern.MatchString(key) {
		return [32]byte{}, IssueFieldError{Field: "Idempotency-Key", Code: "invalid_idempotency_key"}
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		return [32]byte{}, err
	}
	return sha256.Sum256(encoded), nil
}

// Retries are evaluated under the same workspace lock and never allocate a
// second number or emit another event. Receipts contain no issue content.
func (s *Service) runIssueMutation(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, action, key string, request any,
	change func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error),
) (Issue, error) {
	return s.runIssueEdit(ctx, actor, workspace, meta, action, key, request, nil, change)
}

// runIssueEdit is runIssueMutation with what the mutation changes (ADR 0111).
func (s *Service) runIssueEdit(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, action, key string, request any,
	changes []api.IssueActivityChange, change func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error),
) (Issue, error) {
	var digest [32]byte
	if request != nil {
		var err error
		digest, err = issueRequestDigest(key, request)
		if err != nil {
			return Issue{}, err
		}
	}

	var result Issue
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		var err error
		result, err = issueMutationIn(ctx, q, current, actor, workspace, meta, action, key, request != nil, digest, changes, change)
		return err
	})
	return result, err
}

// issueMutationIn runs one issue mutation in an open workspace transaction: receipt
// replay, the change, the receipt, and the audit and outbox records.
// changes says what an issue.updated mutation changes (ADR 0111); nil for other actions.
func issueMutationIn(ctx context.Context, q *tenantTx, current Workspace, actor, workspace uuid.UUID, meta AuditMeta, action, key string,
	keyed bool, digest [32]byte, changes []api.IssueActivityChange, change func(issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error),
) (result Issue, err error) {
	{
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy(), details: map[string]any{}}
		if keyed {
			receipt, err := q.FindIssueMutationReceipt(ctx, sqlcdb.FindIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: action, RequestKey: key})
			switch {
			case err == nil:
				return m.replay(ctx, receipt, digest)
			case !errors.Is(err, pgx.ErrNoRows):
				return result, err
			}
		}
		row, project, source, err := change(m)
		if errors.Is(err, errIssueUnchanged) {
			return m.loadIssue(ctx, row, project.Key)
		}
		if err != nil {
			return result, err
		}
		if keyed {
			if err := q.SaveIssueMutationReceipt(ctx, sqlcdb.SaveIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor,
				Operation: action, RequestKey: key, RequestDigest: digest[:], SourceProjectID: source, IssueID: row.ID, Version: row.Version}); err != nil {
				return result, err
			}
		}
		if err := recordChanges(ctx, q, actor, meta, workspace, action, "issue", row.ID, &row.Version, m.details, changes); err != nil {
			return result, err
		}
		return m.loadIssue(ctx, row, project.Key)
	}
}

func (m issueMutation) replay(ctx context.Context, receipt sqlcdb.IssueMutationReceipt, digest [32]byte) (Issue, error) {
	if _, err := m.project(ctx, receipt.SourceProjectID, true); err != nil {
		return Issue{}, err
	}
	row, err := m.q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: m.workspace, ID: receipt.IssueID})
	if err != nil {
		return Issue{}, missingIssue(err)
	}
	target, err := m.project(ctx, row.ProjectID, true)
	if err != nil {
		return Issue{}, err
	}
	if row.Version != receipt.Version || !bytes.Equal(digest[:], receipt.RequestDigest) {
		return Issue{}, ErrIssueIdempotency
	}
	return m.loadIssue(ctx, row, target.Key)
}
