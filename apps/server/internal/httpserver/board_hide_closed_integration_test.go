//go:build integration

package httpserver_test

import (
	"slices"
	"testing"
)

// ADR 0112 (A17-12): a board's hideClosedAfterDays leaves Done and Canceled issues that entered
// their status more than that many days ago out of its cards and counts; issues/query takes the
// same option for a board filtered in the client.
func TestBoardHideClosedAfterDays(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "delivery", "DEL", "Delivery")
	grantFixture(t, owner, project, readerID, "viewer")
	move := func(path, status, key string) fieldObject {
		t.Helper()
		row, _ := issueRequest(t, owner, 200, "POST", path+"/transition", fieldObject{"toStatus": status}, `"1"`, key)
		return row
	}
	old, oldPath := createGraphIssue(t, owner, workspace, project, "Shipped-old", nil)
	recent, recentPath := createGraphIssue(t, owner, workspace, project, "Shipped-recent", nil)
	dropped, droppedPath := createGraphIssue(t, owner, workspace, project, "Dropped-old", nil)
	open, openPath := createGraphIssue(t, owner, workspace, project, "Open-old", nil)
	move(oldPath, "done", "old")
	move(recentPath, "done", "recent")
	move(droppedPath, "canceled", "dropped")
	move(openPath, "todo", "open")
	// Backdate: two closed 40 days ago; the open one also changed status 40 days ago but is not closed.
	for _, id := range []any{old["id"], dropped["id"], open["id"]} {
		if _, err := d.Owner.Exec(t.Context(), `UPDATE issue_status_changes SET changed_at = now() - interval '40 days' WHERE issue_id = $1`, id); err != nil {
			t.Fatal(err)
		}
	}

	board := defaultBoard(t, owner, workspace, project)
	path := workspace + "/views/" + board["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "GET", path+"/columns", nil, "", "")
	column := map[string]string{}
	for _, c := range columns["columns"].([]any) {
		column[c.(map[string]any)["name"].(string)] = c.(map[string]any)["id"].(string)
	}
	cards := func(name string) []string { return itemIDs(boardCards(t, reader, path, column[name])) }
	if done := cards("Done"); len(done) != 2 {
		t.Fatalf("without the option Done shows both: %v", done)
	}

	input := viewInput(board)
	display := fieldObject{}
	for k, v := range board["display"].(map[string]any) {
		display[k] = v
	}
	input["display"] = display
	for _, bad := range []int{0, 366} {
		display["hideClosedAfterDays"] = bad
		if p, _ := issueRequest(t, owner, 422, "PUT", path, input, `"1"`, ""); p["code"] != "invalid_saved_view" {
			t.Fatalf("hideClosedAfterDays %d: %v", bad, p)
		}
	}
	display["hideClosedAfterDays"] = 30
	saved, _ := issueRequest(t, owner, 200, "PUT", path, input, `"1"`, "")
	if saved["display"].(map[string]any)["hideClosedAfterDays"] != float64(30) {
		t.Fatalf("stored display: %v", saved["display"])
	}
	if done := cards("Done"); !slices.Equal(done, []string{recent["id"].(string)}) {
		t.Fatalf("Done with the option: %v", done)
	}
	if canceled := boardCards(t, reader, path, column["Canceled"]); len(itemIDs(canceled)) != 0 || canceled["total"] != float64(0) {
		t.Fatalf("Canceled with the option: %v", canceled)
	}
	if todo := cards("To do"); !slices.Equal(todo, []string{open["id"].(string)}) {
		t.Fatalf("an old open issue stays: %v", todo)
	}

	// Reopening an old issue shows it again; closing it again starts its days anew.
	issueRequest(t, owner, 200, "POST", oldPath+"/transition", fieldObject{"toStatus": "todo"}, `"2"`, "reopen")
	issueRequest(t, owner, 200, "POST", oldPath+"/transition", fieldObject{"toStatus": "done"}, `"3"`, "reclose")
	if done := cards("Done"); len(done) != 2 {
		t.Fatalf("a re-closed issue is recent: %v", done)
	}

	// issues/query applies the option only when asked, within 1–365.
	query := fieldObject{"filter": fieldObject{"kind": "status-category", "value": "canceled"}}
	all, _ := issueRequest(t, reader, 200, "POST", workspace+"/issues/query", query, "", "")
	hidden, _ := issueRequest(t, reader, 200, "POST", workspace+"/issues/query?hideClosedAfterDays=30", query, "", "")
	if !slices.Equal(itemIDs(all), []string{dropped["id"].(string)}) || len(itemIDs(hidden)) != 0 || hidden["total"] != float64(0) {
		t.Fatalf("issues/query: all %v, hidden %v", itemIDs(all), itemIDs(hidden))
	}
	// An explicit value outside 1–365, 0 included, is refused under the parameter's own name (A06-2).
	for _, bad := range []string{"0", "-1", "366"} {
		if p, _ := issueRequest(t, reader, 422, "POST", workspace+"/issues/query?hideClosedAfterDays="+bad, query, "", ""); p["code"] != "invalid_hide_closed_after_days" {
			t.Fatalf("hideClosedAfterDays=%s: %v", bad, p)
		}
	}
}

