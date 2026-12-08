package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
)

// Plans (ADR 0078): the plan stage writes planFile; a person approves it as the gate of the
// stages that need it; those stages, when they have no repository, run with its grants
// within the operator's ceiling (autonomy.allow).
const (
	planFile  = questionDir + "/plan.json"
	planLimit = 32 << 10
)

type agentPlan struct {
	Summary string       `json:"summary"`
	Steps   []string     `json:"steps"`
	Grants  []agentGrant `json:"grants"`
}

type agentGrant struct {
	Tool    string `json:"tool"`
	Pattern string `json:"pattern,omitempty"`
	Why     string `json:"why"`
}

var errPlanFile = errors.New("the plan file is not a regular file of at most 32 KiB holding a plan")

// takePlan reads and removes the plan stage's plan, nil when there is none. The server
// checks it fully when its approval is requested.
func takePlan(dir string) (*agentPlan, error) {
	b, err := takeFile(dir, planFile, planLimit)
	if errors.Is(err, errFileSize) {
		return nil, errPlanFile
	}
	if err != nil || b == nil {
		return nil, err
	}
	var p agentPlan
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if dec.Decode(&p) != nil || strings.TrimSpace(p.Summary) == "" || len(p.Steps) == 0 {
		return nil, errPlanFile
	}
	return &p, nil
}

// rule is the grant as a Claude Code permission rule.
func (g agentGrant) rule() string {
	if g.Pattern == "" {
		return g.Tool
	}
	return g.Tool + "(" + g.Pattern + ")"
}

// within reports whether a ceiling rule allows the grant: the same rule; the bare tool (any
// pattern); an MCP server, mcp__<server> or mcp__<server>__*, for its tools; or a command
// prefix rule "<prefix>:*" for a grant whose pattern starts with that prefix as a word.
func (g agentGrant) within(ceiling string) bool {
	tool, pattern, hasPattern := strings.Cut(ceiling, "(")
	pattern = strings.TrimSuffix(pattern, ")")
	if ceiling == g.rule() || !hasPattern && tool == g.Tool {
		return true
	}
	if server, ok := strings.CutSuffix(tool, "__*"); !hasPattern && strings.HasPrefix(tool, "mcp__") {
		if !ok {
			server = tool
		}
		return strings.Count(server, "__") == 1 && strings.HasPrefix(g.Tool, server+"__")
	}
	prefix, ok := strings.CutSuffix(pattern, ":*")
	return hasPattern && ok && tool == g.Tool && g.Pattern != "" &&
		(g.Pattern == pattern || g.Pattern == prefix || strings.HasPrefix(g.Pattern, prefix+" ") || strings.HasPrefix(g.Pattern, prefix+":"))
}

// allowedRules returns the plan's grants as rules within the ceiling, and the grants
// dropped because no ceiling rule allows them.
func allowedRules(p *agentPlan, ceiling []string) (rules, dropped []string) {
	for _, g := range p.Grants {
		ok := false
		for _, c := range ceiling {
			ok = ok || g.within(c)
		}
		if ok {
			rules = append(rules, g.rule())
		} else {
			dropped = append(dropped, g.rule())
		}
	}
	return rules, dropped
}
