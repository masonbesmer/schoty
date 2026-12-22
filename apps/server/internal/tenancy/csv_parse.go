package tenancy

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/plaintext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

// CSV import limits (docs/20, ADR 0058).
const (
	CSVMaxBytes     = 5 << 20
	csvMaxRows      = 1000
	csvMaxColumns   = 1000
	csvMaxCellBytes = 64 << 10
	csvMaxListSize  = 50  // labels and assignees per issue, as validReferenceIDs
	csvMaxKeyRunes  = 255 // externalKey
	csvMaxEmails    = 200 // distinct assignee emails per file
)

// CSVFileError rejects the whole file or mapping (422 unless Code is csv_too_large).
type CSVFileError struct{ Code, Detail string }

func (e CSVFileError) Error() string { return "csv: " + e.Code + ": " + e.Detail }

// csvPresets map export headers of Jira Cloud ("Export Excel CSV (all fields)") and Linear
// (workspace CSV export) to fields, matched case-insensitively (ADR 0058).
var csvPresets = map[string]map[string]api.CsvImportField{
	"jira": {
		"summary": "title", "description": "description", "issue type": "type", "status": "status", "priority": "priority",
		"labels": "labels", "due date": "dueDate", "custom field (start date)": "startDate", "issue key": "externalKey",
	},
	"linear": {
		"title": "title", "description": "description", "status": "status", "priority": "priority",
		"labels": "labels", "due date": "dueDate", "id": "externalKey",
	},
}

// csvPriorities are matched case-insensitively; Jira's and Linear's extra names map to the
// nearest Schoty priority.
var csvPriorities = map[string]string{
	"none": "none", "low": "low", "medium": "medium", "high": "high", "urgent": "urgent",
	"highest": "urgent", "lowest": "low", "no priority": "none",
}

var csvDateLayouts = []string{time.DateOnly, time.RFC3339, "02/Jan/06 3:04 PM", "02/Jan/06"}

type csvRow struct {
	title, description, typ, status, priority, externalKey string
	parent, milestone                                      string
	labels, assignees                                      []string
	start, due                                             *pgtype.Date
	errors                                                 []api.CsvRowError
	fields                                                 map[uuid.UUID]string  // custom field cells (csv_fields.go)
	values                                                 *api.IssueFieldValues // read from fields
}

type csvPlan struct {
	headers      []string
	mapping      api.CsvImportMapping
	fieldMapping api.CsvImportFieldMapping
	records      [][]string
	rows         []csvRow
}

// parseCSV reads an RFC 4180 file (optional UTF-8 BOM, CRLF or LF) with a header row.
func parseCSV(ctx context.Context, data []byte) ([]string, [][]string, error) {
	if len(data) > CSVMaxBytes {
		return nil, nil, CSVFileError{"csv_too_large", "The file is larger than 5 MiB."}
	}
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(data) {
		return nil, nil, CSVFileError{"invalid_csv", "The file is not UTF-8."}
	}
	r := csv.NewReader(bytes.NewReader(data))
	headers, err := r.Read()
	if errors.Is(err, io.EOF) {
		return nil, nil, CSVFileError{"invalid_csv", "The file is empty."}
	}
	if err != nil {
		return nil, nil, csvSyntaxError(err, headers, nil, 0)
	}
	if len(headers) > csvMaxColumns {
		return nil, nil, CSVFileError{"invalid_csv", "The file has more than 1,000 columns."}
	}
	for i := range headers {
		headers[i] = strings.TrimSpace(headers[i])
	}
	tooLong := func(record []string) bool {
		return slices.ContainsFunc(record, func(cell string) bool { return len(cell) > csvMaxCellBytes })
	}
	if tooLong(headers) {
		return nil, nil, CSVFileError{"invalid_csv", "A cell is longer than 64 KiB."}
	}
	// One column with another separator in its name is a file saved with that separator (QA P08-005): read as it is,
	// each whole line would become a title.
	for _, separator := range []struct{ char, name string }{{";", "semicolons"}, {"\t", "tabs"}} {
		if len(headers) == 1 && strings.Contains(headers[0], separator.char) {
			return nil, nil, CSVFileError{"invalid_csv", "The file’s columns seem to be separated by " + separator.name + ". Save it with commas between the columns and send it again."}
		}
	}
	// Headers are stored with the result; PostgreSQL text cannot hold NUL.
	if slices.ContainsFunc(headers, func(h string) bool { return strings.ContainsRune(h, 0) }) {
		return nil, nil, CSVFileError{"invalid_csv", "A header contains a NUL character."}
	}
	var records [][]string
	for {
		record, err := r.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, nil, csvSyntaxError(err, headers, record, len(records)+1)
		}
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		if len(records) == csvMaxRows {
			return nil, nil, CSVFileError{"too_many_rows", "The file has more than 1,000 rows."}
		}
		if tooLong(record) {
			return nil, nil, CSVFileError{"invalid_csv", "A cell is longer than 64 KiB."}
		}
		records = append(records, record)
	}
	if len(records) == 0 {
		return nil, nil, CSVFileError{"invalid_csv", "The file has no rows after the header."}
	}
	return headers, records, nil
}

