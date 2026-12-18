package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/emailaddr"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	openapi_types "github.com/oapi-codegen/runtime/types"
)

// Custom field columns of a CSV import (QA A17-4): CsvImportFieldMapping maps further headers to custom field ids.

// csvFieldColumns resolves the field mapping (JSON header to field id) to column indexes. A header may be in the
// field mapping or the mapping, not both, and a field may come from one column.
func csvFieldColumns(headers []string, mapping api.CsvImportMapping, raw *string) (api.CsvImportFieldMapping, map[uuid.UUID]int, error) {
	if raw == nil {
		return nil, nil, nil
	}
	invalid := func(detail string) error { return CSVFileError{"invalid_mapping", detail} }
	fields := api.CsvImportFieldMapping{}
	if err := json.Unmarshal([]byte(*raw), &fields); err != nil {
		return nil, nil, invalid("The field mapping is not a JSON object of header to custom field id.")
	}
	fields, ok := trimmedKeys(fields)
	if !ok {
		return nil, nil, invalid("Two mapped headers differ only in spaces.")
	}
	if len(fields) > 50 {
		return nil, nil, invalid("At most 50 columns may be custom fields.")
	}
	columns := map[uuid.UUID]int{}
	for h, id := range fields {
		i := slices.Index(headers, h)
		switch {
		case i < 0:
			return nil, nil, invalid("No column is named " + strconv.Quote(h) + ".")
		case slices.Index(headers[i+1:], h) >= 0:
			return nil, nil, invalid("Several columns are named " + strconv.Quote(h) + "; a custom field comes from one column.")
		case mapping[h] != "":
			return nil, nil, invalid("The column " + strconv.Quote(h) + " is mapped twice.")
		}
		if _, repeated := columns[id]; repeated {
			return nil, nil, invalid("A custom field comes from one column.")
		}
		columns[id] = i
	}
	return fields, columns, nil
}

// csvRowFields reads the row's non-empty custom field cells.
func csvRowFields(record []string, columns map[uuid.UUID]int) map[uuid.UUID]string {
	if len(columns) == 0 {
		return nil
	}
	cells := map[uuid.UUID]string{}
	for id, i := range columns {
		if cell := strings.TrimSpace(csvUncell(record[i])); cell != "" {
			cells[id] = cell
		}
	}
	return cells
}

// loadFields reads the mapped fields, which must be active and bound to an active type of the project, and adds
// the emails of person-field cells to the people looked up for the import.
func (l *csvLookups) loadFields(ctx context.Context, plan csvPlan) ([]string, error) {
	l.fields = map[uuid.UUID]api.FieldDefinitionInput{}
	var emails []string
	for _, id := range plan.fieldMapping {
		bound, err := l.m.q.HasIssueFieldFilterBinding(ctx, sqlcdb.HasIssueFieldFilterBindingParams{WorkspaceID: l.m.workspace, ProjectID: l.project.ID, FieldID: id})
		if err != nil {
			return nil, err
		}
		var def api.FieldDefinition
		if bound {
			row, err := l.m.q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: l.m.workspace, ID: id})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return nil, err
			}
			if err == nil {
				if def, err = fieldDefinition(row); err != nil {
					return nil, err
				}
			}
		}
		if !bound || !def.Definition.Active {
			return nil, CSVFileError{"invalid_mapping", "No active custom field of this project has the id " + id.String() + "."}
		}
		l.fields[id] = def.Definition
		if customfield.IsUser(def.Definition.Kind) {
			for _, row := range plan.rows {
				for _, e := range csvList([]string{row.fields[id]}) {
					if _, normalized, err := emailaddr.Normalize(e); err == nil && !slices.Contains(emails, normalized) {
						emails = append(emails, normalized)
					}
				}
			}
		}
	}
	return emails, nil
}

var csvDecimal = regexp.MustCompile(`^-?[0-9]+(\.[0-9]+)?$`)

// csvFieldValue reads a cell as a value of the field's kind; false when it does not read. Bounds, lengths and
// retired options are then checked by the same rules as any edit (customfield.Value).
func (l *csvLookups) csvFieldValue(def api.FieldDefinitionInput, cell string) (api.FieldValue, bool) {
	var value api.FieldValue
	switch def.Kind {
	case "short-text", "long-text", "url":
		value.Text = &cell
	case "integer":
		n, err := strconv.ParseInt(cell, 10, 64)
		if err != nil {
			return value, false
		}
		value.Integer = &n
	case "decimal":
		if !csvDecimal.MatchString(cell) {
			return value, false
		}
		value.Decimal = &cell
	case "boolean":
		switch strings.ToLower(cell) {
		case "true", "yes", "1":
			value.Boolean = ptr(true)
		case "false", "no", "0":
			value.Boolean = ptr(false)
		default:
			return value, false
		}
	case "date":
		date, ok := parseCSVDate(cell)
		if !ok {
			return value, false
		}
		value.Date = &openapi_types.Date{Time: date.Time}
	case "datetime":
		at, err := time.Parse(time.RFC3339, cell)
		if err != nil {
			return value, false
		}
		value.DateTime = &at
	case "single-select", "multi-select":
		option := func(name string) (uuid.UUID, bool) {
			if def.Options != nil {
				for _, o := range *def.Options {
					if strings.EqualFold(o.Name, name) {
						return o.Id, true
					}
				}
			}
			return uuid.Nil, false
		}
		ids := []uuid.UUID{}
		if id, ok := option(cell); ok {
			ids = append(ids, id)
		} else if def.Kind == "single-select" {
			return value, false
		} else {
			for _, name := range csvList([]string{cell}) {
				id, ok := option(name)
				if !ok {
					return value, false
				}
				ids = append(ids, id)
			}
		}
		value.Ids = &ids
	case "user", "multi-user":
		ids := []uuid.UUID{}
		for _, email := range csvList([]string{cell}) {
			_, normalized, _ := emailaddr.Normalize(email)
			id, ok := l.assignees[normalized]
			if !ok {
				return value, false
			}
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
		if def.Kind == "user" && len(ids) != 1 {
			return value, false
		}
		value.Ids = &ids
	default:
		return value, false
	}
	return value, true
}

// csvFieldValues reads a row's custom field cells; a cell that does not read is a row error naming it.
func (l *csvLookups) csvFieldValues(row csvRow, fail func(field api.CsvImportField, code, value string)) *api.IssueFieldValues {
	if len(row.fields) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(row.fields))
	for id := range row.fields {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	values := api.IssueFieldValues{}
	for _, id := range ids {
		value, ok := l.csvFieldValue(l.fields[id], row.fields[id])
		if !ok {
			fail(api.CsvImportField("customFields."+id.String()), "invalid_value", row.fields[id])
			continue
		}
		values = append(values, api.IssueFieldValue{FieldId: id, Value: &value})
	}
	return &values
}

// withFields reads the field mapping and each row's custom field cells into the plan.
func (p *csvPlan) withFields(raw *string) error {
	fields, columns, err := csvFieldColumns(p.headers, p.mapping, raw)
	if err != nil {
		return err
	}
	p.fieldMapping = fields
	for i, record := range p.records {
		p.rows[i].fields = csvRowFields(record, columns)
	}
	return nil
}
