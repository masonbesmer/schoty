package tenancy

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	typeKeyPattern    = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	ErrTypeKeyTaken   = errors.New("issue type key already in use")
	ErrConfigLimit    = errors.New("configuration exceeds the supported limit")
	ErrInvalidBinding = errors.New("invalid issue field binding")
)

func issueTypeDefinition(row sqlcdb.WorkspaceIssueType) api.IssueTypeDefinition {
	return api.IssueTypeDefinition{Key: row.Key, Version: row.Version, Settings: api.IssueTypeSettings{Name: row.Name, Icon: row.Icon}}
}

func (s *Service) ListIssueTypes(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (api.IssueTypePage, error) {
	page := api.IssueTypePage{Items: []api.IssueTypeDefinition{}}
	if limit < 1 || limit > 100 {
		return page, ErrInvalidPage
	}
	var after string
	if cursor != nil {
		if len(*cursor) > 54 {
			return page, ErrInvalidPage
		}
		decoded, err := base64.RawURLEncoding.Strict().DecodeString(*cursor)
		if err != nil || !typeKeyPattern.Match(decoded) {
			return page, ErrInvalidPage
		}
		after = string(decoded)
	}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		rows, err := q.ListWorkspaceIssueTypes(ctx, sqlcdb.ListWorkspaceIssueTypesParams{WorkspaceID: workspace, AfterKey: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			token := base64.RawURLEncoding.EncodeToString([]byte(rows[limit-1].Key))
			page.NextCursor = &token
		}
		for _, row := range rows {
			page.Items = append(page.Items, issueTypeDefinition(row))
		}
		return nil
	})
	return page, err
}

func (s *Service) SaveIssueType(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, settings api.IssueTypeSettings, tag *string, create bool) (api.IssueTypeDefinition, error) {
	var result api.IssueTypeDefinition
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		name, valid := customfield.Name(settings.Name, 100)
		if !typeKeyPattern.MatchString(key) || !valid || !typeKeyPattern.MatchString(settings.Icon) {
			return customfield.ErrDefinition
		}
		if err := checkNameFree(ctx, q, "issue type", `SELECT FROM workspace_issue_types WHERE workspace_id = $1 AND lower(name) = lower($2) AND key <> $3`,
			workspace, name, key); err != nil {
			return err
		}
		var row sqlcdb.WorkspaceIssueType
		action := "issue_type.created"
		if create {
			if err := lineText("name", name, ""); err != nil {
				return err
			}
			var err error
			row, err = q.CreateWorkspaceIssueType(ctx, sqlcdb.CreateWorkspaceIssueTypeParams{WorkspaceID: workspace, Key: key, Name: name, Icon: settings.Icon})
			var conflict *pgconn.PgError
			if errors.As(err, &conflict) && conflict.Code == "23505" {
				return ErrTypeKeyTaken
			}
			if err != nil {
				return err
			}
		} else {
			action = "issue_type.updated"
			existing, err := q.GetWorkspaceIssueType(ctx, sqlcdb.GetWorkspaceIssueTypeParams{WorkspaceID: workspace, Key: key})
			if err != nil {
				return missingIssue(err)
			}
			if err := checkVersion(tag, existing.Version); err != nil {
				return err
			}
			if err := lineText("name", name, existing.Name); err != nil {
				return err
			}
			row, err = q.UpdateWorkspaceIssueType(ctx, sqlcdb.UpdateWorkspaceIssueTypeParams{WorkspaceID: workspace, Key: key, Name: name, Icon: settings.Icon})
			if err != nil {
				return err
			}
			if err := q.BumpProjectsForIssueType(ctx, sqlcdb.BumpProjectsForIssueTypeParams{WorkspaceID: workspace, TypeKey: key}); err != nil {
				return err
			}
		}
		result = issueTypeDefinition(row)
		version, err := q.BumpWorkspaceVersion(ctx, workspace)
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, action, "workspace", workspace, version)
	})
	return result, err
}

func (s *Service) GetProjectIssueTypes(ctx context.Context, actor, workspace, project uuid.UUID) (api.ProjectIssueTypes, int64, error) {
	var version int64
	result := api.ProjectIssueTypes{Items: []api.ProjectIssueType{}}
	err := s.inProject(ctx, actor, workspace, project, false, func(q *tenantTx, p Project) error {
		version = p.Version
		types, err := q.ListBoundProjectTypes(ctx, sqlcdb.ListBoundProjectTypesParams{WorkspaceID: workspace, ProjectID: project})
		if err != nil {
			return err
		}
		bindings, err := q.ListTypeFieldBindings(ctx, sqlcdb.ListTypeFieldBindingsParams{WorkspaceID: workspace, ProjectID: project})
		if err != nil {
			return err
		}
		grouped := map[string][]sqlcdb.ListTypeFieldBindingsRow{}
		for _, b := range bindings {
			grouped[b.FieldBinding.TypeKey] = append(grouped[b.FieldBinding.TypeKey], b)
		}
		for _, row := range types {
			config, err := projectTypeValue(ctx, q, row.WorkspaceIssueType, row.Active, grouped[row.WorkspaceIssueType.Key], p.Policy.CanAdminister())
			if err != nil {
				return err
			}
			if row.WorkflowID != nil {
				config.Workflow = &api.WorkflowBinding{WorkflowId: *row.WorkflowID, Version: *row.WorkflowVersion}
			}
			def, err := issueMutation{q: q, workspace: workspace}.boundWorkflow(ctx, project, row.WorkspaceIssueType.Key, true)
			if err != nil {
				return err
			}
			config.Statuses = &def.Statuses
			result.Items = append(result.Items, config)
		}
		return nil
	})
	return result, version, err
}

