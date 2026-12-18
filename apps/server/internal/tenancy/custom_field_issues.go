package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

type IssueFieldFilter struct {
	Field    *uuid.UUID
	Operator *string
	Value    *string
}

func prepareIssueFieldFilter(ctx context.Context, q *tenantTx, workspace uuid.UUID, project *uuid.UUID, filter IssueFieldFilter, params *sqlcdb.ListIssuesParams) error {
	if filter.Field == nil && filter.Operator == nil && filter.Value == nil {
		return nil
	}
	if project == nil || filter.Field == nil || filter.Operator == nil || filter.Value == nil {
		return customfield.ErrFilter
	}
	bound, err := q.HasIssueFieldFilterBinding(ctx, sqlcdb.HasIssueFieldFilterBindingParams{WorkspaceID: workspace, ProjectID: *project, FieldID: *filter.Field})
	if err != nil {
		return err
	}
	if !bound {
		return ErrNotFound
	}
	row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: workspace, ID: *filter.Field})
	if err != nil {
		return missingIssue(err)
	}
	def, err := fieldDefinition(row)
	if err != nil {
		return err
	}
	if !def.Definition.Active {
		return ErrNotFound
	}
	value, err := customfield.Filter(def.Definition, *filter.Operator, *filter.Value)
	if err != nil {
		return err
	}
	params.FilterField, params.FilterOperator = filter.Field, *filter.Operator
	params.FilterValue, err = json.Marshal(value)
	return err
}

func (m issueMutation) normalizeFieldValue(ctx context.Context, project uuid.UUID, def api.FieldDefinitionInput, value api.FieldValue, prior *api.FieldValue) (api.FieldValue, error) {
	value, err := customfield.Value(def, value, prior)
	if err != nil {
		return value, err
	}
	if customfield.IsUser(def.Kind) {
		// People already in the value may stay, such as a disabled account (A12-2).
		added := slices.Clone(*value.Ids)
		if prior != nil && prior.Ids != nil {
			added = slices.DeleteFunc(added, func(id uuid.UUID) bool { return slices.Contains(*prior.Ids, id) })
		}
		if err := m.validateAssignees(ctx, project, added); err != nil {
			var fieldErr IssueFieldError
			if errors.As(err, &fieldErr) {
				err = customfield.ErrValue
			}
			return value, err
		}
	}
	return value, nil
}

func (m issueMutation) storeFieldValue(ctx context.Context, issue, field uuid.UUID, kind api.FieldKind, value api.FieldValue) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := m.q.SetIssueFieldValue(ctx, sqlcdb.SetIssueFieldValueParams{
		WorkspaceID: m.workspace, IssueID: issue, FieldID: field, Kind: string(kind), Value: raw,
	}); err != nil {
		return err
	}
	if err := m.q.ClearIssueFieldRefs(ctx, sqlcdb.ClearIssueFieldRefsParams{WorkspaceID: m.workspace, IssueID: issue, FieldID: field}); err != nil {
		return err
	}
	switch {
	case customfield.IsSelection(kind):
		return m.q.AddIssueFieldOptionRefs(ctx, sqlcdb.AddIssueFieldOptionRefsParams{
			WorkspaceID: m.workspace, IssueID: issue, FieldID: field, OptionIds: *value.Ids,
		})
	case customfield.IsUser(kind):
		return m.q.AddIssueFieldUserRefs(ctx, sqlcdb.AddIssueFieldUserRefsParams{
			WorkspaceID: m.workspace, IssueID: issue, FieldID: field, UserIds: *value.Ids,
		})
	default:
		return nil
	}
}

type issueFieldRule struct {
	definition api.FieldDefinitionInput
	binding    sqlcdb.FieldBinding
}

