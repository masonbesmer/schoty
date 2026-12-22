package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"reflect"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

var (
	ErrFieldMigration = errors.New("field change requires a current migration preview")
	ErrFieldMappings  = errors.New("field migration requires explicit compatible mappings")
	ErrFieldOptions   = errors.New("existing option IDs must be preserved")
	// ErrFieldName: field names are unique per workspace in any letter case (ADR 0122).
	ErrFieldName = errors.New("custom field: name already used in this workspace")
)

// fieldWriteError maps the unique index on the name in any letter case (ADR 0122).
func fieldWriteError(err error) error {
	if isUniqueViolation(err) {
		return ErrFieldName
	}
	return err
}

const fieldMigrationLimit = 1000

func fieldDefinition(row sqlcdb.CustomFieldDef) (api.FieldDefinition, error) {
	result := api.FieldDefinition{Id: row.ID, Version: row.Version}
	err := json.Unmarshal(row.Definition, &result.Definition)
	return result, err
}

func reserveFieldOptions(ctx context.Context, q *tenantTx, workspace, field uuid.UUID, def api.FieldDefinitionInput) error {
	if def.Options == nil || len(*def.Options) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(*def.Options))
	for _, option := range *def.Options {
		ids = append(ids, option.Id)
	}
	return q.ReserveFieldOptionIDs(ctx, sqlcdb.ReserveFieldOptionIDsParams{WorkspaceID: workspace, FieldID: field, OptionIds: ids})
}

func (s *Service) ListFieldDefinitions(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (api.FieldDefinitionPage, error) {
	page := api.FieldDefinitionPage{Items: []api.FieldDefinition{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.ListFieldDefinitions(ctx, sqlcdb.ListFieldDefinitionsParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			def, err := fieldDefinition(row)
			if err != nil {
				return err
			}
			page.Items = append(page.Items, def)
		}
		return nil
	})
	return page, err
}

func (s *Service) GetFieldDefinition(ctx context.Context, actor, workspace, id uuid.UUID) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: workspace, ID: id})
		if err != nil {
			return missingIssue(err)
		}
		result, err = fieldDefinition(row)
		return err
	})
	return result, err
}

func (s *Service) CreateFieldDefinition(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, input api.FieldDefinitionInput) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		input, err := customfield.Definition(input)
		if err != nil {
			return err
		}
		if err := lineTexts("name", fieldNames(input), nil); err != nil {
			return err
		}
		encoded, err := json.Marshal(input)
		if err != nil {
			return err
		}
		row, err := q.CreateFieldDefinition(ctx, sqlcdb.CreateFieldDefinitionParams{WorkspaceID: workspace, Kind: string(input.Kind), Definition: encoded})
		if err != nil {
			return fieldWriteError(err)
		}
		if err := reserveFieldOptions(ctx, q, workspace, row.ID, input); err != nil {
			return err
		}
		result = api.FieldDefinition{Id: row.ID, Version: row.Version, Definition: input}
		return record(ctx, q, actor, meta, workspace, "field.created", "field", row.ID, row.Version)
	})
	return result, err
}

// fieldNames are the names a field definition shows: its own and its choices'.
func fieldNames(def api.FieldDefinitionInput) []string {
	names := []string{def.Name}
	if def.Options != nil {
		for _, option := range *def.Options {
			names = append(names, option.Name)
		}
	}
	return names
}

func fieldProposal(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, tag *string, input api.FieldDefinitionInput) (api.FieldDefinition, api.FieldDefinitionInput, error) {
	row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: workspace, ID: id})
	if err != nil {
		return api.FieldDefinition{}, input, missingIssue(err)
	}
	if err := checkVersion(tag, row.Version); err != nil {
		return api.FieldDefinition{}, input, err
	}
	old, err := fieldDefinition(row)
	if err != nil {
		return old, input, err
	}
	input, err = customfield.Definition(input)
	if err != nil {
		return old, input, err
	}
	if err := lineTexts("name", fieldNames(input), fieldNames(old.Definition)); err != nil {
		return old, input, err
	}
	if old.Definition.Kind == input.Kind && old.Definition.Options != nil {
		proposed := map[uuid.UUID]bool{}
		if input.Options != nil {
			for _, option := range *input.Options {
				proposed[option.Id] = true
			}
		}
		for _, option := range *old.Definition.Options {
			if !proposed[option.Id] {
				return old, input, ErrFieldOptions
			}
		}
	}
	return old, input, nil
}

func (s *Service) PreviewFieldMigration(ctx context.Context, actor, workspace, id uuid.UUID, tag *string, input api.FieldDefinitionInput) (api.FieldMigrationPreview, error) {
	var result api.FieldMigrationPreview
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		old, input, err := fieldProposal(ctx, q, workspace, id, tag, input)
		if err != nil {
			return err
		}
		plan, err := planFieldMigration(ctx, q, workspace, old, input)
		result = plan.preview
		return err
	})
	return result, err
}

