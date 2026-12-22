package tenancy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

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
	headers, records, err := parseCSV(context.Background(), []byte("\xef\xbb\xbfTitle,Body\r\n\"a, \"\"quoted\"\" title\",\"two\r\nlines\"\r\nplain,\r\n"))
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
		"long cell":      {"Title\n" + strings.Repeat("x", csvMaxCellBytes+1) + "\n", "invalid_csv"},
		"many columns":   {strings.Repeat("c,", csvMaxColumns) + "c\n" + strings.Repeat("x,", csvMaxColumns) + "x\n", "invalid_csv"},
		"too large":      {"Title\n" + strings.Repeat("x", CSVMaxBytes), "csv_too_large"},
		"nul in header":  {"Ti\x00tle\nx\n", "invalid_csv"},
		"semicolons":     {"Title;Priority\nFix it;high\n", "invalid_csv"},
		"tabs":           {"Title\tPriority\nFix it\thigh\n", "invalid_csv"},
	} {
		if _, _, err := parseCSV(context.Background(), []byte(tc.data)); csvCode(err) != tc.code {
			t.Errorf("%s: got %v, want %s", name, err, tc.code)
		}
	}
	if _, records, err := parseCSV(context.Background(), []byte("Title\n"+strings.Repeat("x\n", csvMaxRows))); err != nil || len(records) != csvMaxRows {
		t.Fatalf("1,000 rows: %d %v", len(records), err)
	}
}

// QA P08-007: what the CSV reader refuses is said in words, with the row as the result numbers it and the file's line.
func TestCSVSyntaxErrors(t *testing.T) {
	for data, want := range map[string]string{
		"Title,Body\nfine,x\n\"two\nlines\",x\na,b,c\n": "Row 3 (line 5 of the file) has 3 columns, but the header row has 2.",
		"Title,Body\nonly\n":                            "Row 1 (line 2 of the file) has 1 column, but the header row has 2.",
		"Title\nab\"c\n":                                "Row 1 (line 2 of the file) has a double quote inside a value that is not quoted.",
		"Title\n\"abc\n":                                "Row 1 (line 2 of the file) has a quoted value that does not end properly.",
		"Ti\"tle\nx\n":                                  "The header row has a double quote inside a value that is not quoted.",
	} {
		var file CSVFileError
		if _, _, err := parseCSV(t.Context(), []byte(data)); !errors.As(err, &file) || !strings.HasPrefix(file.Detail, want) {
			t.Errorf("%q: %v, want %q", data, err, want)
		}
	}
}

// ADR 0181: a list item in double quotes may hold commas; a quote anywhere else is text.
func TestCSVList(t *testing.T) {
	for cell, want := range map[string][]string{
		`a, b,,A`:                      {"a", "b"},
		`"a, b", c`:                    {"a, b", "c"},
		`c , "a, b" `:                  {"c", "a, b"},
		`"say ""hi"", you",x`:          {`say "hi", you`, "x"},
		`"unfinished, b`:               {`"unfinished`, "b"},
		`"a" b, c`:                     {`"a" b`, "c"},
		`5" pipe, 6" pipe`:             {`5" pipe`, `6" pipe`},
		`""`:                           nil,
		strings.Repeat("x,", 3) + "\"": {"x", `"`},
	} {
		if got := csvList([]string{cell}); !slices.Equal(got, want) {
			t.Errorf("%s: %q, want %q", cell, got, want)
		}
	}
}

