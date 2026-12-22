// Package agentrun defines agent pipelines and the agent run lifecycle (V4-3, ADR 0046):
// pipeline validation, the run and stage state machines, and secret redaction for agent
// messages. It has no I/O; the tenancy service stores and enforces them.
package agentrun

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	SchemaVersion     = 1
	MaxStages         = 20
	MaxRetries        = 3
	MinTimeoutSeconds = 60
	MaxTimeoutSeconds = 86400
	MaxPorts          = 20 // inputs and outputs per stage
)

// Output types.
const (
	OutputString      = "string"
	OutputURL         = "url"
	OutputPullRequest = "pull_request"
)

// Issue fields a stage input may read.
var IssueInputs = []string{"issue.title", "issue.description", "issue.key"}

type Definition struct {
	SchemaVersion int     `json:"schemaVersion"`
	Stages        []Stage `json:"stages"`
}

type Stage struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Capability     string   `json:"capability"`
	Needs          []string `json:"needs"`
	TimeoutSeconds int      `json:"timeoutSeconds"`
	Approval       bool     `json:"approval"`
	Retries        int      `json:"retries"`
	Inputs         []Input  `json:"inputs"`
	Outputs        []Output `json:"outputs"`
	// Workspace is "repository" (the default when empty) or "none": a non-code stage that
	// works without a repository (ADR 0078).
	Workspace string `json:"workspace,omitempty"`
	// Plan marks the read-only stage whose plan a person approves before the stages that
	// need it run (ADR 0078).
	Plan bool `json:"plan,omitempty"`
}

// Workspaces.
const (
	WorkspaceRepository = "repository"
	WorkspaceNone       = "none"
)

// PlanStage is the pipeline's plan stage, if it has one.
func (d Definition) PlanStage() (Stage, bool) {
	for _, s := range d.Stages {
		if s.Plan {
			return s, true
		}
	}
	return Stage{}, false
}

// NeedsPlan reports whether the stage needs the plan stage directly: its gate is then the
// person's approval of the plan (ADR 0078).
func (d Definition) NeedsPlan(id string) bool {
	plan, ok := d.PlanStage()
	s, _ := d.Stage(id)
	return ok && slices.Contains(s.Needs, plan.ID)
}

// NoRepository reports whether every stage works without a repository.
func (d Definition) NoRepository() bool {
	for _, s := range d.Stages {
		if s.Workspace != WorkspaceNone {
			return false
		}
	}
	return true
}

// Input names a value and where it comes from: "<stageId>.<output>" of an earlier stage
// or one of IssueInputs.
type Input struct {
	Name string `json:"name"`
	From string `json:"from"`
}

type Output struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

// Problem is one validation error, tied to a stage when it has one.
type Problem struct {
	StageID string `json:"stageId,omitempty"`
	Message string `json:"message"`
}

// Problems is a validation failure listing every problem found.
type Problems []Problem

func (p Problems) Error() string {
	msgs := make([]string, len(p))
	for i, x := range p {
		msgs[i] = x.Message
	}
	return "pipeline: " + strings.Join(msgs, "; ")
}

var (
	ErrSchema  = errors.New("pipeline: unsupported schema version")
	stageID    = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	slug       = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,49}$`)
	portName   = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,49}$`)
	outputKind = []string{OutputString, OutputURL, OutputPullRequest}
)

// ValidCapability reports whether s is a capability slug.
func ValidCapability(s string) bool { return slug.MatchString(s) }

// Stage returns the stage with id.
func (d Definition) Stage(id string) (Stage, bool) {
	for _, s := range d.Stages {
		if s.ID == id {
			return s, true
		}
	}
	return Stage{}, false
}

// Capabilities lists the distinct capabilities the stages require.
func (d Definition) Capabilities() []string {
	var out []string
	for _, s := range d.Stages {
		if !slices.Contains(out, s.Capability) {
			out = append(out, s.Capability)
		}
	}
	return out
}

