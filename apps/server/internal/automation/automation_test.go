package automation

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func parse(t *testing.T, raw string) Definition {
	t.Helper()
	var d Definition
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		t.Fatal(err)
	}
	return d
}

const valid = `{"schemaVersion":1,"trigger":{"type":"issue.created"},
 "nodes":[
  {"id":"urgent","type":"condition","condition":{"all":[{"field":"priority","op":"in","values":["urgent","high"]},{"not":{"field":"assignees","op":"isNotEmpty"}}]}},
  {"id":"label","type":"action","action":{"type":"issue.update","addLabelIds":["01a20000-0000-7000-8000-000000000001"]}},
  {"id":"wait","type":"delay","delaySeconds":3600},
  {"id":"ping","type":"action","action":{"type":"notify","recipients":["creator"],"text":"Still unassigned"}},
  {"id":"comment","type":"action","action":{"type":"issue.comment","text":"Not urgent"}}],
 "edges":[{"from":"trigger","to":"urgent"},{"from":"urgent","to":"label","when":"true"},{"from":"label","to":"wait"},
  {"from":"wait","to":"ping"},{"from":"urgent","to":"comment","when":"false"}],
 "layout":{"urgent":{"x":10,"y":20}}}`

func TestValidate(t *testing.T) {
	if err := Validate(parse(t, valid)); err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		"cycle":       `"edges":[{"from":"trigger","to":"a"},{"from":"a","to":"b"},{"from":"b","to":"a"}]`,
		"unreachable": `"edges":[{"from":"trigger","to":"a"}]`,
		"unlabeled":   `"edges":[{"from":"trigger","to":"c"},{"from":"c","to":"a"},{"from":"c","to":"b","when":"false"}]`,
		"labeled":     `"edges":[{"from":"trigger","to":"a","when":"true"},{"from":"a","to":"b"}]`,
		"missing":     `"edges":[{"from":"trigger","to":"a"},{"from":"a","to":"zz"}]`,
		"duplicate":   `"edges":[{"from":"trigger","to":"a"},{"from":"trigger","to":"a"},{"from":"a","to":"b"}]`,
	}
	nodes := `"nodes":[{"id":"a","type":"delay","delaySeconds":5},{"id":"b","type":"delay","delaySeconds":5},
		{"id":"c","type":"condition","condition":{"field":"title","op":"contains","values":["x"]}}]`
	for name, edges := range cases {
		d := parse(t, `{"schemaVersion":1,"trigger":{"type":"issue.updated"},`+nodes+`,`+edges+`}`)
		if name == "unlabeled" {
			d.Nodes = d.Nodes[:3]
		}
		var p Problems
		if err := Validate(d); !errors.As(err, &p) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	bad := []string{
		`{"type":"condition","condition":{"field":"priority","op":"in","values":["huge"]}}`,
		`{"type":"condition","condition":{"field":"labels","op":"hasAny","values":["nope"]}}`,
		`{"type":"condition","condition":{"all":[]}}`,
		`{"type":"condition","condition":{"field":"title","op":"contains","values":["a"],"all":[{"field":"title","op":"contains","values":["b"]}]}}`,
		`{"type":"delay","delaySeconds":2592001}`,
		`{"type":"action","action":{"type":"issue.update"}}`,
		`{"type":"action","action":{"type":"issue.update","priority":"high","toStatus":"done"}}`,
		`{"type":"action","action":{"type":"issue.transition","toStatus":"Done!"}}`,
		`{"type":"action","action":{"type":"webhook","url":"http://example.com/hook"}}`,
		`{"type":"action","action":{"type":"webhook","url":"https://user:pw@example.com/"}}`,
		`{"type":"action","action":{"type":"webhook","url":"https://192.168.1.1/hook"}}`,
		`{"type":"action","action":{"type":"webhook","url":"https://[::1]:8443/hook"}}`,
		`{"type":"action","action":{"type":"webhook","url":"https://localhost:18210/api/v4/x"}}`,
		`{"type":"action","action":{"type":"webhook","url":"https://app.localhost./x"}}`,
		`{"type":"action","action":{"type":"notify","text":"x"}}`,
		`{"type":"action","action":{"type":"issue.comment","text":""}}`,
		`{"type":"action","action":{"type":"shell","text":"rm -rf /"}}`,
	}
	for _, node := range bad {
		raw := `{"schemaVersion":1,"trigger":{"type":"issue.created"},"nodes":[` + strings.Replace(node, "{", `{"id":"n",`, 1) +
			`],"edges":[{"from":"trigger","to":"n"}]}`
		if Validate(parse(t, raw)) == nil {
			t.Fatalf("accepted %s", node)
		}
	}
	// A schedule has no issue: issue actions and conditions are refused, creating issues is fine.
	schedule := `{"schemaVersion":1,"trigger":{"type":"schedule","schedule":{"frequency":"weekly","byDay":["MO"],"startDate":"2027-01-04","time":"09:00","timeZone":"Europe/Berlin"}},`
	if err := Validate(parse(t, schedule+`"nodes":[{"id":"n","type":"action","action":{"type":"issue.create","text":"Weekly check"}}],"edges":[{"from":"trigger","to":"n"}]}`)); err != nil {
		t.Fatal(err)
	}
	if Validate(parse(t, schedule+`"nodes":[{"id":"n","type":"action","action":{"type":"issue.comment","text":"x"}}],"edges":[{"from":"trigger","to":"n"}]}`)) == nil {
		t.Fatal("schedule rule commented on an issue")
	}
	if Validate(parse(t, `{"schemaVersion":1,"trigger":{"type":"schedule","schedule":{"frequency":"weekly","startDate":"2027-01-04","time":"25:00","timeZone":"UTC"}},`+
		`"nodes":[{"id":"n","type":"action","action":{"type":"issue.create","text":"x"}}],"edges":[{"from":"trigger","to":"n"}]}`)) == nil {
		t.Fatal("bad schedule accepted")
	}
	if Validate(parse(t, `{"schemaVersion":1,"trigger":{"type":"git.ci","statuses":["failure","failure"]},"nodes":[{"id":"n","type":"delay","delaySeconds":1}],"edges":[{"from":"trigger","to":"n"}]}`)) == nil {
		t.Fatal("duplicate CI status accepted")
	}
	if !errors.Is(Validate(parse(t, `{"schemaVersion":2}`)), ErrSchema) {
		t.Fatal("schema version")
	}
	big := Definition{SchemaVersion: 1, Trigger: Trigger{Type: IssueCreated}}
	for i := range MaxNodes + 1 {
		big.Nodes = append(big.Nodes, Node{ID: "n" + strings.Repeat("x", i%3) + string(rune('a'+i%26)), Type: "delay", DelaySeconds: 1})
	}
	if Validate(big) == nil {
		t.Fatal("too many nodes")
	}
}

