//go:build integration

package httpserver_test

import (
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
)

const (
	defaultPlan     = "00000000-0000-4000-8000-000000000001"
	defaultStart    = "00000000-0000-4000-8000-000000000002"
	defaultComplete = "00000000-0000-4000-8000-000000000003"
)

// defaultBoard returns the project's default board from the caller's view list.
func defaultBoard(t *testing.T, c *client, workspace, project string) fieldObject {
	t.Helper()
	views, _ := issueRequest(t, c, 200, "GET", workspace+"/views?limit=100", nil, "", "")
	var found []fieldObject
	for _, item := range views["items"].([]any) {
		if view := item.(map[string]any); view["projectDefault"] == true && view["scopeId"] == leafID(project) {
			found = append(found, view)
		}
	}
	if len(found) != 1 {
		t.Fatalf("project %s has %d default boards", project, len(found))
	}
	return found[0]
}

func transition(t *testing.T, c *client, path string, ids ...string) {
	t.Helper()
	for _, id := range ids {
		issueRequest(t, c, 200, "POST", path+"/transition", fieldObject{"transitionId": id}, issueTag(t, c, path), leafID(path)+id[len(id)-2:])
	}
}

func viewInput(view fieldObject) fieldObject {
	return fieldObject{"name": view["name"], "scope": view["scope"], "scopeId": view["scopeId"], "query": view["query"], "display": view["display"]}
}

// ADR 0083: every project gets a default board in its creation transaction; it cannot be
// deleted while it is the project's only board, and it stays a board of its project.
func TestProjectDefaultBoard(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	stranger, _ := registerWorkspaceMember(t, owner, workspace, "stranger@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "delivery", "DEL", "Delivery")
	var sameTransaction bool
	if err := d.Owner.QueryRow(t.Context(), `SELECT p.xmin::text = v.xmin::text FROM projects p
		JOIN saved_views v ON v.project_id = p.id AND v.project_default WHERE p.id = $1`, leafID(project)).Scan(&sameTransaction); err != nil || !sameTransaction {
		t.Fatalf("default board not written in the project's transaction: %v %v", sameTransaction, err)
	}
	grantFixture(t, owner, project, readerID, "viewer")
	board := defaultBoard(t, owner, workspace, project)
	path := workspace + "/views/" + board["id"].(string)
	if board["name"] != "Board" || board["scope"] != "project" || board["canEdit"] != true || board["display"].(map[string]any)["layout"] != "board" {
		t.Fatalf("unexpected default board: %v", board)
	}
	columns, _ := issueRequest(t, owner, 200, "GET", path+"/columns", nil, "", "")
	var names []string
	for i, item := range columns["columns"].([]any) {
		column := item.(map[string]any)
		names = append(names, column["name"].(string))
		mappings := column["mappings"].([]any)
		var types []string
		for _, m := range mappings {
			mapping := m.(map[string]any)
			if mapping["status"] != []string{"todo", "active", "done", "canceled"}[i] || mapping["default"] != true {
				t.Fatalf("column %s maps %v", column["name"], mapping)
			}
			types = append(types, mapping["type"].(string))
		}
		slices.Sort(types)
		if !slices.Equal(types, []string{"bug", "epic", "story", "task"}) {
			t.Fatalf("column %s maps types %v", column["name"], types)
		}
	}
	if !slices.Equal(names, []string{"To do", "In progress", "Done", "Canceled"}) || columns["unmappedCount"] != float64(0) {
		t.Fatalf("default columns %v, unmapped %v", names, columns["unmappedCount"])
	}

	// Readers of the project see it but cannot change it; others in the workspace do not see it.
	if seen := defaultBoard(t, reader, workspace, project); seen["canEdit"] != false {
		t.Fatal("a viewer may edit the default board")
	}
	issueRequest(t, reader, 403, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, stranger, 404, "GET", path, nil, "", "")
	issueRequest(t, stranger, 404, "DELETE", path, nil, `"1"`, "")

	// The only board cannot be deleted, moved out of the project or turned into a list.
	if problem, _ := issueRequest(t, owner, 409, "DELETE", path, nil, `"1"`, ""); problem["code"] != "default_board" {
		t.Fatalf("deleting the only board: %v", problem)
	}
	personal := viewInput(board)
	personal["scope"], personal["scopeId"] = "personal", nil
	issueRequest(t, owner, 409, "PUT", path, personal, `"1"`, "")
	list := viewInput(board)
	list["display"] = fieldObject{"layout": "list", "grouping": "none", "columns": []string{}}
	issueRequest(t, owner, 409, "PUT", path, list, `"1"`, "")
	renamed := viewInput(board)
	renamed["name"] = "Delivery board"
	if row, _ := issueRequest(t, owner, 200, "PUT", path, renamed, `"1"`, ""); row["projectDefault"] != true || row["name"] != "Delivery board" {
		t.Fatalf("renamed default board: %v", row)
	}

	// With another board shared with the project, deleting the default makes that one the default.
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Triage", "scope": "project", "scopeId": leafID(project),
		"query": fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(project)}}}, "", "triage")
	if other["projectDefault"] != false {
		t.Fatal("a new board became the default")
	}
	issueRequest(t, owner, 204, "DELETE", path, nil, `"2"`, "")
	if next := defaultBoard(t, owner, workspace, project); next["id"] != other["id"] || next["version"] != float64(2) {
		t.Fatalf("default after delete: %v", next)
	}
	issueRequest(t, owner, 409, "DELETE", workspace+"/views/"+other["id"].(string), nil, `"2"`, "")
}

