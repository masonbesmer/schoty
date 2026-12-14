package httpserver

import (
	"mime"
	"strings"
	"testing"
)

// A08-8: the CSV export is named after its view, as a safe file name.
func TestCSVFileName(t *testing.T) {
	for in, want := range map[string]string{
		"Sprint board":           "Sprint board.csv",
		"a/b\\c:d*e?f\"g<h>i|j":  "a-b-c-d-e-f-g-h-i-j.csv",
		"tab\there\nnewline":     "tab-here-newline.csv",
		"  ..Trimmed..  ":        "Trimmed.csv",
		"///":                    "view.csv",
		"":                       "view.csv",
		"Überblick 日本":           "Überblick 日本.csv",
		strings.Repeat("x", 150): strings.Repeat("x", 100) + ".csv",
	} {
		if got := csvFileName(in); got != want {
			t.Errorf("csvFileName(%q) = %q, want %q", in, got, want)
		}
	}
	// The header value parses back to the same name, also for non-ASCII names (RFC 2231).
	for _, name := range []string{"Sprint board", "Überblick 日本", `say "hi"; x=1`} {
		header := mime.FormatMediaType("attachment", map[string]string{"filename": csvFileName(name)})
		_, params, err := mime.ParseMediaType(header)
		if err != nil || params["filename"] != csvFileName(name) {
			t.Errorf("%q: header %q parsed to %v, %v", name, header, params, err)
		}
	}
}
