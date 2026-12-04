package tenancy

import (
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"schoty/internal/api"
)

func csvCode(err error) string {
	var file CSVFileError
	if errors.As(err, &file) {
		return file.Code
	}
	return ""
}

func TestParseCSV(t *testing.T) {
	headers, records, err := parseCSV([]byte("\xef\xbb\xbfTitle,Body\r\n\"a, \"\"quoted\"\" title\",\"two\r\nlines\"\r\nplain,\r\n"))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(headers, []string{"Title", "Body"}) {
		t.Fatalf("headers %q (BOM must be stripped)", headers)
	}
	if len(records) != 2 || records[0][0] != `a, "quoted" title` || records[0][1] != "two\nlines" || records[1][0] != "plain" {
		t.Fatalf("records %q", records)
	}
	for name, tc := range map[string]struct {
		data string
		code string
	}{
		"empty":          {"", "invalid_csv"},
		"header only":    {"Title\r\n", "invalid_csv"},
		"not utf-8":      {"Title\n\xff\n", "invalid_csv"},
		"bare quote":     {"Title\nab\"c\n", "invalid_csv"},
		"ragged row":     {"Title,Body\nonly\n", "invalid_csv"},
		"unclosed quote": {"Title\n\"abc\n", "invalid_csv"},
		"too many rows":  {"Title\n" + strings.Repeat("x\n", csvMaxRows+1), "too_many_rows"},
		"too large":      {"Title\n" + strings.Repeat("x", CSVMaxBytes), "csv_too_large"},
	} {
		if _, _, err := parseCSV([]byte(tc.data)); csvCode(err) != tc.code {
			t.Errorf("%s: got %v, want %s", name, err, tc.code)
		}
	}
	if _, records, err := parseCSV([]byte("Title\n" + strings.Repeat("x\n", csvMaxRows))); err != nil || len(records) != csvMaxRows {
		t.Fatalf("5,000 rows: %d %v", len(records), err)
	}
}

func TestCSVMapping(t *testing.T) {
	headers := []string{"Summary", "Labels", "Labels", "Owner"}
	mapping := func(s string) *string { return &s }
	if _, cols, err := csvColumns(headers, mapping(`{"Summary":"title","Labels":"labels"}`), nil); err != nil || !slices.Equal(cols["labels"], []int{1, 2}) {
		t.Fatalf("repeated label columns: %v %v", cols, err)
	}
	for name, raw := range map[string]string{
		"no title":          `{"Labels":"labels"}`,
		"unknown header":    `{"Summary":"title","Missing":"labels"}`,
		"unknown field":     `{"Summary":"owner"}`,
		"not an object":     `["Summary"]`,
		"repeated non-list": `{"Summary":"title","Labels":"type"}`,
	} {
		if _, _, err := csvColumns(headers, mapping(raw), nil); csvCode(err) != "invalid_mapping" {
			t.Errorf("%s: %v", name, err)
		}
	}
	jira := "jira"
	if _, _, err := csvColumns(headers, mapping(`{"Summary":"title"}`), &jira); csvCode(err) != "invalid_mapping" {
		t.Errorf("mapping and preset together: %v", err)
	}
	if _, _, err := csvColumns(headers, nil, nil); csvCode(err) != "invalid_mapping" {
		t.Errorf("neither mapping nor preset: %v", err)
	}
	other := "asana"
	if _, _, err := csvColumns(headers, nil, &other); csvCode(err) != "invalid_mapping" {
		t.Errorf("unknown preset: %v", err)
	}
}

