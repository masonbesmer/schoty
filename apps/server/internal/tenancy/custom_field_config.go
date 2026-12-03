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
)

const fieldMigrationLimit = 1000

func fieldDefinition(row sqlcdb.CustomFieldDef) (api.FieldDefinition, error) {
	result := api.FieldDefinition{Id: row.ID, Version: row.Version}
	err := json.Unmarshal(row.Definition, &result.Definition)
	return result, err
}

func reserveFieldOptions(ctx context.Context, q *tenantTx, org, field uuid.UUID, def api.FieldDefinitionInput) error {
	if def.Options == nil || len(*def.Options) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(*def.Options))
	for _, option := range *def.Options {
		ids = append(ids, option.Id)
	}
	return q.ReserveFieldOptionIDs(ctx, sqlcdb.ReserveFieldOptionIDsParams{OrgID: org, FieldID: field, OptionIds: ids})
}

func (s *Service) ListFieldDefinitions(ctx context.Context, actor, org uuid.UUID, cursor *string, limit int32) (api.FieldDefinitionPage, error) {
	page := api.FieldDefinitionPage{Items: []api.FieldDefinition{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		rows, err := q.ListFieldDefinitions(ctx, sqlcdb.ListFieldDefinitionsParams{OrgID: org, AfterID: after, PageSize: limit + 1})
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

func (s *Service) GetFieldDefinition(ctx context.Context, actor, org, id uuid.UUID) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{OrgID: org, ID: id})
		if err != nil {
			return missingIssue(err)
		}
		result, err = fieldDefinition(row)
		return err
	})
	return result, err
}

func (s *Service) CreateFieldDefinition(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, input api.FieldDefinitionInput) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, _ Organization) error {
		input, err := customfield.Definition(input)
		if err != nil {
			return err
		}
		encoded, err := json.Marshal(input)
		if err != nil {
			return err
		}
		row, err := q.CreateFieldDefinition(ctx, sqlcdb.CreateFieldDefinitionParams{OrgID: org, Kind: string(input.Kind), Definition: encoded})
		if err != nil {
			return err
		}
		if err := reserveFieldOptions(ctx, q, org, row.ID, input); err != nil {
			return err
		}
		result = api.FieldDefinition{Id: row.ID, Version: row.Version, Definition: input}
		return record(ctx, q, actor, meta, org, "field.created", "field", row.ID, row.Version)
	})
	return result, err
}

func fieldProposal(ctx context.Context, q *tenantTx, org, id uuid.UUID, tag *string, input api.FieldDefinitionInput) (api.FieldDefinition, api.FieldDefinitionInput, error) {
	row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{OrgID: org, ID: id})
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

func (s *Service) PreviewFieldMigration(ctx context.Context, actor, org, id uuid.UUID, tag *string, input api.FieldDefinitionInput) (api.FieldMigrationPreview, error) {
	var result api.FieldMigrationPreview
	err := s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		old, input, err := fieldProposal(ctx, q, org, id, tag, input)
		if err != nil {
			return err
		}
		plan, err := planFieldMigration(ctx, q, org, old, input)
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

func planFieldMigration(ctx context.Context, q *tenantTx, org uuid.UUID, old api.FieldDefinition, proposal api.FieldDefinitionInput) (fieldMigration, error) {
	plan := fieldMigration{preview: api.FieldMigrationPreview{IssueIds: []uuid.UUID{}, IncompatibleDefaults: []api.FieldBindingLocation{}},
		incompatible: map[uuid.UUID]sqlcdb.ListValuesForFieldRow{}, required: map[fieldLocation]bool{}}
	values, err := q.ListValuesForField(ctx, sqlcdb.ListValuesForFieldParams{OrgID: org, FieldID: old.Id})
	if err != nil {
		return plan, err
	}
	bindings, err := q.ListBindingsForField(ctx, sqlcdb.ListBindingsForFieldParams{OrgID: org, FieldID: old.Id})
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
		Org      uuid.UUID
		Old      api.FieldDefinition
		Proposed api.FieldDefinitionInput
		Versions []stamp
		Bindings []sqlcdb.FieldBinding
	}{org, old, proposal, versions, bindings})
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

