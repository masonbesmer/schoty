// Package automation defines automation rules (V3-5, ADR 0043): a trigger, typed
// conditions, actions and delays in a directed acyclic graph. It validates definitions,
// evaluates conditions against an issue snapshot, and walks the graph. It has no I/O;
// the tenancy service executes actions through the domain code.
package automation

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	SchemaVersion   = 1
	MaxNodes        = 50
	MaxEdges        = 100
	MaxDelaySeconds = 30 * 24 * 3600
	MaxDepth        = 8 // causation depth: a run caused by a run caused by …
	MaxConditions   = 50
	TriggerNode     = "trigger"
)

// Trigger types.
const (
	IssueCreated      = "issue.created"
	IssueUpdated      = "issue.updated"
	IssueTransitioned = "issue.transitioned"
	IssueAssigned     = "issue.assigned"
	GitPullRequest    = "git.pull_request"
	GitCI             = "git.ci"
	Schedule          = "schedule"
	Webhook           = "webhook"
)

// Action types.
const (
	ActionUpdate     = "issue.update"
	ActionTransition = "issue.transition"
	ActionComment    = "issue.comment"
	ActionCreate     = "issue.create"
	ActionNotify     = "notify"
	ActionWebhook    = "webhook"
	ActionAgentQueue = "agent.queue" // queue an agent run (V4-3)
)

type Definition struct {
	SchemaVersion int              `json:"schemaVersion"`
	Trigger       Trigger          `json:"trigger"`
	Nodes         []Node           `json:"nodes"`
	Edges         []Edge           `json:"edges"`
	Layout        map[string]Point `json:"layout,omitempty"`
}

// Point is an editor position; the executor never reads it.
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type Trigger struct {
	Type     string     `json:"type"`
	States   []string   `json:"states,omitempty"`   // git.pull_request: open, draft, closed, merged
	Statuses []string   `json:"statuses,omitempty"` // git.ci: success, failure, pending
	Schedule *Recurring `json:"schedule,omitempty"`
}

// Recurring is the recurring-issue rule subset (ADR 0035).
type Recurring struct {
	Frequency  string   `json:"frequency"`
	Interval   int      `json:"interval,omitempty"`
	ByDay      []string `json:"byDay,omitempty"`
	ByMonthDay []int    `json:"byMonthDay,omitempty"`
	StartDate  string   `json:"startDate"`
	Time       string   `json:"time"`
	TimeZone   string   `json:"timeZone"`
}

type Node struct {
	ID           string     `json:"id"`
	Type         string     `json:"type"` // condition | action | delay
	Label        string     `json:"label,omitempty"`
	Condition    *Condition `json:"condition,omitempty"`
	Action       *Action    `json:"action,omitempty"`
	DelaySeconds int        `json:"delaySeconds,omitempty"`
}

// Edge connects the trigger or a node to a node. Edges leaving a condition carry when
// "true" or "false"; other edges carry none.
type Edge struct {
	From string `json:"from"`
	To   string `json:"to"`
	When string `json:"when,omitempty"`
}

// Condition is a boolean tree: exactly one of all, any, not, or a field test.
type Condition struct {
	All    []Condition `json:"all,omitempty"`
	Any    []Condition `json:"any,omitempty"`
	Not    *Condition  `json:"not,omitempty"`
	Field  string      `json:"field,omitempty"`
	Op     string      `json:"op,omitempty"`
	Values []string    `json:"values,omitempty"`
}

type Action struct {
	Type string `json:"type"`
	// issue.update
	Priority          *string     `json:"priority,omitempty"`
	AddLabelIDs       []uuid.UUID `json:"addLabelIds,omitempty"`
	RemoveLabelIDs    []uuid.UUID `json:"removeLabelIds,omitempty"`
	AddAssigneeIDs    []uuid.UUID `json:"addAssigneeIds,omitempty"`
	RemoveAssigneeIDs []uuid.UUID `json:"removeAssigneeIds,omitempty"`
	MilestoneID       *uuid.UUID  `json:"milestoneId,omitempty"`
	ClearMilestone    bool        `json:"clearMilestone,omitempty"`
	DueInDays         *int        `json:"dueInDays,omitempty"`
	// issue.transition
	ToStatus string `json:"toStatus,omitempty"`
	// issue.comment (text), issue.create (title), notify (message)
	Text string `json:"text,omitempty"`
	// issue.create
	TemplateID *uuid.UUID `json:"templateId,omitempty"`
	// notify
	Recipients []string    `json:"recipients,omitempty"` // assignees, creator
	UserIDs    []uuid.UUID `json:"userIds,omitempty"`
	// webhook
	URL string `json:"url,omitempty"`
	// agent.queue
	AgentProfileID *uuid.UUID `json:"agentProfileId,omitempty"`
	PipelineID     *uuid.UUID `json:"pipelineId,omitempty"`
}

