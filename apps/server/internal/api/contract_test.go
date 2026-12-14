package api

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/google/jsonschema-go/jsonschema"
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
	if is.Checklist == nil || is.Checklist.Total != 1 || is.Checklist.Done != 1 {
		t.Fatalf("checklist = %v", is.Checklist)
	}
	if is.Blocked == nil || !*is.Blocked {
		t.Fatal("missing blocked flag")
	}
}

func TestReferencedByFixtureRoundTrip(t *testing.T) {
	page := roundTrip[IssueBacklinkPage](t, "referenced-by.json")
	if len(page.Items) != 2 || page.NextCursor == nil {
		t.Fatal("missing items or cursor")
	}
	comment, description := page.Items[0], page.Items[1]
	if comment.Source != IssueBacklinkSourceComment || comment.CommentId == nil || comment.StatusCategory == nil || *comment.StatusCategory != StatusCategoryActive ||
		description.Source != IssueBacklinkSourceDescription || description.CommentId != nil || description.StatusName != nil || !description.Source.Valid() {
		t.Fatalf("unexpected backlinks %+v", page.Items)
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
	if comment.Body == nil || len(comment.Body.Content) != 3 || comment.AuthorName == nil || *comment.AuthorName != "Sam" {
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
	if view.Display.Grouping != ViewDisplayGroupingField || view.Display.GroupFieldId == nil || view.Display.GroupFieldId.String() != "00000000-0000-7000-8000-000000000005" {
		t.Fatal("missing grouping by field")
	}
	if view.Display.CardFields == nil || len(*view.Display.CardFields) != 2 || (*view.Display.CardFields)[1] != ViewDisplayCardFieldsBlocked {
		t.Fatal("missing card fields")
	}
}

func TestSavedViewBackgroundImageFixtureRoundTrip(t *testing.T) {
	view := roundTrip[SavedView](t, "saved-view-background-image.json")
	if view.Display.Background != nil || view.Display.BackgroundImage == nil || view.Display.BackgroundImage.String() != "00000000-0000-7000-8000-000000000006" {
		t.Fatal("missing background image id")
	}
}

func TestPreferencesFixtureRoundTrip(t *testing.T) {
	prefs := roundTrip[UserPreferences](t, "preferences.json")
	if prefs.Accent != Graphite || !prefs.Accent.Valid() || Accent("magenta").Valid() {
		t.Fatal("accent enum not decoded")
	}
	if zone, err := prefs.TimeZone.Get(); err != nil || zone != "Europe/Berlin" {
		t.Fatalf("time zone not decoded: %q %v", zone, err)
	}
}

func TestAssignableUsersFixtureRoundTrip(t *testing.T) {
	page := roundTrip[AssignableUserPage](t, "assignable-users.json")
	if len(page.Items) != 2 || page.Items[1].DisplayName != "Kim Ode" || page.NextCursor == nil {
		t.Fatal("missing assignable users or cursor")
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
	if board.Layout != PublicationLayoutBoard || board.WorkspaceName != "Acme" || len(board.Issues) != 2 || board.Issues[0].Status.Category != "active" ||
		board.Issues[1].DueDate != nil || len(*board.Issues[1].Labels) != 0 || board.Issues[0].StartDate != nil {
		t.Fatalf("public board: %+v", board)
	}
}

// The plugin manifest JSON Schema accepts the valid fixtures and rejects every invalid
// one it can express (the rest are marked serverOnly and checked by internal/plugin).
func TestPluginManifestSchema(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/plugin-manifest.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	var schema jsonschema.Schema
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	resolved, err := schema.Resolve(nil)
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Valid []struct {
			Name     string
			Manifest any
		}
		Invalid []struct {
			Name       string
			ServerOnly bool
			Manifest   any
		}
	}
	raw, err = os.ReadFile("../../../../packages/api-contract/fixtures/plugin-manifests.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases.Valid {
		if err := resolved.Validate(c.Manifest); err != nil {
			t.Errorf("%s: %v", c.Name, err)
		}
		// Normalized manifests are what the API returns as PluginManifest.
		var m PluginManifest
		b, _ := json.Marshal(c.Manifest)
		if err := json.Unmarshal(b, &m); err != nil || m.Id == "" {
			t.Errorf("%s: %v", c.Name, err)
		}
	}
	for _, c := range cases.Invalid {
		if err := resolved.Validate(c.Manifest); (err == nil) != c.ServerOnly {
			t.Errorf("%s: schema error %v, serverOnly %v", c.Name, err, c.ServerOnly)
		}
	}
}

func TestPluginSelfFixtureRoundTrip(t *testing.T) {
	self := roundTrip[PluginSelf](t, "plugin-self.json")
	if self.Manifest.ConfigSchema.Properties["tone"].Enum == nil || self.Grant != PluginGrantContributor || self.Config["enabled"] != true {
		t.Fatalf("%+v", self)
	}
}