type fieldLocation struct {
	project uuid.UUID
	typeKey string
}

type fieldMigration struct {
	preview      api.FieldMigrationPreview
	incompatible map[uuid.UUID]sqlcdb.ListValuesForFieldRow
	required     map[fieldLocation]bool
}

func planFieldMigration(ctx context.Context, q *tenantTx, workspace uuid.UUID, old api.FieldDefinition, proposal api.FieldDefinitionInput) (fieldMigration, error) {
	plan := fieldMigration{preview: api.FieldMigrationPreview{IssueIds: []uuid.UUID{}, IncompatibleDefaults: []api.FieldBindingLocation{}},
		incompatible: map[uuid.UUID]sqlcdb.ListValuesForFieldRow{}, required: map[fieldLocation]bool{}}
	values, err := q.ListValuesForField(ctx, sqlcdb.ListValuesForFieldParams{WorkspaceID: workspace, FieldID: old.Id})
	if err != nil {
		return plan, err
	}
	bindings, err := q.ListBindingsForField(ctx, sqlcdb.ListBindingsForFieldParams{WorkspaceID: workspace, FieldID: old.Id})
	if err != nil {
		return plan, err
	}
	if len(values) > fieldMigrationLimit || len(bindings) > fieldMigrationLimit {
		return plan, ErrConfigLimit
	}
	newKind := old.Definition.Kind != proposal.Kind
	for _, row := range values {
		value := row.IssueFieldValue
		compatible, err := fieldCompatible(proposal, value.Value, true)
		if err != nil {
			return plan, err
		}
		if newKind || !compatible {
			plan.preview.IssueIds = append(plan.preview.IssueIds, value.IssueID)
			plan.incompatible[value.IssueID] = row
		}
	}
	for _, binding := range bindings {
		plan.required[fieldLocation{binding.ProjectID, binding.TypeKey}] = binding.Required
		if len(binding.DefaultValue) == 0 {
			continue
		}
		compatible, err := fieldCompatible(proposal, binding.DefaultValue, false)
		if err != nil {
			return plan, err
		}
		if newKind || !compatible {
			plan.preview.IncompatibleDefaults = append(plan.preview.IncompatibleDefaults,
				api.FieldBindingLocation{ProjectId: binding.ProjectID, Type: binding.TypeKey})
		}
	}
	// Only issue identifiers and versions are needed to bind the plan to current values.
	type stamp struct {
		ID      uuid.UUID
		Version int64
	}
	versions := make([]stamp, len(values))
	for i, value := range values {
		versions[i] = stamp{value.IssueFieldValue.IssueID, value.Version}
	}
	snapshot, err := json.Marshal(struct {
		Workspace uuid.UUID
		Old       api.FieldDefinition
		Proposed  api.FieldDefinitionInput
		Versions  []stamp
		Bindings  []sqlcdb.FieldBinding
	}{workspace, old, proposal, versions, bindings})
	if err != nil {
		return plan, err
	}
	digest := sha256.Sum256(snapshot)
	plan.preview.PreviewToken = hex.EncodeToString(digest[:])
	return plan, nil
}

func fieldCompatible(proposal api.FieldDefinitionInput, raw []byte, keepRetired bool) (bool, error) {
	var value api.FieldValue
	if err := json.Unmarshal(raw, &value); err != nil {
		return false, err
	}
	var previous *api.FieldValue
	if keepRetired {
		previous = &value
	}
	_, err := customfield.Value(proposal, value, previous)
	return err == nil, nil
}

func sameValueRules(a, b api.FieldDefinitionInput) bool {
	a.Name, a.Active = "", false
	b.Name, b.Active = "", false
	return reflect.DeepEqual(a, b)
}

