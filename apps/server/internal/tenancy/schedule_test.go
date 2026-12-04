package tenancy

import (
	"testing"
	"time"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

func day(s string) pgtype.Date {
	if s == "" {
		return pgtype.Date{}
	}
	t, err := time.Parse(time.DateOnly, s)
	if err != nil {
		panic(err)
	}
	return dateArg(t)
}

var projectA, projectB = uuid.New(), uuid.New()

func node(key, start, due string) rescheduleNode {
	return rescheduleNode{Issue: api.RelatedIssue{Id: uuid.New(), ProjectId: projectA, Key: key}, Version: 1, Start: day(start), Due: day(due)}
}

func changed(plan ReschedulePlan) map[string][2]string {
	out := map[string][2]string{}
	for _, c := range plan.Changes {
		out[c.Issue.Key] = [2]string{c.Start.Time.Format(time.DateOnly), c.Due.Time.Format(time.DateOnly)}
	}
	return out
}

func conflicts(plan ReschedulePlan) map[string]string {
	out := map[string]string{}
	for _, c := range plan.Conflicts {
		out[c.Issue.Key] = c.Reason
	}
	return out
}

func TestPlanRescheduleChainKeepsLength(t *testing.T) {
	nodes := []rescheduleNode{node("A", "2027-01-01", "2027-01-05"), node("B", "2027-01-06", "2027-01-08"), node("C", "2027-01-09", "2027-01-09")}
	plan := planReschedule(nodes, [][2]int{{0, 1}, {1, 2}}, day("2027-01-03"), day("2027-01-10"))
	want := map[string][2]string{"A": {"2027-01-03", "2027-01-10"}, "B": {"2027-01-11", "2027-01-13"}, "C": {"2027-01-14", "2027-01-14"}}
	if got := changed(plan); len(got) != 3 || got["A"] != want["A"] || got["B"] != want["B"] || got["C"] != want["C"] {
		t.Fatalf("chain: %v", got)
	}
	if len(plan.Conflicts) != 0 || plan.Changes[1].OldStart != day("2027-01-06") || plan.Changes[1].Version != 1 {
		t.Fatalf("chain details: %+v", plan)
	}
}

func TestPlanRescheduleAlreadySatisfied(t *testing.T) {
	nodes := []rescheduleNode{node("A", "2027-01-01", "2027-01-05"), node("B", "2027-02-01", "2027-02-03")}
	plan := planReschedule(nodes, [][2]int{{0, 1}}, day("2027-01-02"), day("2027-01-06"))
	if got := changed(plan); len(got) != 1 || got["A"] != [2]string{"2027-01-02", "2027-01-06"} || len(plan.Conflicts) != 0 {
		t.Fatalf("satisfied successor must not move: %v %v", got, plan.Conflicts)
	}
	// Unchanged dates plan nothing.
	if plan := planReschedule(nodes, [][2]int{{0, 1}}, day("2027-01-01"), day("2027-01-05")); len(plan.Changes)+len(plan.Conflicts) != 0 {
		t.Fatalf("no-op: %+v", plan)
	}
}

func TestPlanRescheduleDiamondUsesLatestPredecessor(t *testing.T) {
	// A blocks B and C; B and C block D. C ends later than B after the move.
	nodes := []rescheduleNode{node("A", "2027-01-01", "2027-01-02"), node("B", "2027-01-03", "2027-01-03"),
		node("C", "2027-01-03", "2027-01-07"), node("D", "2027-01-08", "2027-01-09")}
	plan := planReschedule(nodes, [][2]int{{0, 1}, {0, 2}, {1, 3}, {2, 3}}, day("2027-01-01"), day("2027-01-04"))
	got := changed(plan)
	if got["B"] != [2]string{"2027-01-05", "2027-01-05"} || got["C"] != [2]string{"2027-01-05", "2027-01-09"} || got["D"] != [2]string{"2027-01-10", "2027-01-11"} {
		t.Fatalf("diamond: %v", got)
	}
	if len(plan.Changes) != 4 {
		t.Fatalf("each issue changes once: %+v", plan.Changes)
	}
}

func TestPlanRescheduleLockedReasons(t *testing.T) {
	closed := node("CLOSED", "2027-01-03", "2027-01-04")
	closed.Closed = true
	other := node("OTHER", "2027-01-03", "2027-01-04")
	other.Issue.ProjectId = projectB
	nodes := []rescheduleNode{node("A", "2027-01-01", "2027-01-02"), closed, other, node("UNDATED", "", ""),
		node("DUEONLY", "", "2027-01-04"), node("AFTER", "2027-01-05", "2027-01-06")}
	// CLOSED blocks AFTER: a locked issue keeps its dates, which AFTER still satisfies.
	plan := planReschedule(nodes, [][2]int{{0, 1}, {0, 2}, {0, 3}, {0, 4}, {1, 5}}, day("2027-01-01"), day("2027-01-10"))
	want := map[string]string{"CLOSED": "closed", "OTHER": "other_project", "UNDATED": "no_dates", "DUEONLY": "no_dates"}
	got := conflicts(plan)
	if len(got) != len(want) {
		t.Fatalf("conflicts: %v", got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("conflicts: %v", got)
		}
	}
	if c := changed(plan); len(c) != 1 || c["A"] == ([2]string{}) {
		t.Fatalf("only the root moves: %v", c)
	}
}

func TestPlanRescheduleCycles(t *testing.T) {
	// A → B → C → B (cycle not through the root), C → D: D is only after the cycle.
	nodes := []rescheduleNode{node("A", "2027-01-01", "2027-01-02"), node("B", "2027-01-03", "2027-01-03"),
		node("C", "2027-01-04", "2027-01-04"), node("D", "2027-01-05", "2027-01-05")}
	plan := planReschedule(nodes, [][2]int{{0, 1}, {1, 2}, {2, 1}, {2, 3}}, day("2027-01-01"), day("2027-01-09"))
	if got := conflicts(plan); len(got) != 3 || got["B"] != "cycle" || got["C"] != "cycle" || got["D"] != "blocked_by_cycle" {
		t.Fatalf("cycle conflicts: %v", got)
	}
	if got := changed(plan); len(got) != 1 {
		t.Fatalf("cycle members must not move: %v", got)
	}
	// A → B → A (cycle through the root): B moves after A, and the root is reported.
	nodes = nodes[:2]
	plan = planReschedule(nodes, [][2]int{{0, 1}, {1, 0}}, day("2027-01-01"), day("2027-01-09"))
	if got := conflicts(plan); len(got) != 1 || got["A"] != "cycle" {
		t.Fatalf("root cycle: %v", got)
	}
	if got := changed(plan); got["B"] != [2]string{"2027-01-10", "2027-01-10"} {
		t.Fatalf("root cycle successor: %v", got)
	}
}