// ADR 0119 (A17-7): hideReleased leaves Done and Canceled issues of a released milestone off the
// board at once; open issues of that milestone and closed issues of an open milestone stay.
func TestBoardHideReleased(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "shipping", "SHP", "Shipping")
	grantFixture(t, owner, project, readerID, "viewer")
	list := project + "/milestones"
	released, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "2.2"}, "", "")
	next, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "2.3"}, "", "")
	move := func(path, status, key string) {
		t.Helper()
		issueRequest(t, owner, 200, "POST", path+"/transition", fieldObject{"toStatus": status}, `"1"`, key)
	}
	shipped, shippedPath := createGraphIssue(t, owner, workspace, project, "Shipped", fieldObject{"milestoneId": released["id"]})
	dropped, droppedPath := createGraphIssue(t, owner, workspace, project, "Dropped", fieldObject{"milestoneId": released["id"]})
	left, leftPath := createGraphIssue(t, owner, workspace, project, "Leftover", fieldObject{"milestoneId": released["id"]})
	pending, pendingPath := createGraphIssue(t, owner, workspace, project, "Done-2.3", fieldObject{"milestoneId": next["id"]})
	loose, loosePath := createGraphIssue(t, owner, workspace, project, "Loose", nil)
	move(shippedPath, "done", "shipped")
	move(droppedPath, "canceled", "dropped")
	move(leftPath, "todo", "left")
	move(pendingPath, "done", "pending")
	move(loosePath, "done", "loose")
	issueRequest(t, owner, 200, "POST", list+"/"+released["id"].(string)+"/release", fieldObject{"releaseName": "v2.2.0"}, `"1"`, "")

	board := defaultBoard(t, owner, workspace, project)
	path := workspace + "/views/" + board["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "GET", path+"/columns", nil, "", "")
	column := map[string]string{}
	for _, c := range columns["columns"].([]any) {
		column[c.(map[string]any)["name"].(string)] = c.(map[string]any)["id"].(string)
	}
	cards := func(name string) []string {
		ids := itemIDs(boardCards(t, reader, path, column[name]))
		slices.Sort(ids)
		return ids
	}
	sorted := func(ids ...any) []string {
		out := []string{}
		for _, id := range ids {
			out = append(out, id.(string))
		}
		slices.Sort(out)
		return out
	}
	if done := cards("Done"); !slices.Equal(done, sorted(shipped["id"], pending["id"], loose["id"])) {
		t.Fatalf("without the option Done shows all three: %v", done)
	}

	input := viewInput(board)
	display := fieldObject{}
	for k, v := range board["display"].(map[string]any) {
		display[k] = v
	}
	display["hideReleased"] = true
	input["display"] = display
	saved, _ := issueRequest(t, owner, 200, "PUT", path, input, `"1"`, "")
	if saved["display"].(map[string]any)["hideReleased"] != true {
		t.Fatalf("stored display: %v", saved["display"])
	}
	if done := cards("Done"); !slices.Equal(done, sorted(pending["id"], loose["id"])) {
		t.Fatalf("Done with hideReleased: %v", done)
	}
	if canceled := boardCards(t, reader, path, column["Canceled"]); len(itemIDs(canceled)) != 0 || canceled["total"] != float64(0) {
		t.Fatalf("Canceled with hideReleased: %v", canceled)
	}
	if todo := cards("To do"); !slices.Equal(todo, sorted(left["id"])) {
		t.Fatalf("an open issue of the released milestone stays: %v", todo)
	}

	// issues/query applies it only when asked.
	query := fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(project)}}
	all, _ := issueRequest(t, reader, 200, "POST", workspace+"/issues/query", query, "", "")
	hidden, _ := issueRequest(t, reader, 200, "POST", workspace+"/issues/query?hideReleased=true", query, "", "")
	if len(itemIDs(all)) != 5 || hidden["total"] != float64(3) || slices.Contains(itemIDs(hidden), shipped["id"].(string)) || slices.Contains(itemIDs(hidden), dropped["id"].(string)) {
		t.Fatalf("issues/query: all %v, hidden %v", itemIDs(all), itemIDs(hidden))
	}
}
