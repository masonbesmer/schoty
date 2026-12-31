package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/oapi-codegen/nullable"
	openapi "github.com/oapi-codegen/runtime/types"
)

func issueValue(row tenancy.Issue) (api.Issue, error) {
	value := api.Issue{Id: row.ID, ProjectId: row.ProjectID, Key: row.Key, Number: row.Number, Title: row.Title,
		Type: api.IssueType(row.TypeKey), Status: row.Status, Priority: api.Priority(row.Priority), Version: row.Version,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, DeletedAt: row.DeletedAt, CreatorId: row.CreatorID, ParentId: row.ParentID, MilestoneId: row.MilestoneID,
		AssigneeIds: row.AssigneeIDs, LabelIds: row.LabelIDs, CustomFields: &row.CustomFields, ChildCounts: row.ChildCounts}
	if row.StartDate.Valid {
		value.StartDate = &openapi.Date{Time: row.StartDate.Time}
	}
	if row.ChecklistTotal > 0 {
		value.Checklist = &api.IssueChecklist{Total: row.ChecklistTotal, Done: row.ChecklistDone}
	}
	if row.Blocked {
		value.Blocked = &row.Blocked
	}
	value.DueDate.SetNull()
	if row.DueDate.Valid {
		value.DueDate.Set(openapi.Date{Time: row.DueDate.Time})
	}
	return value, json.Unmarshal(row.Description, &value.Description)
}

func issueLabelValue(row sqlcdb.Label) api.IssueLabel {
	return api.IssueLabel{Id: row.ID, ProjectId: row.ProjectID, Name: row.Name}
}

// fieldsProblem maps an error like fieldProblem, but titles a refused field with title: routes
// that are not about issues name their own subject (QA A11-1).
func (h *handlers) fieldsProblem(ctx context.Context, err error, title string) (int, api.Problem) {
	var invalid tenancy.IssueFieldError
	if !errors.As(err, &invalid) {
		return h.fieldProblem(ctx, err)
	}
	status := http.StatusUnprocessableEntity
	field := api.FieldError{Field: invalid.Field, Code: invalid.Code}
	if invalid.Message != "" {
		field.Message = &invalid.Message
	}
	return status, h.prob(ctx, status, "validation_failed", title, field)
}

func (h *handlers) issueProblem(ctx context.Context, err error) (int, api.Problem) {
	var invalid tenancy.IssueFieldError
	var stale tenancy.IssueVersionError
	var label tenancy.LabelNameError
	switch {
	case errors.As(err, &invalid):
		return h.fieldsProblem(ctx, err, "Check the issue fields.")
	case errors.As(err, &stale):
		status := http.StatusPreconditionFailed
		p := h.prob(ctx, status, "stale_version", "The issue changed since it was loaded. Load it again, then repeat the change.")
		p.CurrentVersion = &stale.Current
		return status, p
	case errors.Is(err, tenancy.ErrIssueGraphCycle):
		return 409, h.prob(ctx, 409, "issue_graph_cycle", "This change would create a cycle.")
	case errors.Is(err, tenancy.ErrIssueHierarchy):
		return 409, h.prob(ctx, 409, "issue_hierarchy_conflict", "Resolve the issue hierarchy before continuing.")
	case errors.Is(err, tenancy.ErrIssueDuplicateInverse):
		return 409, h.prob(ctx, 409, "issue_relation_exists", "These issues are already linked as duplicates the other way round.")
	case errors.Is(err, tenancy.ErrIssueRelationExists):
		return 409, h.prob(ctx, 409, "issue_relation_exists", "This relation already exists.")
	case errors.Is(err, tenancy.ErrMoveStatusUnreachable):
		return 422, failedRules(err, h.prob(ctx, 422, "move_status_unreachable",
			"The destination workflow's rules don't let the issue arrive in its current status. Change its status first, for example to the status new issues start in there."))
	case errors.Is(err, tenancy.ErrIssueWorkflow):
		status := http.StatusUnprocessableEntity
		return status, h.prob(ctx, status, "invalid_issue_workflow", "The project does not support this issue type or status.")
	case errors.Is(err, tenancy.ErrIssueState):
		status := http.StatusConflict
		return status, h.prob(ctx, status, "issue_state_conflict", "The issue is already in that state.")
	case errors.Is(err, tenancy.ErrIssueIdempotency):
		status := http.StatusConflict
		return status, h.prob(ctx, status, "idempotency_conflict", "This key was already used or its committed version has changed.")
	case errors.As(err, &label):
		status := http.StatusConflict
		return status, h.prob(ctx, status, "label_name_taken", label.Title())
	default:
		return h.tenancyProblem(ctx, err)
	}
}

func dateValue(value *openapi.Date) *pgtype.Date {
	if value == nil {
		return nil
	}
	return &pgtype.Date{Time: value.Time, Valid: true}
}

// createDate reads a new issue's date; none reports an explicit null, which also keeps a
// template's date out.
func createDate(value nullable.Nullable[openapi.Date]) (date *pgtype.Date, none bool) {
	if v, err := value.Get(); err == nil {
		return dateValue(&v), false
	}
	return nil, value.IsNull()
}

func dateUpdate(update *api.NullableDateUpdate) *pgtype.Date {
	if update == nil {
		return nil
	}
	value, err := update.Value.Get()
	if err != nil {
		return &pgtype.Date{}
	}
	return dateValue(&value)
}