func (s *Service) UpdateFieldDefinition(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, input api.FieldDefinitionUpdate) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		old, proposal, err := fieldProposal(ctx, q, workspace, id, tag, input.Definition)
		if err != nil {
			return err
		}
		if old.Definition.Active != proposal.Active || !sameValueRules(old.Definition, proposal) {
			if err := validateWorkflowFieldChange(ctx, q, workspace, id, proposal); err != nil {
				return err
			}
		}
		if err := reserveFieldOptions(ctx, q, workspace, id, proposal); err != nil {
			return err
		}
		if !sameValueRules(old.Definition, proposal) || input.PreviewToken != nil || input.Mappings != nil || input.DefaultMappings != nil {
			plan, err := planFieldMigration(ctx, q, workspace, old, proposal)
			if err != nil {
				return err
			}
			requiresPreview := old.Definition.Kind != proposal.Kind || len(plan.incompatible) > 0 ||
				len(plan.preview.IncompatibleDefaults) > 0 || input.Mappings != nil || input.DefaultMappings != nil
			if (requiresPreview || input.PreviewToken != nil) && (input.PreviewToken == nil || *input.PreviewToken != plan.preview.PreviewToken) {
				return ErrFieldMigration
			}
			if err := applyDefaultMappings(ctx, q, workspace, id, proposal, plan.preview.IncompatibleDefaults, input.DefaultMappings); err != nil {
				return err
			}
			if err := applyFieldMappings(ctx, q, actor, workspace, meta, id, proposal, plan, input.Mappings); err != nil {
				return err
			}
		}
		encoded, err := json.Marshal(proposal)
		if err != nil {
			return err
		}
		row, err := q.UpdateFieldDefinition(ctx, sqlcdb.UpdateFieldDefinitionParams{WorkspaceID: workspace, ID: id, Kind: string(proposal.Kind), Definition: encoded})
		if err != nil {
			return fieldWriteError(err)
		}
		if err := q.BumpProjectsForFieldDefinition(ctx, sqlcdb.BumpProjectsForFieldDefinitionParams{WorkspaceID: workspace, FieldID: id}); err != nil {
			return err
		}
		result = api.FieldDefinition{Id: row.ID, Version: row.Version, Definition: proposal}
		return record(ctx, q, actor, meta, workspace, "field.updated", "field", id, row.Version)
	})
	return result, err
}

func applyDefaultMappings(ctx context.Context, q *tenantTx, workspace, field uuid.UUID, def api.FieldDefinitionInput,
	incompatible []api.FieldBindingLocation, mappings *[]api.FieldDefaultMapping,
) error {
	if mappings == nil {
		if len(incompatible) != 0 {
			return ErrFieldMappings
		}
		return nil
	}
	if len(*mappings) != len(incompatible) {
		return ErrFieldMappings
	}
	pending := make(map[fieldLocation]bool, len(incompatible))
	for _, binding := range incompatible {
		pending[fieldLocation{binding.ProjectId, binding.Type}] = true
	}
	m := issueMutation{q: q, workspace: workspace}
	for _, mapping := range *mappings {
		location := fieldLocation{mapping.ProjectId, mapping.Type}
		if !pending[location] {
			return ErrFieldMappings
		}
		delete(pending, location)
		var raw []byte
		if mapping.Value != nil {
			value, err := m.normalizeFieldValue(ctx, mapping.ProjectId, def, *mapping.Value, nil)
			if err != nil {
				return err
			}
			raw, err = json.Marshal(value)
			if err != nil {
				return err
			}
		}
		if err := q.SetMigratedFieldDefault(ctx, sqlcdb.SetMigratedFieldDefaultParams{WorkspaceID: workspace,
			ProjectID: mapping.ProjectId, TypeKey: mapping.Type, FieldID: field, DefaultValue: raw}); err != nil {
			return err
		}
	}
	return nil
}

func applyFieldMappings(ctx context.Context, q *tenantTx, actor, workspace uuid.UUID, meta AuditMeta, id uuid.UUID, def api.FieldDefinitionInput,
	plan fieldMigration, mappings *[]api.FieldMigrationMapping,
) error {
	if mappings == nil {
		if len(plan.incompatible) != 0 {
			return ErrFieldMappings
		}
		return nil
	}
	if len(*mappings) != len(plan.incompatible) {
		return ErrFieldMappings
	}
	m := issueMutation{q: q, workspace: workspace}
	seen := map[uuid.UUID]bool{}
	for _, mapping := range *mappings {
		row, ok := plan.incompatible[mapping.IssueId]
		if !ok || seen[mapping.IssueId] || (mapping.Value == nil && def.Active && plan.required[fieldLocation{row.ProjectID, row.TypeKey}]) {
			return ErrFieldMappings
		}
		seen[mapping.IssueId] = true
		if mapping.Value == nil {
			if err := q.ClearIssueFieldValue(ctx, sqlcdb.ClearIssueFieldValueParams{WorkspaceID: workspace, IssueID: mapping.IssueId, FieldID: id}); err != nil {
				return err
			}
		} else {
			value, err := m.normalizeFieldValue(ctx, row.ProjectID, def, *mapping.Value, nil)
			if err != nil {
				return err
			}
			if err := m.storeFieldValue(ctx, mapping.IssueId, id, def.Kind, value); err != nil {
				return err
			}
		}
		version, err := q.BumpIssueVersion(ctx, sqlcdb.BumpIssueVersionParams{WorkspaceID: workspace, ID: mapping.IssueId})
		if err != nil {
			return err
		}
		if err := recordIssueChanges(ctx, q, actor, meta, workspace, "issue.updated", mapping.IssueId, version, []api.IssueActivityChange{{Field: "customFields"}}); err != nil {
			return err
		}
	}
	return nil
}