// ADR 0083: the backlog lists backlog-category issues in rank; reordering and Move to board
// go through the board rules, with authorization and invalid transitions refused.
func TestBacklogReorderAndMoveToBoard(t *testing.T) {
	t.Parallel()
	_, owner, workspace, foreign, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	stranger, _ := registerWorkspaceMember(t, owner, workspace, "stranger@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, foreign, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "delivery", "DEL", "Delivery")
	grantFixture(t, owner, project, writerID, "contributor")
	grantFixture(t, owner, project, readerID, "viewer")
	backlog := project + "/backlog"

	a, aPath := createGraphIssue(t, owner, workspace, project, "Alpha", nil)
	b, bPath := createGraphIssue(t, owner, workspace, project, "Beta", nil)
	c, cPath := createGraphIssue(t, owner, workspace, project, "Gamma", nil)
	planned, plannedPath := createGraphIssue(t, owner, workspace, project, "Planned", nil)
	transition(t, owner, plannedPath, defaultPlan)
	ids := func(c *client) []string {
		t.Helper()
		page, _ := issueRequest(t, c, 200, "GET", backlog, nil, "", "")
		return itemIDs(page)
	}
	id := func(issue fieldObject) string { return issue["id"].(string) }
	if got := ids(reader); !slices.Equal(got, []string{id(a), id(b), id(c)}) {
		t.Fatalf("backlog %v", got)
	}

	issueRequest(t, writer, 200, "POST", backlog+"/reorder", fieldObject{"issueId": id(c), "nextId": id(a)}, issueTag(t, writer, cPath), "c-first")
	issueRequest(t, writer, 200, "POST", backlog+"/reorder", fieldObject{"issueId": id(b), "previousId": id(c), "nextId": id(a)}, issueTag(t, writer, bPath), "b-second")
	if got := ids(reader); !slices.Equal(got, []string{id(c), id(b), id(a)}) {
		t.Fatalf("reordered backlog %v", got)
	}
	// Replaying a request returns its result without moving anything again.
	issueRequest(t, writer, 200, "POST", backlog+"/reorder", fieldObject{"issueId": id(b), "previousId": id(c), "nextId": id(a)}, issueTag(t, writer, bPath), "b-second")

	// Neighbors and issues outside the backlog, and people who may not edit, are refused.
	if problem, _ := issueRequest(t, writer, 409, "POST", backlog+"/reorder", fieldObject{"issueId": id(a), "nextId": id(planned)}, issueTag(t, writer, aPath), "stale"); problem["code"] != "stale_board" {
		t.Fatalf("neighbor outside the backlog: %v", problem)
	}
	issueRequest(t, writer, 404, "POST", backlog+"/reorder", fieldObject{"issueId": id(planned)}, issueTag(t, writer, plannedPath), "planned")
	issueRequest(t, reader, 403, "POST", backlog+"/reorder", fieldObject{"issueId": id(a)}, issueTag(t, reader, aPath), "reader")
	issueRequest(t, reader, 403, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, issueTag(t, reader, aPath), "reader")
	issueRequest(t, stranger, 404, "GET", backlog, nil, "", "")
	issueRequest(t, stranger, 404, "POST", backlog+"/reorder", fieldObject{"issueId": id(a)}, `"1"`, "stranger")
	issueRequest(t, stranger, 404, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, `"1"`, "stranger")
	issueRequest(t, outsider, 404, "GET", backlog, nil, "", "")
	issueRequest(t, writer, 428, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, "", "no-tag")
	_, bot := agentToken(t, owner, workspace, "Planner", []string{"issues:read", "issues:write"}, project)
	issueRequest(t, bot, 403, "GET", backlog, nil, "", "")
	issueRequest(t, bot, 403, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, `"1"`, "bot")

	// Move to board plans the issue into the first To do column, after its ranked cards.
	board := defaultBoard(t, owner, workspace, project)
	boardPath := workspace + "/views/" + board["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "GET", boardPath+"/columns", nil, "", "")
	todo := columns["columns"].([]any)[0].(map[string]any)["id"].(string)
	moved, res := issueRequest(t, writer, 200, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, issueTag(t, writer, aPath), "a-board")
	if moved["columnId"] != todo || moved["issue"].(map[string]any)["status"] != "todo" || res.Header.Get("ETag") != `"2"` {
		t.Fatalf("move to board: %v %s", moved, res.Header.Get("ETag"))
	}
	if again, _ := issueRequest(t, writer, 200, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, `"1"`, "a-board"); again["columnId"] != todo {
		t.Fatalf("replayed move: %v", again)
	}
	if got := ids(reader); !slices.Equal(got, []string{id(c), id(b)}) {
		t.Fatalf("backlog after the move %v", got)
	}
	if cards := boardCards(t, reader, boardPath, todo); !slices.Equal(itemIDs(cards), []string{id(a), id(planned)}) {
		t.Fatalf("To do cards %v", itemIDs(cards))
	}
	issueRequest(t, writer, 404, "POST", backlog+"/move-to-board", fieldObject{"issueId": id(a)}, issueTag(t, writer, aPath), "a-again")

	// A workflow without a transition from the backlog into its todo status refuses the move.
	statuses := []fieldObject{workflowStatus("idea", "backlog"), workflowStatus("ready", "todo"), workflowStatus("doing", "active"), workflowStatus("shipped", "done")}
	edges := []fieldObject{{"id": boardStartDoing, "name": "Start", "from": "idea", "to": "doing"},
		{"id": boardFinishDoing, "name": "Ship", "from": "doing", "to": "shipped"}, {"id": boardStartReview, "name": "Ready", "from": "ready", "to": "doing"}}
	strict := createProjectFixture(t, owner, workspace, "strict", "STR", "Strict")
	flow := draftWorkflow(t, owner, workspace, workflowBody("idea", statuses, edges))
	publishWorkflow(t, owner, flow, `"1"`, "strict", nil)
	// Without open transitions (ADR 0093) only the defined transitions move issues.
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"2"`, "")
	bindWorkflow(t, owner, strict, flow, 1)
	idea, ideaPath := createGraphIssue(t, owner, workspace, strict, "Idea", nil)
	// Binding the workflow mapped its todo status into the default board's To do column.
	strictBoard := workspace + "/views/" + defaultBoard(t, owner, workspace, strict)["id"].(string)
	strictColumns, _ := issueRequest(t, owner, 200, "GET", strictBoard+"/columns", nil, "", "")
	if first := strictColumns["columns"].([]any)[0].(map[string]any); !slices.ContainsFunc(first["mappings"].([]any), func(m any) bool {
		return m.(map[string]any)["type"] == "task" && m.(map[string]any)["status"] == "ready"
	}) {
		t.Fatalf("To do column after binding: %v", first)
	}
	if problem, _ := issueRequest(t, owner, 422, "POST", strict+"/backlog/move-to-board", fieldObject{"issueId": id(idea)}, issueTag(t, owner, ideaPath), "invalid"); problem["code"] != "transition_unavailable" {
		t.Fatalf("move without a valid transition: %v", problem)
	}
	if row, _ := issueRequest(t, owner, 200, "GET", ideaPath, nil, "", ""); row["status"] != "idea" || row["version"] != float64(1) {
		t.Fatalf("a refused move changed the issue: %v", row)
	}
	// Without a column for a todo status of the type, the move is refused too.
	issueRequest(t, owner, 200, "PUT", strictBoard+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Doing", boardMapping(strict, "doing", true)), boardColumn(nil, "Shipped", boardMapping(strict, "shipped", true)),
	}}, issueTag(t, owner, strictBoard), "")
	if problem, _ := issueRequest(t, owner, 409, "POST", strict+"/backlog/move-to-board", fieldObject{"issueId": id(idea)}, issueTag(t, owner, ideaPath), "no-column"); problem["code"] != "board_column_missing" {
		t.Fatalf("board without a todo column for the type: %v", problem)
	}
}

// ADR 0083: childCounts only when asked, counting live direct children in the done
// category; the epic and status-category filters.
func TestChildCountsAndEpicFilter(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "delivery", "DEL", "Delivery")
	hidden := createProjectFixture(t, owner, workspace, "hidden", "HID", "Hidden")
	grantFixture(t, owner, project, readerID, "viewer")

	epic, _ := createGraphIssue(t, owner, workspace, project, "Launch", fieldObject{"type": "epic"})
	under := fieldObject{"parentId": epic["id"], "type": "task"}
	open, _ := createGraphIssue(t, owner, workspace, project, "Open-child", under)
	done, donePath := createGraphIssue(t, owner, workspace, project, "Done-child", under)
	transition(t, owner, donePath, defaultPlan, defaultStart, defaultComplete)
	_, trashedPath := createGraphIssue(t, owner, workspace, project, "Trashed-child", under)
	issueRequest(t, owner, 204, "DELETE", trashedPath, nil, `"1"`, "trash")
	grandchild, _ := createGraphIssue(t, owner, workspace, project, "Grandchild", fieldObject{"parentId": open["id"], "type": "task"})
	plain, _ := createGraphIssue(t, owner, workspace, project, "Unrelated", nil)
	hiddenEpic, _ := createGraphIssue(t, owner, workspace, hidden, "Secret", fieldObject{"type": "epic"})

	epics := fieldObject{"filter": fieldObject{"kind": "and", "children": []fieldObject{
		{"kind": "project", "id": leafID(project)}, {"kind": "type", "value": "epic"}}}}
	page, _ := issueRequest(t, reader, 200, "POST", workspace+"/issues/query", epics, "", "")
	if items := page["items"].([]any); len(items) != 1 || items[0].(map[string]any)["childCounts"] != nil {
		t.Fatalf("childCounts sent unasked: %v", page)
	}
	page, _ = issueRequest(t, reader, 200, "POST", workspace+"/issues/query?childCounts=true", epics, "", "")
	if counts := page["items"].([]any)[0].(map[string]any)["childCounts"]; counts.(map[string]any)["total"] != float64(2) || counts.(map[string]any)["done"] != float64(1) {
		t.Fatalf("epic childCounts %v", counts)
	}
	page, _ = issueRequest(t, reader, 200, "POST", workspace+"/issues/query?childCounts=true",
		fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(project)}}, "", "")
	for _, item := range page["items"].([]any) {
		issue := item.(map[string]any)
		want := map[string]any{"total": float64(0), "done": float64(0)}
		if issue["id"] == epic["id"] {
			want = map[string]any{"total": float64(2), "done": float64(1)}
		} else if issue["id"] == open["id"] {
			want = map[string]any{"total": float64(1), "done": float64(0)}
		}
		if counts := issue["childCounts"].(map[string]any); counts["total"] != want["total"] || counts["done"] != want["done"] {
			t.Fatalf("%s childCounts %v, want %v", issue["title"], counts, want)
		}
	}

	query := func(c *client, want int, filter fieldObject) []string {
		t.Helper()
		page, _ := issueRequest(t, c, want, "POST", workspace+"/issues/query", fieldObject{"filter": filter}, "", "")
		if want != 200 {
			return nil
		}
		ids := itemIDs(page)
		slices.Sort(ids)
		return ids
	}
	sorted := func(issues ...fieldObject) []string {
		var ids []string
		for _, issue := range issues {
			ids = append(ids, issue["id"].(string))
		}
		slices.Sort(ids)
		return ids
	}
	if got := query(reader, 200, fieldObject{"kind": "epic", "id": epic["id"]}); !slices.Equal(got, sorted(open, done, grandchild)) {
		t.Fatalf("epic filter %v", got)
	}
	if got := query(reader, 200, fieldObject{"kind": "status-category", "value": "done"}); !slices.Equal(got, sorted(done)) {
		t.Fatalf("status-category filter %v", got)
	}
	query(reader, 422, fieldObject{"kind": "status-category", "value": "finished"})
	query(reader, 422, fieldObject{"kind": "epic", "id": plain["id"]})
	query(reader, 422, fieldObject{"kind": "epic", "id": hiddenEpic["id"]})
	query(owner, 200, fieldObject{"kind": "epic", "id": hiddenEpic["id"]})

	backlog, _ := issueRequest(t, reader, 200, "GET", project+"/backlog?epic="+epic["id"].(string), nil, "", "")
	if got := itemIDs(backlog); !slices.Equal(got, []string{open["id"].(string), grandchild["id"].(string)}) {
		t.Fatalf("backlog of the epic %v", got)
	}
	issueRequest(t, reader, 422, "GET", project+"/backlog?epic="+hiddenEpic["id"].(string), nil, "", "")
}

// ADR 0164: the status-category filter, tested as hashed sets, matches schoty_status_category
// row by row, NULL included: an issue whose status its workflow lacks is in no category, so
// neither a category nor its negation selects it.
func TestStatusCategoryFilterMatchesFunction(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "cats", "CAT", "Categories")
	var issues []fieldObject
	for _, title := range []string{"Backlog-one", "Started-one", "Done-one", "Orphan-one"} {
		issue, path := createGraphIssue(t, owner, workspace, project, title, nil)
		switch title {
		case "Started-one":
			transition(t, owner, path, defaultPlan, defaultStart)
		case "Done-one":
			transition(t, owner, path, defaultPlan, defaultStart, defaultComplete)
		}
		issues = append(issues, issue)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE issues SET status = 'not-in-workflow' WHERE id = $1`, issues[3]["id"]); err != nil {
		t.Fatal(err)
	}
	category := func(value string) fieldObject { return fieldObject{"kind": "status-category", "value": value} }
	not := func(child fieldObject) fieldObject {
		return fieldObject{"kind": "not", "children": []fieldObject{child}}
	}
	cases := []struct {
		filter fieldObject
		sql    string // the same filter with the SQL function, as before ADR 0164
	}{
		{category("done"), "c = 'done'"},
		{category("backlog"), "c = 'backlog'"},
		{not(category("done")), "NOT (c = 'done')"},
		{fieldObject{"kind": "or", "children": []fieldObject{category("active"), not(category("backlog"))}}, "c = 'active' OR NOT (c = 'backlog')"},
		{fieldObject{"kind": "and", "children": []fieldObject{not(category("todo")), not(category("canceled"))}}, "NOT (c = 'todo') AND NOT (c = 'canceled')"},
	}
	for _, tc := range cases {
		page, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/query", fieldObject{"filter": fieldObject{"kind": "and",
			"children": []fieldObject{{"kind": "project", "id": leafID(project)}, tc.filter}}}, "", "")
		got := itemIDs(page)
		slices.Sort(got)
		rows, err := d.Owner.Query(t.Context(), `SELECT id::text FROM (SELECT id, schoty_status_category(workspace_id, project_id, type_key, status) AS c
			FROM issues WHERE project_id = $1 AND deleted_at IS NULL) i WHERE (`+tc.sql+`) IS TRUE ORDER BY id::text`, leafID(project))
		if err != nil {
			t.Fatal(err)
		}
		want, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("%s: got %v, want %v", tc.sql, got, want)
		}
		if slices.Contains(got, issues[3]["id"].(string)) {
			t.Fatalf("%s selected the issue whose status has no category", tc.sql)
		}
	}
}
