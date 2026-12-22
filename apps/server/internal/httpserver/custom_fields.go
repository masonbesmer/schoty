package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/tenancy"
)

func (h *handlers) fieldProblem(ctx context.Context, err error) (int, api.Problem) {
	var definition customfield.DefinitionError
	var binding tenancy.WorkflowBindingError
	switch {
	case errors.Is(err, tenancy.ErrViewNotCopyable):
		return 409, h.prob(ctx, 409, "view_not_copyable", "This view refers to things you cannot see, so it cannot be copied.")
	case errors.Is(err, tenancy.ErrRecurrenceState):
		return 409, h.prob(ctx, 409, "recurrence_state_conflict", "The rule is already in that state or has nothing to catch up.")
	case errors.Is(err, tenancy.ErrTemplateInUse):
		return 409, h.prob(ctx, 409, "template_in_use", "A recurring issue rule uses this template. Delete or change the rule first.")
	case errors.As(err, &definition):
		// The refusal names the input and the limit (A07-8).
		msg := definition.Message
		return 422, h.prob(ctx, 422, "invalid_definition", msg, api.FieldError{Field: definition.Field, Code: "invalid", Message: &msg})
	case errors.Is(err, customfield.ErrDefinition):
		return 422, h.prob(ctx, 422, "invalid_definition", "The field or issue type definition is invalid.")
	case errors.Is(err, customfield.ErrValue):
		return 422, h.prob(ctx, 422, "invalid_field_value", "Supply a valid value for the configured field type.")
	case errors.Is(err, customfield.ErrFilter):
		return 422, h.prob(ctx, 422, "invalid_field_filter", "Supply a project, field, compatible operator, and value.")
	case errors.Is(err, tenancy.ErrInvalidBinding):
		return 422, h.prob(ctx, 422, "invalid_field_binding", "Each binding must refer to a different field in this workspace.")
	case errors.Is(err, tenancy.ErrTypeKeyTaken):
		return 409, h.prob(ctx, 409, "issue_type_key_taken", "That issue type key is in use.")
	case errors.Is(err, tenancy.ErrFieldMigration):
		return 409, h.prob(ctx, 409, "field_preview_required", "Generate a current migration preview for this definition.")
	case errors.Is(err, tenancy.ErrFieldMappings):
		return 422, h.prob(ctx, 422, "field_mappings_required", "Map each incompatible issue value and resolve incompatible binding defaults.")
	case errors.Is(err, tenancy.ErrFieldOptions):
		return 422, h.prob(ctx, 422, "field_option_ids_immutable", "Keep existing option IDs and deactivate unused options.")
	case errors.Is(err, tenancy.ErrFieldName):
		return 409, h.prob(ctx, 409, "field_name_taken", "Another field has this name. Field names are unique in any letter case.")
	case errors.As(err, &binding):
		return 409, h.prob(ctx, 409, "incompatible_workflow_binding", binding.Message)
	case errors.Is(err, tenancy.ErrWorkflowBinding):
		return 409, h.prob(ctx, 409, "incompatible_workflow_binding", "The workflow conflicts with the project type, its fields, or existing issue statuses.")
	case errors.Is(err, tenancy.ErrConfigLimit):
		return 409, h.prob(ctx, 409, "configuration_limit", "The operation exceeds the supported configuration limit.")
	default:
		return h.issueProblem(ctx, err)
	}
}

// configProblem maps an error of the custom field and issue type operations.
func (h *handlers) configProblem(ctx context.Context, err error) (int, api.Problem) {
	return h.fieldsProblem(ctx, err, "Check the field or issue type settings.")
}

func (h *handlers) ListFieldDefinitions(ctx context.Context, req api.ListFieldDefinitionsRequestObject) (api.ListFieldDefinitionsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListFieldDefinitionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListFieldDefinitions(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.ListFieldDefinitionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListFieldDefinitions200JSONResponse(page), nil
}

func (h *handlers) GetFieldDefinition(ctx context.Context, req api.GetFieldDefinitionRequestObject) (api.GetFieldDefinitionResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetFieldDefinition(ctx, p.UserID, req.Workspace, req.Field)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.GetFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetFieldDefinition200JSONResponse{Body: row, Headers: api.GetFieldDefinition200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) CreateFieldDefinition(ctx context.Context, req api.CreateFieldDefinitionRequestObject) (api.CreateFieldDefinitionResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateFieldDefinition(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), *req.Body)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.CreateFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateFieldDefinition201JSONResponse{Body: row, Headers: api.CreateFieldDefinition201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) PreviewFieldMigration(ctx context.Context, req api.PreviewFieldMigrationRequestObject) (api.PreviewFieldMigrationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.PreviewFieldMigrationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	preview, err := h.tenancy.PreviewFieldMigration(ctx, p.UserID, req.Workspace, req.Field, req.Params.IfMatch, *req.Body)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.PreviewFieldMigrationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.PreviewFieldMigration200JSONResponse(preview), nil
}

func (h *handlers) UpdateFieldDefinition(ctx context.Context, req api.UpdateFieldDefinitionRequestObject) (api.UpdateFieldDefinitionResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.UpdateFieldDefinition(ctx, p.UserID, req.Workspace, req.Field, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.UpdateFieldDefinitiondefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateFieldDefinition200JSONResponse{Body: row, Headers: api.UpdateFieldDefinition200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) ListIssueTypes(ctx context.Context, req api.ListIssueTypesRequestObject) (api.ListIssueTypesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueTypesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueTypes(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.ListIssueTypesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueTypes200JSONResponse(page), nil
}

func (h *handlers) CreateIssueType(ctx context.Context, req api.CreateIssueTypeRequestObject) (api.CreateIssueTypeResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SaveIssueType(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Body.Key, req.Body.Settings, nil, true)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.CreateIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateIssueType201JSONResponse{Body: row, Headers: api.CreateIssueType201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UpdateIssueType(ctx context.Context, req api.UpdateIssueTypeRequestObject) (api.UpdateIssueTypeResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SaveIssueType(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.TypeId, *req.Body, req.Params.IfMatch, false)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.UpdateIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateIssueType200JSONResponse{Body: row, Headers: api.UpdateIssueType200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) GetProjectIssueTypes(ctx context.Context, req api.GetProjectIssueTypesRequestObject) (api.GetProjectIssueTypesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetProjectIssueTypesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	rows, version, err := h.tenancy.GetProjectIssueTypes(ctx, p.UserID, req.Workspace, req.Project)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.GetProjectIssueTypesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetProjectIssueTypes200JSONResponse{Body: rows, Headers: api.GetProjectIssueTypes200ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) SetProjectIssueType(ctx context.Context, req api.SetProjectIssueTypeRequestObject) (api.SetProjectIssueTypeResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.SetProjectIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, version, err := h.tenancy.SetProjectIssueType(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), req.TypeId, req.Params.IfMatch, *req.Body)
	if status, problem := h.configProblem(ctx, err); status != 0 {
		return api.SetProjectIssueTypedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetProjectIssueType200JSONResponse{Body: row, Headers: api.SetProjectIssueType200ResponseHeaders{ETag: versionTag(version)}}, nil
}
