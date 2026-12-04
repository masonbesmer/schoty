package tenancy

import (
	"bytes"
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

	"github.com/jackc/pgx/v5/pgtype"
)

// CSV import limits (docs/20, ADR 0058).
const (
	CSVMaxBytes    = 5 << 20
	csvMaxRows     = 5000
	csvMaxListSize = 50  // labels and assignees per issue, as validReferenceIDs
	csvMaxKeyRunes = 255 // externalKey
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
	labels, assignees                                      []string
	start, due                                             *pgtype.Date
	errors                                                 []api.CsvRowError
}

type csvPlan struct {
	headers []string
	mapping api.CsvImportMapping
	rows    []csvRow
}

// parseCSV reads an RFC 4180 file (optional UTF-8 BOM, CRLF or LF) with a header row.
func parseCSV(data []byte) ([]string, [][]string, error) {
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
		return nil, nil, CSVFileError{"invalid_csv", err.Error()}
	}
	for i := range headers {
		headers[i] = strings.TrimSpace(headers[i])
	}
	var records [][]string
	for {
		record, err := r.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, nil, CSVFileError{"invalid_csv", err.Error()}
		}
		if len(records) == csvMaxRows {
			return nil, nil, CSVFileError{"too_many_rows", "The file has more than 5,000 rows."}
		}
		records = append(records, record)
	}
	if len(records) == 0 {
		return nil, nil, CSVFileError{"invalid_csv", "The file has no rows after the header."}
	}
	return headers, records, nil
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
		if err := json.Unmarshal([]byte(*rawMapping), &mapping); err != nil {
			return nil, nil, invalid("The mapping is not a JSON object of header to field.")
		}
		for h, field := range mapping {
			if !field.Valid() {
				return nil, nil, invalid("Unknown field " + strconv.Quote(string(field)) + ".")
			}
			if !slices.Contains(headers, h) {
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
			return nil, nil, invalid("Only labels may come from several columns; " + string(field) + " does not.")
		}
	}
	if len(columns[api.CsvImportFieldTitle]) == 0 {
		return nil, nil, invalid("Map a column to title.")
	}
	return mapping, columns, nil
}

func parseCSVDate(s string) (pgtype.Date, bool) {
	for _, layout := range csvDateLayouts {
		if t, err := time.Parse(layout, s); err == nil {
			return pgtype.Date{Time: time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), Valid: true}, true
		}
	}
	return pgtype.Date{}, false
}

// csvList splits comma-separated cells, trims, drops empties and case-insensitive repeats.
func csvList(cells []string) []string {
	var out []string
	for _, cell := range cells {
		for _, item := range strings.Split(cell, ",") {
			item = strings.TrimSpace(item)
			if item != "" && !slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, item) }) {
				out = append(out, item)
			}
		}
	}
	return out
}

func csvRowOf(record []string, columns map[api.CsvImportField][]int) csvRow {
	var row csvRow
	fail := func(field api.CsvImportField, code string) {
		row.errors = append(row.errors, api.CsvRowError{Field: string(field), Code: code})
	}
	cell := func(field api.CsvImportField) string {
		if idx := columns[field]; len(idx) == 1 {
			return strings.TrimSpace(record[idx[0]])
		}
		return ""
	}
	row.title = cell(api.CsvImportFieldTitle)
	switch {
	case row.title == "":
		fail(api.CsvImportFieldTitle, "required")
	case utf8.RuneCountInString(row.title) > 500:
		fail(api.CsvImportFieldTitle, "too_long")
	case strings.ContainsRune(row.title, 0):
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
			fail(api.CsvImportFieldPriority, "unknown_priority")
		}
	}
	row.externalKey = cell(api.CsvImportFieldExternalKey)
	if utf8.RuneCountInString(row.externalKey) > csvMaxKeyRunes {
		fail(api.CsvImportFieldExternalKey, "too_long")
	}
	for _, field := range []api.CsvImportField{api.CsvImportFieldStartDate, api.CsvImportFieldDueDate} {
		if s := cell(field); s != "" {
			date, ok := parseCSVDate(s)
			if !ok {
				fail(field, "invalid_date")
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
	for _, i := range columns[api.CsvImportFieldLabels] {
		labels = append(labels, record[i])
	}
	row.labels = csvList(labels)
	if len(row.labels) > csvMaxListSize {
		fail(api.CsvImportFieldLabels, "too_many")
	}
	if slices.ContainsFunc(row.labels, func(l string) bool { return utf8.RuneCountInString(l) > 100 || strings.ContainsRune(l, 0) }) {
		fail(api.CsvImportFieldLabels, "too_long")
	}
	row.assignees = csvList([]string{cell(api.CsvImportFieldAssignees)})
	if len(row.assignees) > csvMaxListSize {
		fail(api.CsvImportFieldAssignees, "too_many")
	}
	return row
}

// planCSV parses the file and mapping and checks each row's values that need no lookups.
func planCSV(data []byte, rawMapping, preset *string) (csvPlan, error) {
	headers, records, err := parseCSV(data)
	if err != nil {
		return csvPlan{}, err
	}
	mapping, columns, err := csvColumns(headers, rawMapping, preset)
	if err != nil {
		return csvPlan{}, err
	}
	plan := csvPlan{headers: headers, mapping: mapping, rows: make([]csvRow, len(records))}
	for i, record := range records {
		plan.rows[i] = csvRowOf(record, columns)
	}
	return plan, nil
}

// csvCell guards a spreadsheet cell against formula injection (docs/20).
func csvCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
