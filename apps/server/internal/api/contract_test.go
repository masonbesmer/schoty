package api

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// Round-trips shared contract fixtures through generated Go models.
func roundTrip[T any](t *testing.T, path string) T {
	t.Helper()
	raw, err := os.ReadFile("../../../../packages/api-contract/fixtures/" + path)
	if err != nil {
		t.Fatal(err)
	}
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("decode %s: %v", path, err)
	}
	out, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var want, got any
	_ = json.Unmarshal(raw, &want)
	_ = json.Unmarshal(out, &got)
	if !reflect.DeepEqual(want, got) {
		t.Fatalf("%s round-trip mismatch\nwant %v\n got %v", path, want, got)
	}
	return v
}

func TestIssueFixtureRoundTrip(t *testing.T) {
	is := roundTrip[Issue](t, "issue.json")
	if !is.DueDate.IsNull() {
		t.Fatal("dueDate must decode as explicit null")
	}
	if is.StartDate == nil || is.StartDate.String() != "2026-12-01" {
		t.Fatalf("startDate = %v", is.StartDate)
	}
}

func TestIssuePatchDistinguishesNullFromAbsent(t *testing.T) {
	p := roundTrip[IssuePatch](t, "issue-patch.json")
	if p.DueDate == nil || !p.DueDate.Value.IsNull() {
		t.Fatal("dueDate wrapper with null value expected")
	}
	if p.ParentId == nil || !p.ParentId.Value.IsNull() {
		t.Fatal("parentId wrapper with null value expected")
	}
	if p.Priority != nil {
		t.Fatal("absent priority must stay nil")
	}
}

func TestWorkflowFixtureRoundTrip(t *testing.T) {
	flow := roundTrip[Workflow](t, "workflow.json")
	if flow.Draft == nil || flow.Draft.Transitions[0].Validator.Kind != "and" {
		t.Fatal("missing workflow draft validator")
	}
}

func TestCommentFixtureRoundTrip(t *testing.T) {
	comment := roundTrip[IssueComment](t, "comment.json")
	if comment.Body == nil || len(comment.Body.Content) != 3 {
		t.Fatal("missing shared comment body")
	}
}

func TestSavedViewFixtureRoundTrip(t *testing.T) {
	view := roundTrip[SavedView](t, "saved-view.json")
	if view.CanEdit || view.Query == nil || view.Query.Filter == nil || view.Query.Filter.Kind != "and" {
		t.Fatal("missing saved view ownership or recursive filter")
	}
	if view.Display.Background == nil || *view.Display.Background != Dawn {
		t.Fatal("missing board background")
	}
}

func TestBoardColumnsFixtureRoundTrip(t *testing.T) {
	board := roundTrip[BoardColumns](t, "board-columns.json")
	if len(board.Columns) != 2 || !board.Columns[0].Mappings[0].Default || board.UnmappedCount != 2 {
		t.Fatal("missing board columns, defaults, or unmapped count")
	}
}

func TestReschedulePreviewFixtureRoundTrip(t *testing.T) {
	plan := roundTrip[ReschedulePreview](t, "reschedule-preview.json")
	if len(plan.Changes) != 2 || plan.Changes[1].StartDate != nil || plan.Changes[0].OldDueDate.String() != "2027-01-05" || plan.Conflicts[0].Reason != "other_project" {
		t.Fatal("missing reschedule changes, optional dates or conflict reason")
	}
}

func TestDashboardDataFixtureRoundTrip(t *testing.T) {
	data := roundTrip[DashboardData](t, "dashboard-data.json")
	w := data.Widgets
	if len(w) != 6 || w[5].Status != DashboardWidgetDataStatusError || *w[5].Reason != InvalidFilter || w[0].Status != DashboardWidgetDataStatusForbidden || w[0].List != nil || (*w[1].Count.Groups)[0].Count != 2 ||
		!w[2].List.FilterRedacted || w[3].Calendar.To.String() != "2027-01-10" || w[4].MyWork.UnreadNotifications != 2 {
		t.Fatal("missing dashboard widget status, count groups, list flags, calendar or my work")
	}
}

func TestPushTokenFixtureRoundTrip(t *testing.T) {
	in := roundTrip[PushTokenInput](t, "push-token.json")
	if in.Environment != Sandbox || in.Topic != "app.schoty.ios" || len(in.Token) != 64 {
		t.Fatalf("push token: %+v", in)
	}
}

func TestPublicBoardFixtureRoundTrip(t *testing.T) {
	board := roundTrip[PublicBoard](t, "public-board.json")
	if board.Layout != PublicationLayoutBoard || len(board.Issues) != 2 || board.Issues[0].Status.Category != "active" ||
		board.Issues[1].DueDate != nil || len(*board.Issues[1].Labels) != 0 || board.Issues[0].StartDate != nil {
		t.Fatalf("public board: %+v", board)
	}
}