func TestEvaluateAndWalk(t *testing.T) {
	d := parse(t, valid)
	label := uuid.MustParse("01a20000-0000-7000-8000-000000000001")
	cond, _ := d.Node("urgent")
	if !Evaluate(*cond.Condition, Issue{Priority: "urgent"}) || Evaluate(*cond.Condition, Issue{Priority: "low"}) ||
		Evaluate(*cond.Condition, Issue{Priority: "high", AssigneeIDs: []uuid.UUID{label}}) {
		t.Fatal("condition evaluation")
	}
	tests := []struct {
		c    Condition
		i    Issue
		want bool
	}{
		{Condition{Field: "title", Op: "contains", Values: []string{"LOGIN"}}, Issue{Title: "Fix login"}, true},
		{Condition{Field: "labels", Op: "hasNone", Values: []string{label.String()}}, Issue{LabelIDs: []uuid.UUID{label}}, false},
		{Condition{Field: "milestone", Op: "isEmpty"}, Issue{}, true},
		{Condition{Field: "milestone", Op: "in", Values: []string{label.String()}}, Issue{MilestoneID: &label}, true},
		{Condition{Any: []Condition{{Field: "statusCategory", Op: "in", Values: []string{"done"}}, {Field: "type", Op: "in", Values: []string{"bug"}}}}, Issue{Type: "bug"}, true},
	}
	for i, tc := range tests {
		if Evaluate(tc.c, tc.i) != tc.want {
			t.Fatalf("case %d", i)
		}
	}
	if got := Ready(d, map[string]string{}, map[string]bool{}); len(got) != 1 || got[0] != "urgent" {
		t.Fatalf("first: %v", got)
	}
	if got := Ready(d, map[string]string{"urgent": "false"}, map[string]bool{"urgent": true}); len(got) != 1 || got[0] != "comment" {
		t.Fatalf("false branch: %v", got)
	}
	if got := Ready(d, map[string]string{"urgent": "true", "label": "done"}, map[string]bool{"urgent": true, "label": true}); len(got) != 1 || got[0] != "wait" {
		t.Fatalf("after label: %v", got)
	}
	refs := d.Refs()
	if len(refs.Labels) != 1 || refs.Labels[0] != label {
		t.Fatalf("refs: %+v", refs)
	}
}

func TestAgentQueueAction(t *testing.T) {
	profile, pipeline := uuid.New(), uuid.New()
	ok := Action{Type: ActionAgentQueue, AgentProfileID: &profile, PipelineID: &pipeline}
	if err := validateAction(ok); err != nil {
		t.Fatal(err)
	}
	if !ok.needsIssue() {
		t.Fatal("agent.queue runs on the triggering issue")
	}
	for _, bad := range []Action{
		{Type: ActionAgentQueue, AgentProfileID: &profile},
		{Type: ActionAgentQueue, PipelineID: &pipeline},
		{Type: ActionAgentQueue, AgentProfileID: &profile, PipelineID: &pipeline, Text: "extra"},
		{Type: ActionComment, Text: "hi", AgentProfileID: &profile},
	} {
		if validateAction(bad) == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}
