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
	issueRequest(t, reader, 422, "POST", workspace+"/issues/query?hideClosedAfterDays=366", query, "", "")
}