func (m issueMutation) fieldRules(ctx context.Context, project uuid.UUID, typeKey string) (map[uuid.UUID]issueFieldRule, error) {
	bindings, err := m.q.ListTypeFieldBindings(ctx, sqlcdb.ListTypeFieldBindingsParams{WorkspaceID: m.workspace, ProjectID: project, TypeKey: &typeKey})
	if err != nil {
		return nil, err
	}
	rules := make(map[uuid.UUID]issueFieldRule, len(bindings))
	for _, item := range bindings {
		def, err := fieldDefinition(item.CustomFieldDef)
		if err != nil {
			return nil, err
		}
		if def.Definition.Active {
			rules[def.Id] = issueFieldRule{def.Definition, item.FieldBinding}
		}
	}
	return rules, nil
}

func (m issueMutation) applyCustomFields(ctx context.Context, row sqlcdb.Issue, project uuid.UUID, changes *api.IssueFieldValues, entering bool) error {
	if !entering && changes == nil {
		return nil
	}
	rules, err := m.fieldRules(ctx, project, row.TypeKey)
	if err != nil {
		return err
	}
	prior := map[uuid.UUID]*api.FieldValue{}
	rows, err := m.q.ListIssueFieldValues(ctx, sqlcdb.ListIssueFieldValuesParams{WorkspaceID: m.workspace, IssueIds: []uuid.UUID{row.ID}})
	if err != nil {
		return err
	}
	for _, stored := range rows {
		var parsed api.FieldValue
		if err := json.Unmarshal(stored.Value, &parsed); err != nil {
			return err
		}
		prior[stored.FieldID] = &parsed
	}
	final := make(map[uuid.UUID]*api.FieldValue, len(prior))
	for id, value := range prior {
		final[id] = value
	}
	changed := map[uuid.UUID]bool{}
	if changes != nil {
		if len(*changes) > 50 {
			return customfield.ErrValue
		}
		for _, change := range *changes {
			id := change.FieldId
			if changed[id] || id == uuid.Nil {
				return customfield.ErrValue
			}
			changed[id] = true
			if change.Value == nil {
				if rule, ok := rules[id]; !ok && prior[id] == nil || ok && rule.binding.Required {
					return customFieldError(id, "cannot_clear")
				}
				delete(final, id)
			} else {
				if _, ok := rules[id]; !ok {
					return customFieldError(id, "not_applicable")
				}
				final[id] = change.Value
			}
		}
	}
	if entering {
		for id := range final {
			if _, ok := rules[id]; !ok {
				return customFieldError(id, "not_applicable")
			}
		}
		for id, rule := range rules {
			if final[id] != nil || changed[id] {
				continue
			}
			if len(rule.binding.DefaultValue) != 0 {
				var value api.FieldValue
				if err := json.Unmarshal(rule.binding.DefaultValue, &value); err != nil {
					return err
				}
				final[id], changed[id] = &value, true
			} else if rule.binding.Required {
				return customFieldError(id, "required")
			}
		}
	}
	if len(final) > 50 {
		return customfield.ErrValue
	}
	for id, value := range final {
		if !entering && !changed[id] {
			continue
		}
		rule := rules[id]
		value, err := m.normalizeFieldValue(ctx, project, rule.definition, *value, prior[id])
		if errors.Is(err, customfield.ErrValue) {
			return customFieldError(id, "invalid_value")
		}
		if err != nil {
			return err
		}
		if changed[id] {
			if err := m.storeFieldValue(ctx, row.ID, id, rule.definition.Kind, value); err != nil {
				return err
			}
		}
	}
	for id := range changed {
		if final[id] == nil {
			if err := m.q.ClearIssueFieldValue(ctx, sqlcdb.ClearIssueFieldValueParams{WorkspaceID: m.workspace, IssueID: row.ID, FieldID: id}); err != nil {
				return err
			}
		}
	}
	return nil
}

func customFieldError(id uuid.UUID, code string) IssueFieldError {
	return IssueFieldError{Field: "customFields." + id.String(), Code: code}
}
