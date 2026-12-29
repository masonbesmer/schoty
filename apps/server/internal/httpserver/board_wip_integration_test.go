//go:build integration

package httpserver_test

import (
	"testing"

	"schoty/internal/httpserver"
)

// A board column's work-in-progress limit (ADR 0209): saved with the columns by those who may edit them, read by everyone
// who reads the board, and advisory: a move into a full column is made and its answer says the column is over its limit.
func TestBoardColumnWIPLimits(t *testing.T) {
	t.Parallel()
	_, owner, a, b, _ := bootServer(t, httpserver.Deps{})
	reader, readerID := registerWorkspaceMember(t, owner, a, "reader@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "flow", "FLW", "Flow")
	grantFixture(t, owner, project, readerID, "viewer")
	view, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Flow board", "scope": "project", "scopeId": leafID(project),
		"query": fieldObject{}}, "", "wip-board")
	board := a + "/views/" + view["id"].(string)

	// Out of range, or not a whole number: refused, nothing saved.
	for _, limit := range []any{0, -1, 1000, 2.5, "3"} {
		want := 422
		if _, number := limit.(int); !number {
			want = 400
		}
		issueRequest(t, owner, want, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
			{"name": "Ready", "mappings": []fieldObject{boardMapping(project, "todo", false)}, "wipLimit": limit}}}, `"1"`, "")
	}
	// A viewer of the project cannot set it; someone of another workspace cannot even see the board.
	body := fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Backlog", boardMapping(project, "backlog", false)),
		{"name": "Ready", "mappings": []fieldObject{boardMapping(project, "todo", false)}, "wipLimit": 1},
		{"name": "Doing", "mappings": []fieldObject{boardMapping(project, "active", true)}, "wipLimit": nil},
	}}
	issueRequest(t, reader, 403, "PUT", board+"/columns", body, `"1"`, "")
	issueRequest(t, outsider, 404, "PUT", board+"/columns", body, `"1"`, "")
	issueRequest(t, outsider, 404, "GET", board+"/columns", nil, "", "")
	saved, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", body, `"1"`, "")
	ids := columnIDs(saved)
	limits := func(columns fieldObject) []any {
		var out []any
		for _, column := range columns["columns"].([]any) {
			out = append(out, column.(map[string]any)["wipLimit"])
		}
		return out
	}
	if got := limits(saved); got[0] != nil || got[1] != float64(1) || got[2] != nil {
		t.Fatalf("saved limits: %v", got)
	}
	// Everyone who reads the board reads the limit.
	read, _ := issueRequest(t, reader, 200, "GET", board+"/columns", nil, "", "")
	if got := limits(read); got[1] != float64(1) {
		t.Fatalf("limits the viewer reads: %v", got)
	}

	// Two cards into a column that holds one: both moves are made; the second answer says the column is over its limit.
	first, firstPath := createGraphIssue(t, owner, a, project, "First", nil)
	second, secondPath := createGraphIssue(t, owner, a, project, "Second", nil)
	moved, _ := issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": first["id"], "columnId": ids[1]}, issueTag(t, owner, firstPath), "wip-first")
	if moved["wipLimit"] != float64(1) || moved["columnCount"] != float64(1) {
		t.Fatalf("first move: limit %v, count %v", moved["wipLimit"], moved["columnCount"])
	}
	secondTag := issueTag(t, owner, secondPath)
	moved, _ = issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": second["id"], "columnId": ids[1]}, secondTag, "wip-second")
	if moved["wipLimit"] != float64(1) || moved["columnCount"] != float64(2) || moved["columnId"] != ids[1] {
		t.Fatalf("move into a full column: %v", moved)
	}
	if cards := boardCards(t, owner, board, ids[1]); cards["total"] != float64(2) {
		t.Fatalf("the full column holds %v cards", cards["total"])
	}
	// A repeat of the same move answers the same way.
	again, _ := issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": second["id"], "columnId": ids[1]}, secondTag, "wip-second")
	if again["wipLimit"] != float64(1) || again["columnCount"] != float64(2) {
		t.Fatalf("repeated move: %v", again)
	}
	// A column without a limit says nothing about one.
	done, _ := issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": first["id"], "columnId": ids[2]}, issueTag(t, owner, firstPath), "wip-doing")
	if _, ok := done["wipLimit"]; ok {
		t.Fatalf("a column without a limit: %v", done)
	}
	if _, ok := done["columnCount"]; ok {
		t.Fatalf("a column without a limit: %v", done)
	}

	// Columns saved without it lose it, as every column setting the editor leaves out.
	cleared, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(ids[0], "Backlog", boardMapping(project, "backlog", false)),
		boardColumn(ids[1], "Ready", boardMapping(project, "todo", false)),
		boardColumn(ids[2], "Doing", boardMapping(project, "active", true)),
	}}, `"2"`, "")
	if got := limits(cleared); got[1] != nil {
		t.Fatalf("limits after a save without them: %v", got)
	}
}