func projectTypeValue(ctx context.Context, q *tenantTx, row sqlcdb.WorkspaceIssueType, active bool, bindings []sqlcdb.ListTypeFieldBindingsRow, admin bool) (api.ProjectIssueType, error) {
	result := api.ProjectIssueType{Type: issueTypeDefinition(row), Active: active,
		Fields: []api.FieldBindingInput{}, Definitions: []api.FieldDefinition{}}
	for _, item := range bindings {
		def, err := fieldDefinition(item.CustomFieldDef)
		if err != nil {
			return result, err
		}
		if !admin && !def.Definition.Active {
			continue
		}
		b := item.FieldBinding
		field := api.FieldBindingInput{FieldId: b.FieldID, Required: b.Required}
		if len(b.DefaultValue) != 0 {
			if err := json.Unmarshal(b.DefaultValue, &field.Default); err != nil {
				return result, err
			}
			if customfield.IsUser(def.Definition.Kind) {
				m := issueMutation{q: q, workspace: b.WorkspaceID}
				_, err := m.normalizeFieldValue(ctx, b.ProjectID, def.Definition, *field.Default, nil)
				if errors.Is(err, customfield.ErrValue) {
					field.Default = nil
				} else if err != nil {
					return result, err
				}
			}
		}
		result.Fields = append(result.Fields, field)
		result.Definitions = append(result.Definitions, def)
	}
	return result, nil
}

func (s *Service) SetProjectIssueType(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, typeKey string, tag *string, input api.ProjectIssueTypeInput) (api.ProjectIssueType, int64, error) {
	var result api.ProjectIssueType
	var version int64
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, p Project) error {
		if !p.Policy.CanAdminister() || p.Policy.Archived {
			return ErrForbidden
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		// Left-out fields keep the bindings as they are (A07-1): a form that could not load them must not clear them.
		if input.Fields != nil && len(*input.Fields) > 50 {
			return ErrInvalidBinding
		}
		t, err := q.GetWorkspaceIssueType(ctx, sqlcdb.GetWorkspaceIssueTypeParams{WorkspaceID: workspace, Key: typeKey})
		if err != nil {
			return missingIssue(err)
		}
		_, err = q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey})
		if errors.Is(err, pgx.ErrNoRows) {
			n, err := q.CountProjectTypes(ctx, sqlcdb.CountProjectTypesParams{WorkspaceID: workspace, ProjectID: project})
			if err != nil {
				return err
			}
			if n >= 50 {
				return ErrConfigLimit
			}
		} else if err != nil {
			return err
		}
		typeParams := sqlcdb.SetProjectTypeActiveParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey, Active: input.Active}
		if err := q.SetProjectTypeActive(ctx, typeParams); err != nil {
			return err
		}
		if err := replaceTypeFieldBindings(ctx, q, workspace, project, typeKey, input.Fields); err != nil {
			return err
		}
		bindings, err := q.ListTypeFieldBindings(ctx, sqlcdb.ListTypeFieldBindingsParams{WorkspaceID: workspace, ProjectID: project, TypeKey: &typeKey})
		if err != nil {
			return err
		}
		result, err = projectTypeValue(ctx, q, t, input.Active, bindings, true)
		if err != nil {
			return err
		}
		config, err := q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey})
		if err != nil {
			return err
		}
		if config.WorkflowID != nil {
			result.Workflow = &api.WorkflowBinding{WorkflowId: *config.WorkflowID, Version: *config.WorkflowVersion}
			m := issueMutation{q: q, workspace: workspace}
			def, err := m.boundWorkflow(ctx, project, typeKey, true)
			if err != nil {
				return err
			}
			rules, err := m.fieldRules(ctx, project, typeKey)
			if err != nil {
				return err
			}
			if !workflowCompatible(def, rules) {
				return ErrWorkflowBinding
			}
		}
		version, err = q.BumpProjectVersion(ctx, sqlcdb.BumpProjectVersionParams{WorkspaceID: workspace, ID: project})
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, "project.updated", "project", project, version)
	})
	return result, version, err
}

// replaceTypeFieldBindings replaces a project type's field bindings with fields; nil leaves them unchanged.
func replaceTypeFieldBindings(ctx context.Context, q *tenantTx, workspace, project uuid.UUID, typeKey string, fields *[]api.FieldBindingInput) error {
	if fields == nil {
		return nil
	}
	if err := q.ClearTypeFieldBindings(ctx, sqlcdb.ClearTypeFieldBindingsParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey}); err != nil {
		return err
	}
	m := issueMutation{q: q, workspace: workspace}
	seen := map[uuid.UUID]bool{}
	for _, field := range *fields {
		if seen[field.FieldId] {
			return ErrInvalidBinding
		}
		seen[field.FieldId] = true
		row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: workspace, ID: field.FieldId})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidBinding
		}
		if err != nil {
			return err
		}
		def, err := fieldDefinition(row)
		if err != nil {
			return err
		}
		var raw []byte
		if field.Default != nil {
			value, err := m.normalizeFieldValue(ctx, project, def.Definition, *field.Default, nil)
			if err != nil {
				return err
			}
			raw, err = json.Marshal(value)
			if err != nil {
				return err
			}
		}
		if err := q.CreateTypeFieldBinding(ctx, sqlcdb.CreateTypeFieldBindingParams{WorkspaceID: workspace, ProjectID: project,
			TypeKey: typeKey, FieldID: field.FieldId, Required: field.Required, DefaultValue: raw}); err != nil {
			return err
		}
	}
	return nil
}