// Problem is one validation error, tied to a node when it has one.
type Problem struct {
	NodeID  string `json:"nodeId,omitempty"`
	Message string `json:"message"`
}

// Problems is a validation failure listing every problem found.
type Problems []Problem

func (p Problems) Error() string {
	msgs := make([]string, len(p))
	for i, x := range p {
		msgs[i] = x.Message
	}
	return "automation: " + strings.Join(msgs, "; ")
}

var (
	nodeID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
	statusID   = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)
	priorities = []string{"none", "low", "medium", "high", "urgent"}
	categories = []string{"backlog", "todo", "active", "done", "canceled"}
	prStates   = []string{"open", "draft", "closed", "merged"}
	ciStates   = []string{"success", "failure", "pending"}
	ErrSchema  = errors.New("automation: unsupported schema version")
)

// IssueScoped reports whether a trigger supplies an issue to conditions and actions.
// Webhook triggers supply one only when the delivery names an issue key.
func (t Trigger) IssueScoped() bool { return t.Type != Schedule && t.Type != Webhook }

func (a *Action) needsIssue() bool {
	// Notifications always point at an issue.
	return a.Type == ActionUpdate || a.Type == ActionTransition || a.Type == ActionComment || a.Type == ActionNotify || a.Type == ActionAgentQueue
}

// Validate checks structure, limits, and references that need no database. It returns
// Problems (possibly several) or nil.
func Validate(d Definition) error {
	var out Problems
	add := func(node, format string, args ...any) {
		out = append(out, Problem{NodeID: node, Message: fmt.Sprintf(format, args...)})
	}
	if d.SchemaVersion != SchemaVersion {
		return ErrSchema
	}
	validateTrigger(d.Trigger, add)
	if len(d.Nodes) == 0 {
		add("", "Add at least one step.")
	}
	if len(d.Nodes) > MaxNodes || len(d.Edges) > MaxEdges {
		add("", "A rule can have at most %d steps and %d connections.", MaxNodes, MaxEdges)
		return out
	}
	nodes := map[string]Node{}
	for _, n := range d.Nodes {
		switch {
		case !nodeID.MatchString(n.ID) || n.ID == TriggerNode:
			add(n.ID, "The step id must use only letters, digits, '_' and '-' (at most 32), and cannot be %q.", TriggerNode)
			continue
		case nodes[n.ID].ID != "":
			add(n.ID, "Step id %s is used twice.", n.ID)
			continue
		case utf8.RuneCountInString(n.Label) > 100:
			add(n.ID, "The step label must have at most 100 characters.")
		}
		nodes[n.ID] = n
		validateNode(n, d.Trigger, add)
	}
	if len(out) > 0 {
		return out
	}
	// Edges: known endpoints, branch labels only from conditions, no duplicates.
	out = append(out, validateEdges(d, nodes)...)
	if len(out) > 0 {
		return out
	}
	if cycle := findCycle(d); cycle != "" {
		add(cycle, "The steps form a loop; connections must flow one way.")
		return out
	}
	reached := Reachable(d)
	for _, n := range d.Nodes {
		if !reached[n.ID] {
			add(n.ID, "This step is not connected to the trigger.")
		}
	}
	if len(out) > 0 {
		return out
	}
	return nil
}

func validateTrigger(t Trigger, add func(string, string, ...any)) {
	switch t.Type {
	case IssueCreated, IssueUpdated, IssueTransitioned, IssueAssigned, Webhook:
		if len(t.States) > 0 || len(t.Statuses) > 0 || t.Schedule != nil {
			add(TriggerNode, "This trigger takes no options.")
		}
	case GitPullRequest:
		if len(t.States) == 0 || !subset(t.States, prStates) || len(t.Statuses) > 0 || t.Schedule != nil {
			add(TriggerNode, "Choose pull request states: open, draft, closed, merged.")
		}
	case GitCI:
		if len(t.Statuses) == 0 || !subset(t.Statuses, ciStates) || len(t.States) > 0 || t.Schedule != nil {
			add(TriggerNode, "Choose CI results: success, failure, pending.")
		}
	case Schedule:
		if t.Schedule == nil || len(t.States) > 0 || len(t.Statuses) > 0 {
			add(TriggerNode, "A schedule trigger needs a schedule.")
		} else if _, err := t.Schedule.Rule(); err != nil {
			add(TriggerNode, "The schedule is not valid: %v.", err)
		}
	default:
		add(TriggerNode, "Unknown trigger %q.", t.Type)
	}
}

