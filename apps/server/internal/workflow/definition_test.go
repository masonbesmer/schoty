package workflow

import (
	"testing"

	"schoty/internal/api"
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
