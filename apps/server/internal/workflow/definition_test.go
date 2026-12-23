package workflow

import (
	"slices"
	"testing"

	"schoty/internal/api"

	"github.com/google/uuid"
)

func TestWorkflowRuleShapeAndDepth(t *testing.T) {
	input := api.WorkflowInput{Name: "Default", Definition: Default()}
	if err := Validate(&input); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []api.WorkflowRule{
		{Kind: "approval"},
		{Kind: "not", Rules: &[]api.WorkflowRule{{Kind: "children-complete"}, {Kind: "no-open-blockers"}}},
		{Kind: "and", Rules: &[]api.WorkflowRule{}},
		{Kind: "field-required"},
	} {
		input.Definition.Transitions[0].Condition = &invalid
		if Validate(&input) == nil {
			t.Fatalf("accepted invalid rule %v", invalid.Kind)
		}
	}
	deep := api.WorkflowRule{Kind: "children-complete"}
	for range 10 {
		deep = api.WorkflowRule{Kind: "not", Rules: &[]api.WorkflowRule{deep}}
	}
	input.Definition.Transitions[0].Condition = &deep
	if Validate(&input) == nil {
		t.Fatal("accepted unbounded rule depth")
	}
}

func TestWorkflowLogicalRules(t *testing.T) {
	expression := &api.WorkflowRule{Kind: "and", Rules: &[]api.WorkflowRule{
		{Kind: "children-complete"},
		{Kind: "or", Rules: &[]api.WorkflowRule{
			{Kind: "field-required"},
			{Kind: "not", Rules: &[]api.WorkflowRule{{Kind: "no-open-blockers"}}},
		}},
	}}
	if !Evaluate(expression, func(r *api.WorkflowRule) bool { return r.Kind == "children-complete" }) {
		t.Fatal("unexpected false for complete children and negated blocker condition")
	}
	if Evaluate(expression, func(r *api.WorkflowRule) bool { return r.Kind == "children-complete" || r.Kind == "no-open-blockers" }) {
		t.Fatal("unexpected true when both disjuncts fail")
	}
}

func TestWorkflowIntegrationAndApprovalRules(t *testing.T) {
	input := api.WorkflowInput{Name: "Default", Definition: Default()}
	open, merged, bad := api.WorkflowRulePrState("open"), api.WorkflowRulePrState("merged"), api.WorkflowRulePrState("closed")
	manager, contributor, viewer := api.WorkflowRuleRole("manager"), api.WorkflowRuleRole("contributor"), api.WorkflowRuleRole("viewer")
	zero, one, ten, eleven := int32(0), int32(1), int32(10), int32(11)
	fieldID := uuid.New()
	for _, valid := range []api.WorkflowRule{
		{Kind: "git-pull-request", PrState: &open},
		{Kind: "git-pull-request", PrState: &merged},
		{Kind: "git-ci-passing"},
		{Kind: "approvals", Count: &one},
		{Kind: "approvals", Count: &ten, Role: &manager},
		{Kind: "approvals", Count: &one, Role: &contributor},
		{Kind: "not", Rules: &[]api.WorkflowRule{{Kind: "and", Rules: &[]api.WorkflowRule{{Kind: "git-ci-passing"}, {Kind: "approvals", Count: &one}}}}},
	} {
		input.Definition.Transitions[0].Condition = &valid
		input.Definition.Transitions[0].Validator = &valid
		if err := Validate(&input); err != nil {
			t.Fatalf("rejected valid rule %+v: %v", valid, err)
		}
	}
	input.Definition.Transitions[0].Validator = nil
	for name, invalid := range map[string]api.WorkflowRule{
		"bad prState":           {Kind: "git-pull-request", PrState: &bad},
		"missing prState":       {Kind: "git-pull-request"},
		"prState extra":         {Kind: "git-pull-request", PrState: &open, Count: &one},
		"ci with prState":       {Kind: "git-ci-passing", PrState: &merged},
		"ci with field":         {Kind: "git-ci-passing", FieldId: &fieldID},
		"count 0":               {Kind: "approvals", Count: &zero},
		"count 11":              {Kind: "approvals", Count: &eleven},
		"missing count":         {Kind: "approvals"},
		"unknown role":          {Kind: "approvals", Count: &one, Role: &viewer},
		"approvals with field":  {Kind: "approvals", Count: &one, FieldId: &fieldID},
		"approvals with rules":  {Kind: "approvals", Count: &one, Rules: &[]api.WorkflowRule{{Kind: "git-ci-passing"}}},
		"count on another kind": {Kind: "children-complete", Count: &one},
		"prState on role":       {Kind: "role", Role: &manager, PrState: &open},
	} {
		input.Definition.Transitions[0].Condition = &invalid
		if Validate(&input) == nil {
			t.Fatalf("accepted invalid rule: %s", name)
		}
	}
}

