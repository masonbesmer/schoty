package main

import (
	"strings"
	"testing"
)

func TestParseResultText(t *testing.T) {
	for in, want := range map[string]string{
		`{"type":"result","result":"## Summary\nChanged the README.","session_id":"abc"}`: "## Summary\nChanged the README.",
		`  {"result":""}  `:    "",
		"plain text, not JSON": "",
		"":                     "",
	} {
		if got := parseResultText(in); got != want {
			t.Errorf("parseResultText(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPRBody(t *testing.T) {
	red := &redactor{}
	red.add("schoty_pat_SECRETSECRETSECRET")
	body := prBody("## What changed\nRewrote the README. Token schoty_pat_SECRETSECRETSECRET leaked here.\n", red,
		"Claude", "LYRA-1", "https://kanban.example/?workspace=w&issue=LYRA-1", "run-1", false)
	if !strings.HasPrefix(body, "## What changed\nRewrote the README.") {
		t.Errorf("summary is not first: %q", body)
	}
	if strings.Contains(body, "SECRETSECRET") {
		t.Errorf("secret not redacted: %q", body)
	}
	for _, want := range []string{"[LYRA-1](https://kanban.example/?workspace=w&issue=LYRA-1)", "run run-1", `"Claude"`, "never merges", "review the diff"} {
		if !strings.Contains(body, want) {
			t.Errorf("body lacks %q: %q", want, body)
		}
	}
	if auto := prBody("x", red, "Claude", "K-1", "u", "r", true); !strings.Contains(auto, "merge automatically") {
		t.Errorf("auto-merge gate missing: %q", auto)
	}
	if empty := prBody("  \n", red, "Claude", "K-1", "u", "r", false); !strings.Contains(empty, "gave no summary") {
		t.Errorf("empty summary not noted: %q", empty)
	}
	long := prBody(strings.Repeat("a", prSummaryLimit+500), red, "Claude", "K-1", "u", "r", false)
	if n := strings.Count(long, "a"); n > prSummaryLimit+20 {
		t.Errorf("summary not bounded: %d", n)
	}
}