// csvSyntaxError says in words what the CSV reader refused: row is the row's number after the header (0 for the header
// itself), as in the result.
func csvSyntaxError(err error, headers, record []string, row int) error {
	var parse *csv.ParseError
	if !errors.As(err, &parse) {
		return err
	}
	where := "The header row"
	if row > 0 {
		where = "Row " + strconv.Itoa(row) + " (line " + strconv.Itoa(parse.StartLine) + " of the file)"
	}
	detail := where + " cannot be read as CSV."
	switch {
	case errors.Is(err, csv.ErrFieldCount):
		values := strconv.Itoa(len(record)) + " columns"
		if len(record) == 1 {
			values = "1 column"
		}
		detail = where + " has " + values + ", but the header row has " + strconv.Itoa(len(headers)) + ". Values that contain a comma must be in double quotes."
	case errors.Is(err, csv.ErrBareQuote):
		detail = where + " has a double quote inside a value that is not quoted. Put the value in double quotes and write each quote inside it twice."
	case errors.Is(err, csv.ErrQuote):
		detail = where + " has a quoted value that does not end properly. Close its double quote, and write each quote inside it twice."
	}
	return CSVFileError{"invalid_csv", detail}
}

// csvColumns resolves the mapping (explicit JSON or a preset) to column indexes per field.
func csvColumns(headers []string, rawMapping, preset *string) (api.CsvImportMapping, map[api.CsvImportField][]int, error) {
	invalid := func(detail string) error { return CSVFileError{"invalid_mapping", detail} }
	mapping := api.CsvImportMapping{}
	switch {
	case (rawMapping == nil) == (preset == nil):
		return nil, nil, invalid("Send either a mapping or a preset.")
	case preset != nil:
		fields, ok := csvPresets[*preset]
		if !ok {
			return nil, nil, invalid("Unknown preset.")
		}
		for _, h := range headers {
			if field, ok := fields[strings.ToLower(h)]; ok {
				mapping[h] = field
			}
		}
	default:
		present := make(map[string]bool, len(headers))
		for _, h := range headers {
			present[h] = true
		}
		if err := json.Unmarshal([]byte(*rawMapping), &mapping); err != nil {
			return nil, nil, invalid("The mapping is not a JSON object of header to field.")
		}
		var ok bool
		if mapping, ok = trimmedKeys(mapping); !ok {
			return nil, nil, invalid("Two mapped headers differ only in spaces.")
		}
		for h, field := range mapping {
			if !field.Valid() {
				return nil, nil, invalid("Unknown field " + strconv.Quote(string(field)) + ".")
			}
			if !present[h] {
				return nil, nil, invalid("No column is named " + strconv.Quote(h) + ".")
			}
		}
	}
	columns := map[api.CsvImportField][]int{}
	for i, h := range headers {
		if field, ok := mapping[h]; ok {
			columns[field] = append(columns[field], i)
		}
	}
	for field, idx := range columns {
		if len(idx) > 1 && field != api.CsvImportFieldLabels {
			names := make([]string, 0, len(idx))
			for _, i := range idx {
				if name := strconv.Quote(headers[i]); !slices.Contains(names, name) {
					names = append(names, name)
				}
			}
			if len(names) == 1 {
				return nil, nil, invalid("The file has " + strconv.Itoa(len(idx)) + " columns named " + names[0] + ". Only labels may come from several columns: rename all but one of them in the file.")
			}
			return nil, nil, invalid("The columns " + strings.Join(names, " and ") + " are all mapped to " + string(field) + ". Only labels may come from several columns.")
		}
	}
	if len(columns[api.CsvImportFieldTitle]) == 0 {
		return nil, nil, invalid("Map a column to title.")
	}
	return mapping, columns, nil
}