func TestWorkflowUnmet(t *testing.T) {
	one := int32(1)
	field := uuid.New()
	rule := &api.WorkflowRule{Kind: "and", Rules: &[]api.WorkflowRule{
		{Kind: "field-required", FieldId: &field},
		{Kind: "or", Rules: &[]api.WorkflowRule{{Kind: "approvals", Count: &one}, {Kind: "children-complete"}}},
		{Kind: "not", Rules: &[]api.WorkflowRule{{Kind: "field-equals", FieldId: &field}}},
	}}
	kinds := func(rules []api.WorkflowRule) (out []string) {
		for _, r := range rules {
			out = append(out, string(r.Kind))
		}
		return out
	}
	all := Unmet(rule, func(r *api.WorkflowRule) bool { return r.Kind == "field-equals" })
	if got := kinds(all); !slices.Equal(got, []string{"field-required", "approvals", "children-complete", "field-equals"}) {
		t.Fatalf("every unmet rule: %v", got)
	}
	if all[0].FieldId == nil || *all[0].FieldId != field || *all[1].Count != 1 || all[3].FieldId != nil {
		t.Fatalf("details: %+v", all)
	}
	if got := Unmet(rule, func(r *api.WorkflowRule) bool { return r.Kind != "field-equals" }); len(got) != 0 {
		t.Fatalf("met: %v", got)
	}
}

func TestWorkflowExplain(t *testing.T) {
	one := int32(1)
	rule := &api.WorkflowRule{Kind: "and", Rules: &[]api.WorkflowRule{
		{Kind: "git-ci-passing"},
		{Kind: "or", Rules: &[]api.WorkflowRule{{Kind: "approvals", Count: &one}, {Kind: "children-complete"}}},
		{Kind: "not", Rules: &[]api.WorkflowRule{{Kind: "no-open-blockers"}}},
	}}
	cases := []struct {
		pass []api.WorkflowRuleKind
		ok   bool
		want []api.WorkflowRuleKind
	}{
		{[]api.WorkflowRuleKind{"git-ci-passing", "approvals"}, true, nil},
		{[]api.WorkflowRuleKind{"approvals"}, false, []api.WorkflowRuleKind{"git-ci-passing"}},
		{[]api.WorkflowRuleKind{"git-ci-passing"}, false, []api.WorkflowRuleKind{"approvals", "children-complete"}},
		{[]api.WorkflowRuleKind{"git-ci-passing", "children-complete", "no-open-blockers"}, false, []api.WorkflowRuleKind{"no-open-blockers"}},
	}
	for _, c := range cases {
		leaf := func(r *api.WorkflowRule) bool { return slices.Contains(c.pass, r.Kind) }
		ok, kinds := Explain(rule, leaf)
		if ok != c.ok || !slices.Equal(kinds, c.want) || ok != Evaluate(rule, leaf) {
			t.Fatalf("passing %v: got %v %v, want %v %v", c.pass, ok, kinds, c.ok, c.want)
		}
	}
}