func TestCSVMapping(t *testing.T) {
	headers := []string{"Summary", "Labels", "Labels", "Owner"}
	mapping := func(s string) *string { return &s }
	if _, cols, err := csvColumns(headers, mapping(`{"Summary":"title","Labels":"labels"}`), nil); err != nil || !slices.Equal(cols["labels"], []int{1, 2}) {
		t.Fatalf("repeated label columns: %v %v", cols, err)
	}
	// A mapping names headers as the file has them, padded or not (QA A08-1): headers are trimmed on both sides.
	if m, cols, err := csvColumns(headers, mapping(`{" Summary ":"title"}`), nil); err != nil || !slices.Equal(cols["title"], []int{0}) || m["Summary"] != "title" {
		t.Fatalf("padded header: %v %v %v", m, cols, err)
	}
	if _, _, err := csvColumns(headers, mapping(`{"Summary":"title"," Summary":"labels"}`), nil); csvCode(err) != "invalid_mapping" {
		t.Errorf("two headers that trim alike: %v", err)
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
		plan, err := planCSV(context.Background(), data, nil, &preset)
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
	row = csvRowOf([]string{"Title", "", "", "", "", "", "K\x00-1"}, cols)
	if len(row.errors) != 1 || row.errors[0].Field != "externalKey" || row.errors[0].Code != "invalid_external_key" {
		t.Fatalf("NUL in the external key: %v", row.errors)
	}
	row = csvRowOf([]string{strings.Repeat("t", 501), "", "soon", "", "", "", ""}, cols)
	if len(row.errors) != 2 || row.errors[0].Code != "too_long" || row.errors[1].Code != "invalid_date" {
		t.Fatalf("errors %v", row.errors)
	}
}

func TestCSVFormulaGuard(t *testing.T) {
	for in, want := range map[string]string{
		"=SUM(A1)": "'=SUM(A1)", "+1": "'+1", "-2": "'-2", "@cmd": "'@cmd", "\tx": "'\tx", "\rx": "'\rx",
		"\nx": "'\nx", "＝1": "'＝1", "＋1": "'＋1", "－1": "'－1", "＠x": "'＠x",
		"plain": "plain", "": "", "a=b": "a=b", " =x": " =x", "éa": "éa",
		"'=x": "''=x", "''-1": "'''-1", "'quoted'": "'quoted'", "- one\r\n- two": "'- one\r\n- two",
	} {
		if got := csvCell(in); got != want {
			t.Errorf("csvCell(%q) = %q, want %q", in, got, want)
		}
		if got := csvUncell(csvCell(in)); got != in {
			t.Errorf("csvUncell(csvCell(%q)) = %q, want the cell back", in, got)
		}
	}
	// A "'" the guard did not add stays.
	for _, in := range []string{"'quoted'", "'", "''", "' =x", "it's"} {
		if got := csvUncell(in); got != in {
			t.Errorf("csvUncell(%q) = %q, want it unchanged", in, got)
		}
	}
	// The importer reads every mapped cell without the guard (A08-1).
	file := "Title,Description,Labels,Milestone\n'=title,\"'- one\r\n- two\",\"'-x,y\",'@m\n'quoted',it's,a,\n"
	mapping := `{"Title":"title","Description":"description","Labels":"labels","Milestone":"milestone"}`
	plan, err := planCSV(context.Background(), []byte(file), &mapping, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := plan.rows[0]
	if r.title != "=title" || r.description != "- one\n- two" || !slices.Equal(r.labels, []string{"-x", "y"}) || r.milestone != "@m" {
		t.Fatalf("row 1 %q %q %q %q", r.title, r.description, r.labels, r.milestone)
	}
	if r = plan.rows[1]; r.title != "'quoted'" || r.description != "it's" {
		t.Fatalf("row 2 %q %q", r.title, r.description)
	}
}

// Lists stop after 51 items and each cell is at most 64 KiB, so even a file full of
// maximal label cells plans quickly (review F1: the list dedupe was quadratic).
func TestCSVPlanLargeCells(t *testing.T) {
	var cell strings.Builder
	for i := 0; cell.Len() < csvMaxCellBytes-16; i++ {
		fmt.Fprintf(&cell, "l%d,", i)
	}
	file := "Title,Labels\n" + strings.Repeat("x,\""+cell.String()+"\"\n", 75)
	mapping := `{"Title":"title","Labels":"labels"}`
	start := time.Now()
	plan, err := planCSV(context.Background(), []byte(file), &mapping, nil)
	if err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("planning took %s", elapsed)
	}
	if len(plan.rows[0].labels) != csvMaxListSize+1 || plan.rows[0].errors[0].Code != "too_many" {
		t.Fatalf("row %d labels, errors %v", len(plan.rows[0].labels), plan.rows[0].errors)
	}
	emails := "Title,Owner\n"
	for i := range csvMaxEmails + 1 {
		emails += fmt.Sprintf("t,p%d@example.test\n", i)
	}
	owner := `{"Title":"title","Owner":"assignees"}`
	if _, err := planCSV(context.Background(), []byte(emails), &owner, nil); csvCode(err) != "too_many_assignees" {
		t.Fatalf("201 emails: %v", err)
	}
}