// trimmedKeys trims the headers a mapping names, as the file's headers are trimmed (QA A08-1); false
// when two of them are then the same.
func trimmedKeys[V any](m map[string]V) (map[string]V, bool) {
	out := make(map[string]V, len(m))
	for k, v := range m {
		k = strings.TrimSpace(k)
		if _, dup := out[k]; dup {
			return nil, false
		}
		out[k] = v
	}
	return out, true
}

func parseCSVDate(s string) (pgtype.Date, bool) {
	for _, layout := range csvDateLayouts {
		if t, err := time.Parse(layout, s); err == nil {
			return pgtype.Date{Time: time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), Valid: true}, true
		}
	}
	return pgtype.Date{}, false
}

// csvItem takes the first item off a comma-separated list. An item in double quotes, as csvListItem writes a name
// with a comma, may hold commas and doubled quotes (ADR 0181); a quote anywhere else is text.
func csvItem(list string) (item, rest string, more bool) {
	if quoted, ok := strings.CutPrefix(strings.TrimLeft(list, " \t"), `"`); ok {
		var b strings.Builder
		for {
			at := strings.IndexByte(quoted, '"')
			if at < 0 {
				break
			}
			b.WriteString(quoted[:at])
			quoted = quoted[at+1:]
			if strings.HasPrefix(quoted, `"`) {
				b.WriteByte('"')
				quoted = quoted[1:]
				continue
			}
			if after := strings.TrimSpace(quoted); after == "" {
				return b.String(), "", false
			}
			if rest, ok := strings.CutPrefix(strings.TrimLeft(quoted, " \t"), ","); ok {
				return b.String(), rest, true
			}
			break
		}
	}
	return strings.Cut(list, ",")
}

// csvListItem is an SQL expression for a name in a list column of the export: a name with a comma, or one that starts
// with a double quote, is quoted so that csvItem reads it back whole.
func csvListItem(name string) string {
	return `CASE WHEN ` + name + ` ~ '^\s*"|,' THEN '"' || replace(` + name + `, '"', '""') || '"' ELSE ` + name + ` END`
}

// csvList splits comma-separated cells (see csvItem), trims, and drops empties and case-insensitive
// repeats. It stops after one item more than an issue may have, so callers see too_many.
func csvList(cells []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, cell := range cells {
		for more := true; more; {
			var item string
			item, cell, more = csvItem(cell)
			item = strings.TrimSpace(item)
			if key := strings.ToLower(item); item != "" && !seen[key] {
				if len(out) > csvMaxListSize {
					return out
				}
				seen[key] = true
				out = append(out, item)
			}
		}
	}
	return out
}