// Validate checks structure, limits and the dependency graph. It returns Problems
// (possibly several), ErrSchema, or nil.
func Validate(d Definition) error {
	if d.SchemaVersion != SchemaVersion {
		return ErrSchema
	}
	var out Problems
	add := func(stage, format string, args ...any) {
		out = append(out, Problem{StageID: stage, Message: fmt.Sprintf(format, args...)})
	}
	if len(d.Stages) == 0 {
		add("", "Add at least one stage.")
	}
	if len(d.Stages) > MaxStages {
		add("", "A pipeline can have at most %d stages.", MaxStages)
		return out
	}
	stages := map[string]Stage{}
	for _, s := range d.Stages {
		if !stageID.MatchString(s.ID) {
			add(s.ID, "The stage id must start with a lowercase letter and use only lowercase letters, digits, '_' and '-' (at most 32).")
			continue
		}
		if _, dup := stages[s.ID]; dup {
			add(s.ID, "Stage id %s is used twice.", s.ID)
			continue
		}
		stages[s.ID] = s
		validateStage(s, add)
	}
	if len(out) > 0 {
		return out
	}
	for _, s := range d.Stages {
		seen := map[string]bool{}
		for _, n := range s.Needs {
			switch {
			case n == s.ID:
				add(s.ID, "Stage %s cannot need itself.", s.ID)
			case stages[n].ID == "":
				add(s.ID, "Stage %s needs unknown stage %q.", s.ID, n)
			case seen[n]:
				add(s.ID, "Stage %s needs %s twice.", s.ID, n)
			}
			seen[n] = true
		}
	}
	plans := 0
	for _, s := range d.Stages {
		if s.Plan {
			plans++
		}
		if d.NeedsPlan(s.ID) && !s.Approval {
			add(s.ID, "Stage %s needs the plan stage, so a person must approve the plan before it starts: turn on its approval.", s.ID)
		}
	}
	if plans > 1 {
		add("", "A pipeline can have only one plan stage.")
	}
	if len(out) > 0 {
		return out
	}
	if cycle := findCycle(d); cycle != "" {
		add(cycle, "The stages form a loop; needs must flow one way.")
		return out
	}
	for _, s := range d.Stages {
		ancestors := Ancestors(d, s.ID)
		for _, in := range s.Inputs {
			if slices.Contains(IssueInputs, in.From) {
				continue
			}
			from, output, ok := strings.Cut(in.From, ".")
			src, known := stages[from]
			switch {
			case !ok || !known:
				add(s.ID, "Input %s reads %q, which is neither an issue field nor a stage output.", in.Name, in.From)
			case !ancestors[from]:
				add(s.ID, "Input %s reads stage %s, which does not run before %s (add it to needs).", in.Name, from, s.ID)
			case !slices.ContainsFunc(src.Outputs, func(o Output) bool { return o.Name == output }):
				add(s.ID, "Input %s reads unknown output %q of stage %s.", in.Name, output, from)
			}
		}
	}
	if len(out) > 0 {
		return out
	}
	return nil
}

func validateStage(s Stage, add func(string, string, ...any)) {
	if n := utf8.RuneCountInString(strings.TrimSpace(s.Name)); n < 1 || n > 100 || strings.ContainsRune(s.Name, 0) {
		add(s.ID, "Stage %s needs a name of 1 to 100 characters.", s.ID)
	}
	if !slug.MatchString(s.Capability) {
		add(s.ID, "Stage %s needs a capability: lowercase letters, digits, '.', '_' and '-' (at most 50).", s.ID)
	}
	if s.TimeoutSeconds < MinTimeoutSeconds || s.TimeoutSeconds > MaxTimeoutSeconds {
		add(s.ID, "The timeout of stage %s must be 60 to 86400 seconds (1 minute to 24 hours).", s.ID)
	}
	if s.Retries < 0 || s.Retries > MaxRetries {
		add(s.ID, "Stage %s must be retried 0 to %d times.", s.ID, MaxRetries)
	}
	if s.Workspace != "" && s.Workspace != WorkspaceRepository && s.Workspace != WorkspaceNone {
		add(s.ID, "Stage %s must work in a repository or in none.", s.ID)
	}
	if s.Plan && (len(s.Needs) > 0 || s.Approval) {
		add(s.ID, "The plan stage %s runs first: it needs no other stage and no approval.", s.ID)
	}
	if s.Workspace == WorkspaceNone && slices.ContainsFunc(s.Outputs, func(o Output) bool { return o.Type == OutputPullRequest }) {
		add(s.ID, "Stage %s works without a repository, so it cannot output a pull request.", s.ID)
	}
	if len(s.Needs) > MaxStages {
		add(s.ID, "Stage %s needs too many stages.", s.ID)
	}
	if len(s.Inputs) > MaxPorts || len(s.Outputs) > MaxPorts {
		add(s.ID, "Stage %s can have at most %d inputs and %d outputs.", s.ID, MaxPorts, MaxPorts)
		return
	}
	names := map[string]bool{}
	for _, in := range s.Inputs {
		if !portName.MatchString(in.Name) || names[in.Name] {
			add(s.ID, "The input names of stage %s must start with a letter, use only letters, digits and '_', and differ.", s.ID)
		}
		names[in.Name] = true
	}
	names = map[string]bool{}
	for _, o := range s.Outputs {
		if !portName.MatchString(o.Name) || names[o.Name] {
			add(s.ID, "The output names of stage %s must start with a letter, use only letters, digits and '_', and differ.", s.ID)
		}
		if !slices.Contains(outputKind, o.Type) {
			add(s.ID, "Output %s of stage %s must have the type string, url or pull_request.", o.Name, s.ID)
		}
		names[o.Name] = true
	}
}

func findCycle(d Definition) string {
	state := map[string]int{} // 1 visiting, 2 done
	var visit func(string) string
	visit = func(id string) string {
		switch state[id] {
		case 1:
			return id
		case 2:
			return ""
		}
		state[id] = 1
		s, _ := d.Stage(id)
		for _, n := range s.Needs {
			if c := visit(n); c != "" {
				return c
			}
		}
		state[id] = 2
		return ""
	}
	for _, s := range d.Stages {
		if c := visit(s.ID); c != "" {
			return c
		}
	}
	return ""
}

// Ancestors marks every stage that must finish before id (transitively through needs).
// The definition must be acyclic.
func Ancestors(d Definition, id string) map[string]bool {
	seen := map[string]bool{}
	s, _ := d.Stage(id)
	stack := slices.Clone(s.Needs)
	for len(stack) > 0 {
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if seen[n] {
			continue
		}
		seen[n] = true
		next, _ := d.Stage(n)
		stack = append(stack, next.Needs...)
	}
	return seen
}
