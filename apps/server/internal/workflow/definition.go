// Package workflow defines the bounded, typed workflow graph.
package workflow

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"

	"schoty/internal/api"
	"schoty/internal/customfield"

	"github.com/google/uuid"
)

var (
	ErrDefinition = errors.New("invalid workflow definition")
	statusKey     = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	color         = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
)

func Status(def api.WorkflowDefinition, id string) (api.WorkflowStatus, bool) {
	for _, status := range def.Statuses {
		if status.Id == id {
			return status, true
		}
	}
	return api.WorkflowStatus{}, false
}

func CategoryValid(category api.StatusCategory) bool {
	switch category {
	case "backlog", "todo", "active", "done", "canceled":
		return true
	default:
		return false
	}
}

func Validate(input *api.WorkflowInput) error {
	name, ok := customfield.Name(input.Name, 100)
	def := &input.Definition
	if !ok || len(def.Statuses) < 1 || len(def.Statuses) > 50 || def.Transitions == nil || len(def.Transitions) > 100 {
		return ErrDefinition
	}
	input.Name = name
	seen := map[string]bool{}
	for _, status := range def.Statuses {
		if _, ok := customfield.Name(status.Name, 100); !ok || !statusKey.MatchString(status.Id) ||
			!CategoryValid(status.Category) || !color.MatchString(status.Color) || seen[status.Id] {
			return ErrDefinition
		}
		seen[status.Id] = true
	}
	if !seen[def.InitialStatus] {
		return ErrDefinition
	}
	transitions := map[uuid.UUID]bool{}
	budget := 500
	for _, edge := range def.Transitions {
		if _, ok := customfield.Name(edge.Name, 100); !ok || edge.Id == uuid.Nil || transitions[edge.Id] ||
			!seen[edge.From] || !seen[edge.To] || edge.From == edge.To {
			return ErrDefinition
		}
		if !validRule(edge.Condition, 0, &budget) || !validRule(edge.Validator, 0, &budget) {
			return ErrDefinition
		}
		transitions[edge.Id] = true
	}
	return nil
}

func validRule(rule *api.WorkflowRule, depth int, budget *int) bool {
	if rule == nil {
		return true
	}
	*budget--
	if depth > 8 || *budget < 0 {
		return false
	}
	extras := 0
	for _, found := range []bool{rule.Rules != nil, rule.FieldId != nil, rule.Value != nil, rule.Role != nil, rule.Relation != nil, rule.Category != nil,
		rule.PrState != nil, rule.Count != nil} {
		if found {
			extras++
		}
	}
	switch rule.Kind {
	case "and", "or", "not":
		if extras != 1 || rule.Rules == nil || len(*rule.Rules) == 0 || len(*rule.Rules) > 16 || rule.Kind == "not" && len(*rule.Rules) != 1 {
			return false
		}
		for _, child := range *rule.Rules {
			if !validRule(&child, depth+1, budget) {
				return false
			}
		}
		return true
	case "field-required":
		return extras == 1 && rule.FieldId != nil && *rule.FieldId != uuid.Nil
	case "field-equals":
		if extras != 2 || rule.FieldId == nil || *rule.FieldId == uuid.Nil || rule.Value == nil {
			return false
		}
		raw, err := json.Marshal(rule.Value)
		var fields map[string]json.RawMessage
		return err == nil && json.Unmarshal(raw, &fields) == nil && len(fields) == 1
	case "role":
		if extras != 1 || rule.Role == nil {
			return false
		}
		switch *rule.Role {
		case "owner", "admin", "manager", "contributor", "viewer", "guest":
			return true
		}
	case "children-complete", "no-open-blockers", "git-ci-passing":
		return extras == 0
	case "git-pull-request":
		return extras == 1 && rule.PrState != nil && (*rule.PrState == "open" || *rule.PrState == "merged")
	case "approvals":
		if rule.Count == nil || *rule.Count < 1 || *rule.Count > 10 {
			return false
		}
		if rule.Role == nil {
			return extras == 1
		}
		return extras == 2 && (*rule.Role == "manager" || *rule.Role == "contributor")
	case "related-status":
		if extras != 2 || rule.Relation == nil || rule.Category == nil || !CategoryValid(*rule.Category) {
			return false
		}
		switch *rule.Relation {
		case "blocks", "blocked-by", "relates", "duplicates", "duplicated-by":
			return true
		}
	}
	return false
}