func (s *Service) UpdateFieldDefinition(ctx context.Context, actor, org, id uuid.UUID, meta AuditMeta, tag *string, input api.FieldDefinitionUpdate) (api.FieldDefinition, error) {
	var result api.FieldDefinition
	err := s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, _ Organization) error {
		old, proposal, err := fieldProposal(ctx, q, org, id, tag, input.Definition)
		if err != nil {
			return err
		}
		if old.Definition.Active != proposal.Active || !sameValueRules(old.Definition, proposal) {
			if err := validateWorkflowFieldChange(ctx, q, org, id, proposal); err != nil {
				return err
			}
		}
		if err := reserveFieldOptions(ctx, q, org, id, proposal); err != nil {
			return err
		}
		if !sameValueRules(old.Definition, proposal) || input.PreviewToken != nil || input.Mappings != nil || input.DefaultMappings != nil {
			plan, err := planFieldMigration(ctx, q, org, old, proposal)
			if err != nil {
				return err
			}
			requiresPreview := old.Definition.Kind != proposal.Kind || len(plan.incompatible) > 0 ||
				len(plan.preview.IncompatibleDefaults) > 0 || input.Mappings != nil || input.DefaultMappings != nil
			if (requiresPreview || input.PreviewToken != nil) && (input.PreviewToken == nil || *input.PreviewToken != plan.preview.PreviewToken) {
				return ErrFieldMigration
			}
			if err := applyDefaultMappings(ctx, q, org, id, proposal, plan.preview.IncompatibleDefaults, input.DefaultMappings); err != nil {
				return err
			}
			if err := applyFieldMappings(ctx, q, actor, org, meta, id, proposal, plan, input.Mappings); err != nil {
				return err
			}
		}
		encoded, err := json.Marshal(proposal)
		if err != nil {
			return err
		}
		row, err := q.UpdateFieldDefinition(ctx, sqlcdb.UpdateFieldDefinitionParams{OrgID: org, ID: id, Kind: string(proposal.Kind), Definition: encoded})
		if err != nil {
			return err
		}
		if err := q.BumpProjectsForFieldDefinition(ctx, sqlcdb.BumpProjectsForFieldDefinitionParams{OrgID: org, FieldID: id}); err != nil {
			return err
		}
		result = api.FieldDefinition{Id: row.ID, Version: row.Version, Definition: proposal}
		return record(ctx, q, actor, meta, org, "field.updated", "field", id, row.Version)
	})
	return result, err
}

func applyDefaultMappings(ctx context.Context, q *tenantTx, org, field uuid.UUID, def api.FieldDefinitionInput,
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
	m := issueMutation{q: q, org: org}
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
		if err := q.SetMigratedFieldDefault(ctx, sqlcdb.SetMigratedFieldDefaultParams{OrgID: org,
			ProjectID: mapping.ProjectId, TypeKey: mapping.Type, FieldID: field, DefaultValue: raw}); err != nil {
			return err
		}
	}
	return nil
}

func applyFieldMappings(ctx context.Context, q *tenantTx, actor, org uuid.UUID, meta AuditMeta, id uuid.UUID, def api.FieldDefinitionInput,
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
	m := issueMutation{q: q, org: org}
	seen := map[uuid.UUID]bool{}
	for _, mapping := range *mappings {
		row, ok := plan.incompatible[mapping.IssueId]
		if !ok || seen[mapping.IssueId] || (mapping.Value == nil && def.Active && plan.required[fieldLocation{row.ProjectID, row.TypeKey}]) {
			return ErrFieldMappings
		}
		seen[mapping.IssueId] = true
		if mapping.Value == nil {
			if err := q.ClearIssueFieldValue(ctx, sqlcdb.ClearIssueFieldValueParams{OrgID: org, IssueID: mapping.IssueId, FieldID: id}); err != nil {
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
		version, err := q.BumpIssueVersion(ctx, sqlcdb.BumpIssueVersionParams{OrgID: org, ID: mapping.IssueId})
		if err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, org, "issue.updated", "issue", mapping.IssueId, version); err != nil {
			return err
		}
	}
	return nil
}