func subset(values, allowed []string) bool {
	seen := map[string]bool{}
	for _, v := range values {
		if seen[v] || !slices.Contains(allowed, v) {
			return false
		}
		seen[v] = true
	}
	return true
}

// sentence is an error of a step as its problem says it.
func sentence(err error) string {
	text := err.Error()
	return strings.ToUpper(text[:1]) + text[1:] + "."
}

func validateNode(n Node, t Trigger, add func(string, string, ...any)) {
	switch n.Type {
	case "condition":
		if n.Condition == nil || n.Action != nil || n.DelaySeconds != 0 {
			add(n.ID, "A condition step must have a condition and nothing else.")
			return
		}
		count := 0
		if err := validateCondition(*n.Condition, 0, &count); err != nil {
			add(n.ID, "%s", sentence(err))
		}
		if !t.IssueScoped() && t.Type != Webhook {
			add(n.ID, "A condition needs an issue to test, and a schedule trigger has none.")
		}
	case "delay":
		if n.Condition != nil || n.Action != nil || n.DelaySeconds < 1 || n.DelaySeconds > MaxDelaySeconds {
			add(n.ID, "The delay must be between 1 second and 30 days.")
		}
	case "action":
		if n.Action == nil || n.Condition != nil || n.DelaySeconds != 0 {
			add(n.ID, "An action step must have an action and nothing else.")
			return
		}
		if err := validateAction(*n.Action); err != nil {
			add(n.ID, "%s", sentence(err))
		}
		if t.Type == Schedule && n.Action.needsIssue() {
			add(n.ID, "This action needs the issue that triggered the rule, and a schedule trigger has none.")
		}
	default:
		add(n.ID, "Unknown step type %q.", n.Type)
	}
}

func validateCondition(c Condition, depth int, count *int) error {
	*count++
	if depth > 5 || *count > MaxConditions {
		return errors.New("conditions must nest at most 5 deep, with at most 50 tests")
	}
	kinds := 0
	for _, set := range []bool{c.All != nil, c.Any != nil, c.Not != nil, c.Field != ""} {
		if set {
			kinds++
		}
	}
	if kinds != 1 {
		return errors.New("each condition must be exactly one of all, any, not, or a field test")
	}
	for _, list := range [][]Condition{c.All, c.Any} {
		if list != nil && len(list) == 0 {
			return errors.New("all and any need at least one condition")
		}
		for _, child := range list {
			if err := validateCondition(child, depth+1, count); err != nil {
				return err
			}
		}
	}
	if c.Not != nil {
		return validateCondition(*c.Not, depth+1, count)
	}
	if c.Field == "" {
		return nil
	}
	if len(c.Values) > 50 {
		return errors.New("a test must have at most 50 values")
	}
	values := func(check func(string) bool) error {
		if len(c.Values) == 0 {
			return fmt.Errorf("%s %s needs at least one value", c.Field, c.Op)
		}
		for _, v := range c.Values {
			if !check(v) {
				return fmt.Errorf("%q is not a valid %s", v, c.Field)
			}
		}
		return nil
	}
	isUUID := func(v string) bool { _, err := uuid.Parse(v); return err == nil }
	switch {
	case c.Field == "priority" && c.Op == "in":
		return values(func(v string) bool { return slices.Contains(priorities, v) })
	case c.Field == "status" && c.Op == "in", c.Field == "type" && c.Op == "in":
		return values(statusID.MatchString)
	case c.Field == "statusCategory" && c.Op == "in":
		return values(func(v string) bool { return slices.Contains(categories, v) })
	case (c.Field == "labels" || c.Field == "assignees") && (c.Op == "hasAny" || c.Op == "hasNone"), c.Field == "milestone" && c.Op == "in":
		return values(isUUID)
	case (c.Field == "assignees" || c.Field == "milestone") && (c.Op == "isEmpty" || c.Op == "isNotEmpty"):
		if len(c.Values) > 0 {
			return fmt.Errorf("the test %s %s must have no values", c.Field, c.Op)
		}
		return nil
	case c.Field == "title" && c.Op == "contains":
		if len(c.Values) != 1 || c.Values[0] == "" || utf8.RuneCountInString(c.Values[0]) > 200 {
			return errors.New("the title test needs one text of at most 200 characters")
		}
		return nil
	}
	return fmt.Errorf("unsupported test %s %s", c.Field, c.Op)
}