func (h *handlers) ListIssues(ctx context.Context, req api.ListIssuesRequestObject) (api.ListIssuesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	trashed := req.Params.Trashed != nil && *req.Params.Trashed
	page, err := h.tenancy.ListIssues(ctx, p.UserID, req.Workspace, req.Params.ProjectId, trashed, req.Params.Cursor, pageLimit(req.Params.Limit),
		tenancy.IssueFieldFilter{Field: req.Params.FieldId, Operator: (*string)(req.Params.FieldOperator), Value: req.Params.FieldValue})
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.ListIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issuePageValue(page)
	return api.ListIssues200JSONResponse(value), err
}

func issuePageValue(page tenancy.IssuePage) (api.IssuePage, error) {
	items := make([]api.Issue, len(page.Items))
	for i, row := range page.Items {
		value, err := issueValue(row)
		if err != nil {
			return api.IssuePage{}, err
		}
		items[i] = value
	}
	cursor := nullable.NewNullNullable[string]()
	if page.NextCursor != nil {
		cursor.Set(*page.NextCursor)
	}
	return api.IssuePage{Items: items, NextCursor: cursor, Total: page.Total}, nil
}

func (h *handlers) CreateIssue(ctx context.Context, req api.CreateIssueRequestObject) (api.CreateIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	body := req.Body
	input := tenancy.IssueCreate{ProjectID: body.ProjectId, ParentID: body.ParentId, TemplateID: body.TemplateId, TypeKey: (*string)(body.Type), Changes: tenancy.IssueChanges{Title: body.Title,
		Priority: (*string)(body.Priority), Description: body.Description, CustomFields: body.CustomFields,
		IssueReferences: tenancy.IssueReferences{AssigneeIDs: body.AssigneeIds, LabelIDs: body.LabelIds}}}
	input.Changes.StartDate, input.NoStartDate = createDate(body.StartDate)
	input.Changes.DueDate, input.NoDueDate = createDate(body.DueDate)
	if body.MilestoneId != nil {
		input.Changes.Milestone = &tenancy.MilestoneChange{ID: body.MilestoneId}
	}
	row, err := h.tenancy.CreateIssue(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Params.IdempotencyKey, input)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.CreateIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.CreateIssue201JSONResponse{Body: value, Headers: api.CreateIssue201ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) GetIssue(ctx context.Context, req api.GetIssueRequestObject) (api.GetIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetIssue(ctx, p.UserID, req.Workspace, req.Issue)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.GetIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.GetIssue200JSONResponse{Body: value, Headers: api.GetIssue200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) GetIssueByKey(ctx context.Context, req api.GetIssueByKeyRequestObject) (api.GetIssueByKeyResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssueByKeydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetIssueByKey(ctx, p.UserID, req.Workspace, req.IssueKey)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.GetIssueByKeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.GetIssueByKey200JSONResponse{Body: value, Headers: api.GetIssueByKey200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) UpdateIssue(ctx context.Context, req api.UpdateIssueRequestObject) (api.UpdateIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	body := req.Body
	changes := tenancy.IssueChanges{Title: body.Title, Priority: (*string)(body.Priority), Description: body.Description, CustomFields: body.CustomFields,
		StartDate: dateUpdate(body.StartDate), DueDate: dateUpdate(body.DueDate),
		IssueReferences: tenancy.IssueReferences{AssigneeIDs: body.AssigneeIds, LabelIDs: body.LabelIds}}
	if body.ParentId != nil {
		changes.ParentChange = &tenancy.ParentChange{}
		if id, err := body.ParentId.Value.Get(); err == nil {
			changes.ParentChange.ID = &id
		}
	}
	changes.Milestone = milestoneUpdate(body.MilestoneId)
	row, err := h.tenancy.UpdateIssue(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, changes)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.UpdateIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.UpdateIssue200JSONResponse{Body: value, Headers: api.UpdateIssue200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) MoveIssue(ctx context.Context, req api.MoveIssueRequestObject) (api.MoveIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MoveIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	input := tenancy.IssueMove{ProjectID: req.Body.ProjectId, DetachHierarchy: req.Body.DetachHierarchy != nil && *req.Body.DetachHierarchy, CustomFields: req.Body.CustomFields, IssueReferences: tenancy.IssueReferences{AssigneeIDs: req.Body.AssigneeIds, LabelIDs: req.Body.LabelIds}}
	row, err := h.tenancy.MoveIssue(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, input)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.MoveIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.MoveIssue200JSONResponse{Body: value, Headers: api.MoveIssue200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) TrashIssue(ctx context.Context, req api.TrashIssueRequestObject) (api.TrashIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.TrashIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SetIssueTrashed(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, true, req.Params.DetachChildren != nil && *req.Params.DetachChildren)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.TrashIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.TrashIssue204Response{Headers: api.TrashIssue204ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) RestoreIssue(ctx context.Context, req api.RestoreIssueRequestObject) (api.RestoreIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.RestoreIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SetIssueTrashed(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, false, false)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.RestoreIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.RestoreIssue200JSONResponse{Body: value, Headers: api.RestoreIssue200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) ListIssueLabels(ctx context.Context, req api.ListIssueLabelsRequestObject) (api.ListIssueLabelsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueLabelsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueLabels(ctx, p.UserID, req.Workspace, req.Params.ProjectId, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.fieldsProblem(ctx, err, "Check the label."); code != 0 {
		return api.ListIssueLabelsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.IssueLabel, len(page.Items))
	for i, row := range page.Items {
		items[i] = issueLabelValue(row)
	}
	return api.ListIssueLabels200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateIssueLabel(ctx context.Context, req api.CreateIssueLabelRequestObject) (api.CreateIssueLabelResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateIssueLabeldefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateIssueLabel(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Body.ProjectId, req.Body.Name)
	if code, problem := h.fieldsProblem(ctx, err, "Check the label."); code != 0 {
		return api.CreateIssueLabeldefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateIssueLabel201JSONResponse(issueLabelValue(row)), nil
}