func csvRowOf(record []string, columns map[api.CsvImportField][]int) csvRow {
	var row csvRow
	record = slices.Clone(record)
	for i := range record {
		record[i] = csvUncell(record[i])
	}
	fail := func(field api.CsvImportField, code string) {
		row.errors = append(row.errors, api.CsvRowError{Field: string(field), Code: code})
	}
	cell := func(field api.CsvImportField) string {
		if idx := columns[field]; len(idx) == 1 {
			return strings.TrimSpace(record[idx[0]])
		}
		return ""
	}
	// Titles and label names from a file follow the rule for typed ones, but are cleaned rather than
	// refused, so an export with text stored before the rule still imports (ADR 0172).
	raw := cell(api.CsvImportFieldTitle)
	row.title = plaintext.Clean(raw)
	switch {
	case row.title == "":
		fail(api.CsvImportFieldTitle, "required")
	case utf8.RuneCountInString(row.title) > maxTitle:
		fail(api.CsvImportFieldTitle, "too_long")
	case strings.ContainsRune(raw, 0) || !plaintext.Visible(row.title):
		fail(api.CsvImportFieldTitle, "invalid_title")
	}
	if idx := columns[api.CsvImportFieldDescription]; len(idx) == 1 {
		row.description = record[idx[0]]
	}
	row.typ, row.status, row.priority = cell(api.CsvImportFieldType), cell(api.CsvImportFieldStatus), cell(api.CsvImportFieldPriority)
	if row.priority != "" {
		if p, ok := csvPriorities[strings.ToLower(row.priority)]; ok {
			row.priority = p
		} else {
			value := row.priority
			row.errors = append(row.errors, api.CsvRowError{Field: string(api.CsvImportFieldPriority), Code: "unknown_priority", Value: &value})
		}
	}
	row.externalKey = cell(api.CsvImportFieldExternalKey)
	row.parent, row.milestone = cell(api.CsvImportFieldParent), cell(api.CsvImportFieldMilestone)
	switch {
	case utf8.RuneCountInString(row.externalKey) > csvMaxKeyRunes:
		fail(api.CsvImportFieldExternalKey, "too_long")
	case strings.ContainsRune(row.externalKey, 0):
		fail(api.CsvImportFieldExternalKey, "invalid_external_key")
	}
	for _, field := range []api.CsvImportField{api.CsvImportFieldStartDate, api.CsvImportFieldDueDate} {
		if s := cell(field); s != "" {
			date, ok := parseCSVDate(s)
			if !ok {
				value := s
				row.errors = append(row.errors, api.CsvRowError{Field: string(field), Code: "invalid_date", Value: &value})
				continue
			}
			if field == api.CsvImportFieldStartDate {
				row.start = &date
			} else {
				row.due = &date
			}
		}
	}
	if row.start != nil && row.due != nil && row.due.Time.Before(row.start.Time) {
		fail(api.CsvImportFieldDueDate, "before_start_date")
	}
	var labels []string
	nul := false
	for _, i := range columns[api.CsvImportFieldLabels] {
		nul = nul || strings.ContainsRune(record[i], 0)
		labels = append(labels, plaintext.Clean(record[i]))
	}
	row.labels = csvList(labels)
	row.labels = slices.DeleteFunc(row.labels, func(l string) bool { return !plaintext.Visible(l) })
	if len(row.labels) > csvMaxListSize {
		fail(api.CsvImportFieldLabels, "too_many")
	}
	if nul {
		fail(api.CsvImportFieldLabels, "invalid_label")
	}
	if slices.ContainsFunc(row.labels, func(l string) bool { return utf8.RuneCountInString(l) > 100 }) {
		fail(api.CsvImportFieldLabels, "too_long")
	}
	row.assignees = csvList([]string{cell(api.CsvImportFieldAssignees)})
	if len(row.assignees) > csvMaxListSize {
		fail(api.CsvImportFieldAssignees, "too_many")
	}
	return row
}

// planCSV parses the file and mapping and checks each row's values that need no lookups.
func planCSV(ctx context.Context, data []byte, rawMapping, preset *string) (csvPlan, error) {
	headers, records, err := parseCSV(ctx, data)
	if err != nil {
		return csvPlan{}, err
	}
	mapping, columns, err := csvColumns(headers, rawMapping, preset)
	if err != nil {
		return csvPlan{}, err
	}
	plan := csvPlan{headers: headers, mapping: mapping, records: records, rows: make([]csvRow, len(records))}
	emails := map[string]bool{}
	for i, record := range records {
		plan.rows[i] = csvRowOf(record, columns)
		for _, e := range plan.rows[i].assignees {
			emails[strings.ToLower(e)] = true
		}
		if len(emails) > csvMaxEmails {
			return csvPlan{}, CSVFileError{"too_many_assignees", "The file names more than 200 different assignee emails."}
		}
	}
	return plan, nil
}

// csvCell guards a spreadsheet cell against formula injection (docs/20): a leading
// formula character, full-width form or control character gets a "'" prefix, as does a cell
// whose leading "'"s stand before one, so that csvUncell gives back exactly the cell.
func csvCell(s string) string {
	if csvGuarded(s) {
		return "'" + s
	}
	return s
}

func csvGuarded(s string) bool {
	s = strings.TrimLeft(s, "'")
	r, _ := utf8.DecodeRuneInString(s)
	return s != "" && strings.ContainsRune("=+-@\t\r\n＝＋－＠", r)
}

// csvUncell undoes csvCell when a file is imported (ADR 0129): the "'" csvCell adds is
// dropped, so an exported file imports back unchanged. Any other leading "'" is text. Only
// the importer reads cells this way; the export keeps its guard.
func csvUncell(s string) string {
	if rest, ok := strings.CutPrefix(s, "'"); ok && csvGuarded(rest) {
		return rest
	}
	return s
}
