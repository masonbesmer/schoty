package agentrun

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// A Plan is what a person approves before a pipeline's later stages act without asking
// (ADR 0078): what the agent will do and which tools it may use without a prompt.
type Plan struct {
	Summary string   `json:"summary"`
	Steps   []string `json:"steps"`
	Grants  []Grant  `json:"grants"`
}

// A Grant allows one Claude Code tool (or MCP tool, mcp__<server>__<tool>), optionally only
// with an allow-rule argument such as a command prefix.
type Grant struct {
	Tool    string `json:"tool"`
	Pattern string `json:"pattern,omitempty"`
	Why     string `json:"why"`
}

const (
	MaxPlanSteps  = 50
	MaxPlanGrants = 50
)

var (
	ErrPlan = errors.New("agentrun: invalid plan")
	// A built-in tool name, or mcp__<server>__<tool> where the tool may be * (every tool of
	// that server).
	grantTool = regexp.MustCompile(`^([A-Z][A-Za-z]{1,40}|mcp__[A-Za-z0-9_-]{1,64}__([A-Za-z0-9_-]{1,64}|\*))$`)
	// A pattern is one permission-rule argument: it cannot close the rule, start another,
	// or chain shell commands.
	patternForbidden = "\x00(),;&|`$<>\n\r"
)

// ParsePlan reads and checks a plan payload: a summary of 1–2,000 characters, 1–50 steps
// of at most 1,000, and at most 50 grants with a tool, an optional pattern (at most 500,
// none of patternForbidden) and a reason (1–500). Every name must be written as documented:
// Go matches names in any letter case, other readers of the stored payload do not, and all
// must read the same plan.
func ParsePlan(payload map[string]any) (Plan, error) {
	var p Plan
	if !OnlyKeys(payload, "summary", "steps", "grants") {
		return p, ErrPlan
	}
	if grants, ok := payload["grants"].([]any); ok {
		for _, g := range grants {
			if g, ok := g.(map[string]any); !ok || !OnlyKeys(g, "tool", "pattern", "why") {
				return p, ErrPlan
			}
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return p, ErrPlan
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, ErrPlan
	}
	text := func(s string, max int) bool {
		n := utf8.RuneCountInString(strings.TrimSpace(s))
		return n >= 1 && n <= max && !strings.ContainsRune(s, 0)
	}
	if !text(p.Summary, 2000) || len(p.Steps) < 1 || len(p.Steps) > MaxPlanSteps || len(p.Grants) > MaxPlanGrants {
		return p, ErrPlan
	}
	for _, s := range p.Steps {
		if !text(s, 1000) {
			return p, ErrPlan
		}
	}
	for _, g := range p.Grants {
		if !grantTool.MatchString(g.Tool) || !text(g.Why, 500) || utf8.RuneCountInString(g.Pattern) > 500 || strings.ContainsAny(g.Pattern, patternForbidden) {
			return p, ErrPlan
		}
	}
	return p, nil
}

// OnlyKeys reports a payload object without any name but these, letter case included.
func OnlyKeys(object map[string]any, names ...string) bool {
	for name := range object {
		if !slices.Contains(names, name) {
			return false
		}
	}
	return true
}

// ValidTool reports a tool name a grant or permission request may name.
func ValidTool(tool string) bool { return grantTool.MatchString(tool) }

// Broad reports a grant that amounts to full autonomy for its tool: Bash without a
// pattern or with "*", or every tool of an MCP server.
func (g Grant) Broad() bool {
	p := strings.TrimSpace(g.Pattern)
	return g.Tool == "Bash" && (p == "" || p == "*" || p == ":*") || strings.HasSuffix(g.Tool, "__*")
}