func validIDs(ids []uuid.UUID) bool {
	if len(ids) > 50 {
		return false
	}
	seen := map[uuid.UUID]bool{}
	for _, id := range ids {
		if id == uuid.Nil || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

func validateAction(a Action) error {
	text := func(min, max int) error {
		if n := utf8.RuneCountInString(strings.TrimSpace(a.Text)); n < min || n > max || strings.ContainsRune(a.Text, 0) {
			return fmt.Errorf("the text must have %d to %d characters", min, max)
		}
		return nil
	}
	empty := func(fields ...bool) bool {
		for _, f := range fields {
			if f {
				return false
			}
		}
		return true
	}
	if a.Type != ActionAgentQueue && (a.AgentProfileID != nil || a.PipelineID != nil) {
		return errors.New("only agent.queue can have an agent profile and a pipeline")
	}
	update := a.Priority != nil || a.AddLabelIDs != nil || a.RemoveLabelIDs != nil || a.AddAssigneeIDs != nil || a.RemoveAssigneeIDs != nil ||
		a.MilestoneID != nil || a.ClearMilestone || a.DueInDays != nil
	switch a.Type {
	case ActionUpdate:
		switch {
		case !update || a.ToStatus != "" || a.Text != "" || a.TemplateID != nil || a.Recipients != nil || a.UserIDs != nil || a.URL != "":
			return errors.New("choose what to change: priority, labels, assignees, milestone or due date, and nothing else")
		case a.Priority != nil && !slices.Contains(priorities, *a.Priority):
			return errors.New("unknown priority")
		case !validIDs(a.AddLabelIDs) || !validIDs(a.RemoveLabelIDs) || !validIDs(a.AddAssigneeIDs) || !validIDs(a.RemoveAssigneeIDs):
			return errors.New("label and assignee lists must hold at most 50 different ids")
		case a.MilestoneID != nil && a.ClearMilestone:
			return errors.New("set or clear the milestone, not both")
		case a.DueInDays != nil && (*a.DueInDays < 0 || *a.DueInDays > 3650):
			return errors.New("due in days must be between 0 and 3650")
		}
	case ActionTransition:
		if !statusID.MatchString(a.ToStatus) || update || !empty(a.Text != "", a.TemplateID != nil, a.Recipients != nil, a.UserIDs != nil, a.URL != "") {
			return errors.New("choose the status to move to, and nothing else")
		}
	case ActionComment:
		if update || !empty(a.ToStatus != "", a.TemplateID != nil, a.Recipients != nil, a.UserIDs != nil, a.URL != "") {
			return errors.New("a comment must have text and nothing else")
		}
		return text(1, 5000)
	case ActionCreate:
		if update || !empty(a.ToStatus != "", a.Recipients != nil, a.UserIDs != nil, a.URL != "") {
			return errors.New("a new issue must have only a title and optionally a template")
		}
		if a.TemplateID == nil || a.Text != "" {
			return text(1, 500)
		}
	case ActionNotify:
		if update || !empty(a.ToStatus != "", a.TemplateID != nil, a.URL != "") || !subset(a.Recipients, []string{"assignees", "creator"}) || !validIDs(a.UserIDs) ||
			len(a.Recipients)+len(a.UserIDs) == 0 {
			return errors.New("choose who to notify: assignees, the creator, or chosen people")
		}
		return text(1, 500)
	case ActionWebhook:
		if update || !empty(a.ToStatus != "", a.TemplateID != nil, a.Recipients != nil, a.UserIDs != nil, a.Text != "") {
			return errors.New("a webhook must have a URL and nothing else")
		}
		return ValidWebhookURL(a.URL)
	case ActionAgentQueue:
		if update || !empty(a.ToStatus != "", a.TemplateID != nil, a.Recipients != nil, a.UserIDs != nil, a.Text != "", a.URL != "") ||
			a.AgentProfileID == nil || a.PipelineID == nil || *a.AgentProfileID == uuid.Nil || *a.PipelineID == uuid.Nil {
			return errors.New("choose an agent and a published pipeline, and nothing else")
		}
	default:
		return fmt.Errorf("unknown action %q", a.Type)
	}
	return nil
}

func validateEdges(d Definition, nodes map[string]Node) Problems {
	var out Problems
	seen := map[[2]string]bool{}
	for _, e := range d.Edges {
		from, fromOK := nodes[e.From]
		_, toOK := nodes[e.To]
		switch {
		case !(fromOK || e.From == TriggerNode) || !toOK:
			out = append(out, Problem{NodeID: e.From, Message: fmt.Sprintf("A connection from %q to %q names a missing step.", e.From, e.To)})
		case seen[[2]string{e.From, e.To}]:
			out = append(out, Problem{NodeID: e.From, Message: "Two connections join the same steps."})
		case fromOK && from.Type == "condition" && e.When != "true" && e.When != "false":
			out = append(out, Problem{NodeID: e.From, Message: "Every connection from a condition must be labeled true or false."})
		case !(fromOK && from.Type == "condition") && e.When != "":
			out = append(out, Problem{NodeID: e.From, Message: "Only connections from a condition can be labeled."})
		}
		seen[[2]string{e.From, e.To}] = true
	}
	return out
}

func findCycle(d Definition) string {
	next := map[string][]string{}
	for _, e := range d.Edges {
		next[e.From] = append(next[e.From], e.To)
	}
	state := map[string]int{} // 1 visiting, 2 done
	var visit func(string) string
	visit = func(n string) string {
		switch state[n] {
		case 1:
			return n
		case 2:
			return ""
		}
		state[n] = 1
		for _, m := range next[n] {
			if c := visit(m); c != "" {
				return c
			}
		}
		state[n] = 2
		return ""
	}
	if c := visit(TriggerNode); c != "" {
		return c
	}
	for _, n := range d.Nodes {
		if c := visit(n.ID); c != "" {
			return c
		}
	}
	return ""
}

// Reachable marks nodes reachable from the trigger.
func Reachable(d Definition) map[string]bool {
	next := map[string][]string{}
	for _, e := range d.Edges {
		next[e.From] = append(next[e.From], e.To)
	}
	seen := map[string]bool{}
	stack := []string{TriggerNode}
	for len(stack) > 0 {
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		for _, m := range next[n] {
			if !seen[m] {
				seen[m] = true
				stack = append(stack, m)
			}
		}
	}
	return seen
}

// Node returns the node with id.
func (d Definition) Node(id string) (Node, bool) {
	for _, n := range d.Nodes {
		if n.ID == id {
			return n, true
		}
	}
	return Node{}, false
}

// Outcome of a finished step: "true"/"false" for conditions, "done" otherwise.
// Ready returns, in definition order, the nodes not yet started whose incoming edge from
// the trigger or a finished step matches that step's outcome.
func Ready(d Definition, finished map[string]string, started map[string]bool) []string {
	var out []string
	for _, n := range d.Nodes {
		if started[n.ID] {
			continue
		}
		for _, e := range d.Edges {
			if e.To != n.ID {
				continue
			}
			if e.From == TriggerNode {
				out = append(out, n.ID)
				break
			}
			if outcome, ok := finished[e.From]; ok && (e.When == "" || e.When == outcome) {
				out = append(out, n.ID)
				break
			}
		}
	}
	return out
}

// References lists the ids a definition refers to, for checks against the project.
type References struct {
	Labels, Users, Milestones, Templates []uuid.UUID
	AgentProfiles, Pipelines             []uuid.UUID
	Statuses, Types                      []string
}

// Refs collects every referenced id.
func (d Definition) Refs() References {
	var r References
	var walk func(Condition)
	walk = func(c Condition) {
		for _, x := range append(slices.Clone(c.All), c.Any...) {
			walk(x)
		}
		if c.Not != nil {
			walk(*c.Not)
		}
		for _, v := range c.Values {
			id, err := uuid.Parse(v)
			switch c.Field {
			case "labels":
				if err == nil {
					r.Labels = append(r.Labels, id)
				}
			case "assignees":
				if err == nil {
					r.Users = append(r.Users, id)
				}
			case "milestone":
				if err == nil {
					r.Milestones = append(r.Milestones, id)
				}
			case "status":
				r.Statuses = append(r.Statuses, v)
			case "type":
				r.Types = append(r.Types, v)
			}
		}
	}
	for _, n := range d.Nodes {
		if n.Condition != nil {
			walk(*n.Condition)
		}
		if a := n.Action; a != nil {
			r.Labels = append(append(r.Labels, a.AddLabelIDs...), a.RemoveLabelIDs...)
			r.Users = append(append(append(r.Users, a.AddAssigneeIDs...), a.RemoveAssigneeIDs...), a.UserIDs...)
			if a.MilestoneID != nil {
				r.Milestones = append(r.Milestones, *a.MilestoneID)
			}
			if a.TemplateID != nil {
				r.Templates = append(r.Templates, *a.TemplateID)
			}
			if a.AgentProfileID != nil {
				r.AgentProfiles = append(r.AgentProfiles, *a.AgentProfileID)
			}
			if a.PipelineID != nil {
				r.Pipelines = append(r.Pipelines, *a.PipelineID)
			}
			if a.ToStatus != "" {
				r.Statuses = append(r.Statuses, a.ToStatus)
			}
		}
	}
	return r
}
