package agentrun

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func parse(t *testing.T, raw string) Definition {
	t.Helper()
	var d Definition
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		t.Fatal(err)
	}
	return d
}

const valid = `{"schemaVersion":1,"stages":[
 {"id":"plan","name":"Plan","capability":"planning","needs":[],"timeoutSeconds":600,"retries":0,
  "inputs":[{"name":"title","from":"issue.title"},{"name":"body","from":"issue.description"}],
  "outputs":[{"name":"plan","type":"string"}]},
 {"id":"code","name":"Code","capability":"coding","needs":["plan"],"timeoutSeconds":3600,"approval":true,"retries":3,
  "inputs":[{"name":"plan","from":"plan.plan"},{"name":"key","from":"issue.key"}],
  "outputs":[{"name":"pr","type":"pull_request"},{"name":"branch","type":"url"}]},
 {"id":"review","name":"Review","capability":"review","needs":["code"],"timeoutSeconds":60,
  "inputs":[{"name":"plan","from":"plan.plan"},{"name":"pr","from":"code.pr"}],"outputs":[]}]}`

func TestValidatePipeline(t *testing.T) {
	d := parse(t, valid)
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	if got := d.Capabilities(); strings.Join(got, ",") != "planning,coding,review" {
		t.Fatalf("capabilities: %v", got)
	}
	if a := Ancestors(d, "review"); !a["plan"] || !a["code"] || a["review"] {
		t.Fatalf("ancestors: %v", a)
	}
	if err := Validate(Definition{SchemaVersion: 2}); !errors.Is(err, ErrSchema) {
		t.Fatalf("schema: %v", err)
	}
	stage := func(id string, edit func(*Stage)) Stage {
		s := Stage{ID: id, Name: id, Capability: "coding", TimeoutSeconds: 60}
		if edit != nil {
			edit(&s)
		}
		return s
	}
	many := make([]Stage, MaxStages+1)
	for i := range many {
		many[i] = stage(fmt.Sprintf("s%d", i), nil)
	}
	cases := map[string][]Stage{
		"empty":           {},
		"too many":        many,
		"bad id":          {stage("Plan", nil)},
		"duplicate id":    {stage("a", nil), stage("a", nil)},
		"no name":         {stage("a", func(s *Stage) { s.Name = " " })},
		"bad capability":  {stage("a", func(s *Stage) { s.Capability = "Has Space" })},
		"short timeout":   {stage("a", func(s *Stage) { s.TimeoutSeconds = 59 })},
		"long timeout":    {stage("a", func(s *Stage) { s.TimeoutSeconds = 86401 })},
		"retries":         {stage("a", func(s *Stage) { s.Retries = 4 })},
		"negative retry":  {stage("a", func(s *Stage) { s.Retries = -1 })},
		"unknown need":    {stage("a", func(s *Stage) { s.Needs = []string{"zz"} })},
		"self need":       {stage("a", func(s *Stage) { s.Needs = []string{"a"} })},
		"duplicate need":  {stage("a", nil), stage("b", func(s *Stage) { s.Needs = []string{"a", "a"} })},
		"cycle":           {stage("a", func(s *Stage) { s.Needs = []string{"c"} }), stage("b", func(s *Stage) { s.Needs = []string{"a"} }), stage("c", func(s *Stage) { s.Needs = []string{"b"} })},
		"unknown ref":     {stage("a", func(s *Stage) { s.Inputs = []Input{{Name: "x", From: "nowhere.out"}} })},
		"bad ref":         {stage("a", func(s *Stage) { s.Inputs = []Input{{Name: "x", From: "issue.assignee"}} })},
		"unknown output":  {stage("a", nil), stage("b", func(s *Stage) { s.Needs = []string{"a"}; s.Inputs = []Input{{Name: "x", From: "a.missing"}} })},
		"non-ancestor":    {stage("a", func(s *Stage) { s.Outputs = []Output{{Name: "o", Type: "string"}} }), stage("b", func(s *Stage) { s.Inputs = []Input{{Name: "x", From: "a.o"}} })},
		"later stage ref": {stage("a", func(s *Stage) { s.Inputs = []Input{{Name: "x", From: "b.o"}} }), stage("b", func(s *Stage) { s.Needs = []string{"a"}; s.Outputs = []Output{{Name: "o", Type: "string"}} })},
		"output type":     {stage("a", func(s *Stage) { s.Outputs = []Output{{Name: "o", Type: "file"}} })},
		"duplicate input": {stage("a", func(s *Stage) { s.Inputs = []Input{{Name: "x", From: "issue.key"}, {Name: "x", From: "issue.title"}} })},
		"bad output name": {stage("a", func(s *Stage) { s.Outputs = []Output{{Name: "1o", Type: "url"}} })},
	}
	for name, stages := range cases {
		var p Problems
		if err := Validate(Definition{SchemaVersion: 1, Stages: stages}); !errors.As(err, &p) || len(p) == 0 {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestRunStateMachine(t *testing.T) {
	allowed := map[[2]string]bool{}
	for _, pair := range [][2]string{
		{Queued, Ready}, {Queued, Failed}, {Queued, Canceled},
		{Ready, Leased}, {Ready, Canceled},
		{Leased, Running}, {Leased, WaitingApproval}, {Leased, CancelRequested}, {Leased, Succeeded}, {Leased, Failed}, {Leased, Canceled}, {Leased, Unknown},
		{Running, WaitingApproval}, {Running, CancelRequested}, {Running, Succeeded}, {Running, Failed}, {Running, Canceled}, {Running, Unknown},
		{WaitingApproval, Running}, {WaitingApproval, CancelRequested}, {WaitingApproval, Failed}, {WaitingApproval, Canceled}, {WaitingApproval, Unknown},
		{CancelRequested, Succeeded}, {CancelRequested, Failed}, {CancelRequested, Canceled}, {CancelRequested, Unknown},
		{Unknown, Queued}, {Unknown, Ready}, {Unknown, Canceled},
		{Failed, Queued}, {Failed, Ready},
	} {
		allowed[pair] = true
	}
	for _, from := range States {
		for _, to := range States {
			if got := CanTransition(from, to); got != allowed[[2]string{from, to}] {
				t.Errorf("%s -> %s: %v", from, to, got)
			}
		}
	}
	// Nothing leaves a successful or canceled run, and only requeue leaves unknown.
	for _, to := range States {
		if CanTransition(Succeeded, to) || CanTransition(Canceled, to) || CanTransition(Unknown, Leased) {
			t.Fatalf("terminal state left for %s", to)
		}
	}
	for _, s := range States {
		lease := s == Leased || s == Running || s == WaitingApproval || s == CancelRequested
		if HoldsLease(s) != lease || Terminal(s) != (s == Succeeded || s == Failed || s == Canceled) {
			t.Errorf("classification of %s", s)
		}
	}
}

func TestStageTransitions(t *testing.T) {
	cases := []struct {
		from, to          string
		attempts, retries int
		want              bool
	}{
		{StagePending, StageRunning, 0, 0, true},
		{StageRunning, StageSucceeded, 1, 0, true},
		{StageRunning, StageFailed, 1, 0, true},
		{StageFailed, StageRunning, 1, 0, false},
		{StageFailed, StageRunning, 1, 1, true},
		{StageFailed, StageRunning, 4, 3, false},
		{StagePending, StageSucceeded, 0, 3, false},
		{StageSucceeded, StageRunning, 1, 3, false},
		{StageRunning, StageRunning, 1, 3, false},
		{StageRunning, StageCanceled, 1, 0, true},
		{StagePending, StageCanceled, 0, 0, false},
		{StageCanceled, StageRunning, 1, 3, false},
	}
	for _, c := range cases {
		if got := StageTransition(c.from, c.to, c.attempts, c.retries); got != c.want {
			t.Errorf("%s -> %s (%d/%d): %v", c.from, c.to, c.attempts, c.retries, got)
		}
	}
}

func TestRedact(t *testing.T) {
	secrets := []string{
		"schoty_pat_AbCdEf0123456789-_xyz",
		"schoty_whs_AbCdEf0123456789-_xyz",
		"schoty_pub_h8g02zTL2zSoqeddfid8e7orCyf1Cr7Aw_x7r0rVTLs",
		"ghp_" + strings.Repeat("a1", 18),
		"github_pat_" + strings.Repeat("B2", 15),
		"glpat-" + strings.Repeat("x", 20),
		"sk-" + strings.Repeat("k", 24),
		"xoxb-1234567890-abcdef",
		"AKIA" + strings.Repeat("Q", 16),
		"eyJ" + strings.Repeat("h", 12) + ".eyJ" + strings.Repeat("p", 16) + "." + strings.Repeat("s", 16),
		"Bearer " + strings.Repeat("w", 24),
		"https://user:hunter2hunter2@example.com/repo.git",
		"-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
	}
	for _, s := range secrets {
		out := Redact("pushed with " + s + " done")
		if !strings.Contains(out, Redacted) || strings.Contains(out, s) {
			t.Errorf("%q -> %q", s, out)
		}
	}
	if out := Redact(`api_key="abc def" password: hunter2`); strings.Contains(out, "hunter2") || strings.Contains(out, "abc def") ||
		!strings.Contains(out, "api_key=") || !strings.Contains(out, "password: ") {
		t.Errorf("assignments: %q", out)
	}
	plain := "Opened https://github.com/acme/app/pull/12 on branch eng-42-fix (tokens used: 1200)"
	if Redact(plain) != plain {
		t.Errorf("plain text changed: %q", Redact(plain))
	}
}

func TestPlanStagesAndWorkspaces(t *testing.T) {
	stage := func(id string, edit func(*Stage)) Stage {
		s := Stage{ID: id, Name: id, Capability: "ops", TimeoutSeconds: 60, Workspace: WorkspaceNone}
		if edit != nil {
			edit(&s)
		}
		return s
	}
	plan := stage("plan", func(s *Stage) { s.Plan = true })
	act := stage("act", func(s *Stage) { s.Needs, s.Approval = []string{"plan"}, true })
	d := Definition{SchemaVersion: 1, Stages: []Stage{plan, act, stage("after", func(s *Stage) { s.Needs = []string{"act"} })}}
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	if !d.NeedsPlan("act") || d.NeedsPlan("after") || d.NeedsPlan("plan") || !d.NoRepository() {
		t.Fatal("plan helpers")
	}
	for name, stages := range map[string][]Stage{
		"ungated after plan": {plan, stage("act", func(s *Stage) { s.Needs = []string{"plan"} })},
		"two plans":          {plan, stage("p2", func(s *Stage) { s.Plan = true })},
		"plan with needs":    {stage("a", nil), stage("plan", func(s *Stage) { s.Plan, s.Needs = true, []string{"a"} })},
		"gated plan":         {stage("plan", func(s *Stage) { s.Plan, s.Approval = true, true })},
		"bad workspace":      {stage("a", func(s *Stage) { s.Workspace = "cloud" })},
		"none with a PR":     {stage("a", func(s *Stage) { s.Outputs = []Output{{Name: "pr", Type: OutputPullRequest}} })},
	} {
		if err := Validate(Definition{SchemaVersion: 1, Stages: stages}); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestParsePlan(t *testing.T) {
	ok := map[string]any{"summary": "Triage", "steps": []any{"Label the issues"},
		"grants": []any{map[string]any{"tool": "mcp__schoty__update_issue", "why": "labels"}, map[string]any{"tool": "Bash", "pattern": "gh issue list:*", "why": "read"}}}
	p, err := ParsePlan(ok)
	if err != nil || len(p.Grants) != 2 || p.Grants[0].Broad() || p.Grants[1].Broad() {
		t.Fatalf("plan: %+v %v", p, err)
	}
	if !(Grant{Tool: "Bash"}).Broad() || !(Grant{Tool: "mcp__komodo__*"}).Broad() || (Grant{Tool: "Bash", Pattern: "go test:*"}).Broad() {
		t.Fatal("broad grants")
	}
	bad := []map[string]any{
		{"summary": "x", "steps": []any{}},
		{"summary": " ", "steps": []any{"a"}},
		{"summary": "x", "steps": []any{"a"}, "extra": true},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "rm -rf", "why": "no"}}},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Bash", "pattern": "ls) && (rm", "why": "no"}}},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Read"}}},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Bash", "pattern": "gh issue list; rm -rf /:*", "why": "no"}}},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Bash", "pattern": "gh,Bash", "why": "no"}}},
		{"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Bash", "pattern": "echo $(id):*", "why": "no"}}},
	}
	for i, b := range bad {
		if _, err := ParsePlan(b); err == nil {
			t.Errorf("bad plan %d accepted", i)
		}
	}
	// Names are exact at every level, so that whoever shows the stored payload reads the same plan.
	grant := map[string]any{"tool": "Bash", "why": "read"}
	for name, b := range map[string]map[string]any{
		"grants":  {"summary": "x", "steps": []any{"a"}, "Grants": []any{grant}},
		"both":    {"summary": "x", "steps": []any{"a"}, "grants": []any{}, "GRANTS": []any{grant}},
		"summary": {"Summary": "x", "steps": []any{"a"}},
		"tool":    {"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"Tool": "Bash", "why": "read"}}},
		"pattern": {"summary": "x", "steps": []any{"a"}, "grants": []any{map[string]any{"tool": "Bash", "Pattern": "ls:*", "why": "read"}}},
		"entry":   {"summary": "x", "steps": []any{"a"}, "grants": []any{nil}},
	} {
		if _, err := ParsePlan(b); err == nil {
			t.Errorf("plan with a misspelled name accepted: %s", name)
		}
	}
	if _, err := ParsePlan(map[string]any{"summary": "x", "steps": []any{"a"}, "grants": nil}); err != nil {
		t.Errorf("plan without grants: %v", err)
	}
}