// HasRules reports whether a transition of def has a condition or a validator (required fields, roles, approvals
// and the other rule kinds all live there). Such a rule guards only its own from→to pair (ADR 0097).
func HasRules(def api.WorkflowDefinition) bool {
	return slices.ContainsFunc(def.Transitions, func(edge api.WorkflowTransition) bool {
		return edge.Condition != nil || edge.Validator != nil
	})
}

func Visit(rule *api.WorkflowRule, visit func(*api.WorkflowRule)) {
	if rule == nil {
		return
	}
	visit(rule)
	if rule.Rules != nil {
		for _, child := range *rule.Rules {
			Visit(&child, visit)
		}
	}
}

func Evaluate(rule *api.WorkflowRule, leaf func(*api.WorkflowRule) bool) bool {
	if rule == nil {
		return true
	}
	switch rule.Kind {
	case "and", "or":
		for _, child := range *rule.Rules {
			result := Evaluate(&child, leaf)
			if rule.Kind == "and" && !result || rule.Kind == "or" && result {
				return result
			}
		}
		return rule.Kind == "and"
	case "not":
		return !Evaluate(&(*rule.Rules)[0], leaf)
	default:
		return leaf(rule)
	}
}

// Explain evaluates rule like Evaluate and, when it is false, returns the kinds of the
// leaves that decided the result (each kind once, in evaluation order).
func Explain(rule *api.WorkflowRule, leaf func(*api.WorkflowRule) bool) (bool, []api.WorkflowRuleKind) {
	if rule == nil {
		return true, nil
	}
	ok, kinds := explain(rule, leaf)
	if ok {
		return true, nil
	}
	var unique []api.WorkflowRuleKind
	for _, kind := range kinds {
		if !slices.Contains(unique, kind) {
			unique = append(unique, kind)
		}
	}
	return false, unique
}

// explain returns a rule's value and the leaves that decided it: the first deciding
// child of and/or, else all children.
func explain(rule *api.WorkflowRule, leaf func(*api.WorkflowRule) bool) (bool, []api.WorkflowRuleKind) {
	switch rule.Kind {
	case "and", "or":
		var all []api.WorkflowRuleKind
		for _, child := range *rule.Rules {
			result, kinds := explain(&child, leaf)
			if rule.Kind == "and" && !result || rule.Kind == "or" && result {
				return result, kinds
			}
			all = append(all, kinds...)
		}
		return rule.Kind == "and", all
	case "not":
		result, kinds := explain(&(*rule.Rules)[0], leaf)
		return !result, kinds
	default:
		return leaf(rule), []api.WorkflowRuleKind{rule.Kind}
	}
}

// Unmet returns every leaf that keeps rule from being met, where Explain stops at the first: all failing parts of an
// "and", all parts of an "or". What a "not" asks for is the opposite of its leaves, so of those only the kind is said.
func Unmet(rule *api.WorkflowRule, leaf func(*api.WorkflowRule) bool) []api.WorkflowRule {
	if rule == nil || Evaluate(rule, leaf) {
		return nil
	}
	switch rule.Kind {
	case "and", "or":
		var out []api.WorkflowRule
		for _, child := range *rule.Rules {
			out = append(out, Unmet(&child, leaf)...)
		}
		return out
	case "not":
		_, kinds := explain(rule, leaf)
		out := make([]api.WorkflowRule, len(kinds))
		for i, kind := range kinds {
			out[i] = api.WorkflowRule{Kind: kind}
		}
		return out
	default:
		return []api.WorkflowRule{*rule}
	}
}

func Default() api.WorkflowDefinition {
	return api.WorkflowDefinition{InitialStatus: "backlog", Statuses: []api.WorkflowStatus{
		{Id: "backlog", Name: "Backlog", Category: "backlog", Color: "#64748b"},
		{Id: "todo", Name: "To do", Category: "todo", Color: "#475569"},
		{Id: "active", Name: "In progress", Category: "active", Color: "#2563eb"},
		{Id: "done", Name: "Done", Category: "done", Color: "#15803d"},
		{Id: "canceled", Name: "Canceled", Category: "canceled", Color: "#64748b"},
	}, Transitions: []api.WorkflowTransition{
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000001"), Name: "Plan", From: "backlog", To: "todo"},
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000002"), Name: "Start", From: "todo", To: "active"},
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000003"), Name: "Complete", From: "active", To: "done"},
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000004"), Name: "Cancel", From: "active", To: "canceled"},
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000005"), Name: "Reopen", From: "done", To: "todo"},
		{Id: uuid.MustParse("00000000-0000-4000-8000-000000000006"), Name: "Reopen", From: "canceled", To: "todo"},
	}}
}