// The presets read the sample exports (synthetic data with the tools' header names).
func TestCSVPresets(t *testing.T) {
	for preset, want := range map[string]api.CsvImportMapping{
		"jira": {"Summary": "title", "Description": "description", "Issue Type": "type", "Status": "status", "Priority": "priority",
			"Labels": "labels", "Due Date": "dueDate", "Custom field (Start date)": "startDate", "Issue key": "externalKey"},
		"linear": {"Title": "title", "Description": "description", "Status": "status", "Priority": "priority", "Labels": "labels",
			"Due Date": "dueDate", "ID": "externalKey"},
	} {
		data, err := os.ReadFile("testdata/csv/" + preset + ".csv")
		if err != nil {
			t.Fatal(err)
		}
		plan, err := planCSV(data, nil, &preset)
		if err != nil {
			t.Fatalf("%s: %v", preset, err)
		}
		if len(plan.mapping) != len(want) {
			t.Errorf("%s mapping %v", preset, plan.mapping)
		}
		for h, f := range want {
			if plan.mapping[h] != f {
				t.Errorf("%s: %q maps to %q, want %q", preset, h, plan.mapping[h], f)
			}
		}
		if len(plan.rows) != 3 {
			t.Fatalf("%s rows %d", preset, len(plan.rows))
		}
		for i, row := range plan.rows {
			if len(row.errors) != 0 {
				t.Errorf("%s row %d: %v", preset, i+1, row.errors)
			}
		}
		first := plan.rows[0]
		switch preset {
		case "jira":
			if first.externalKey != "SAMPLE-1" || !slices.Equal(first.labels, []string{"billing", "reports"}) || first.status != "To Do" ||
				first.priority != "medium" || first.due.Time.Format("2006-01-02") != "2027-01-15" || first.start.Time.Format("2006-01-02") != "2027-01-04" ||
				first.description != "Export the ledger nightly.\n\nInclude a \"totals\" row, then email it." {
				t.Errorf("jira row 1: %+v", first)
			}
			if plan.rows[1].priority != "urgent" || plan.rows[1].typ != "Bug" {
				t.Errorf("jira row 2: %+v", plan.rows[1])
			}
		case "linear":
			if first.externalKey != "ENG-41" || !slices.Equal(first.labels, []string{"Performance", "Backend"}) || first.priority != "high" ||
				first.due.Time.Format("2006-01-02") != "2027-02-01" || first.title != "Cache search results" {
				t.Errorf("linear row 1: %+v", first)
			}
			if plan.rows[1].priority != "none" {
				t.Errorf("linear row 2: %+v", plan.rows[1])
			}
		}
	}
}

func TestCSVRowChecks(t *testing.T) {
	cols := map[api.CsvImportField][]int{"title": {0}, "priority": {1}, "startDate": {2}, "dueDate": {3}, "labels": {4, 5}, "externalKey": {6}}
	row := csvRowOf([]string{" ", "critical", "2027-02-01", "2027-01-01", strings.Repeat("l", 101), "a, A ,b", strings.Repeat("k", 256)}, cols)
	var got []string
	for _, e := range row.errors {
		got = append(got, e.Field+":"+e.Code)
	}
	want := []string{"title:required", "priority:unknown_priority", "externalKey:too_long", "dueDate:before_start_date", "labels:too_long"}
	if !slices.Equal(got, want) {
		t.Fatalf("errors %v, want %v", got, want)
	}
	if !slices.Equal(row.labels, []string{strings.Repeat("l", 101), "a", "b"}) {
		t.Fatalf("labels %q (comma-separated, case-insensitive repeats dropped)", row.labels)
	}
	row = csvRowOf([]string{strings.Repeat("t", 501), "", "soon", "", "", "", ""}, cols)
	if len(row.errors) != 2 || row.errors[0].Code != "too_long" || row.errors[1].Code != "invalid_date" {
		t.Fatalf("errors %v", row.errors)
	}
}

func TestCSVFormulaGuard(t *testing.T) {
	for in, want := range map[string]string{
		"=SUM(A1)": "'=SUM(A1)", "+1": "'+1", "-2": "'-2", "@cmd": "'@cmd", "\tx": "'\tx", "\rx": "'\rx",
		"plain": "plain", "": "", "a=b": "a=b", " =x": " =x",
	} {
		if got := csvCell(in); got != want {
			t.Errorf("csvCell(%q) = %q, want %q", in, got, want)
		}
	}
}
