//go:build integration

package httpserver_test

import (
	"slices"
	"strconv"
	"sync"
	"testing"
)

const (
	boardStartDoing  = "8f0c7e0e-79b8-4e5c-a3b3-0d8d6f0b1a01"
	boardStartReview = "8f0c7e0e-79b8-4e5c-a3b3-0d8d6f0b1a02"
	boardFinishDoing = "8f0c7e0e-79b8-4e5c-a3b3-0d8d6f0b1a03"
	boardFinishCheck = "8f0c7e0e-79b8-4e5c-a3b3-0d8d6f0b1a04"
)

func boardMapping(project, status string, isDefault bool) fieldObject {
	return fieldObject{"projectId": leafID(project), "type": "task", "status": status, "default": isDefault}
}

func boardColumn(id any, name string, mappings ...fieldObject) fieldObject {
	column := fieldObject{"name": name, "mappings": mappings}
	if id != nil {
		column["id"] = id
	}
	return column
}

func columnIDs(columns fieldObject) []string {
	var ids []string
	for _, column := range columns["columns"].([]any) {
		ids = append(ids, column.(map[string]any)["id"].(string))
	}
	return ids
}

func boardCards(t *testing.T, c *client, view, column string) fieldObject {
	t.Helper()
	path := view + "/cards"
	if column != "" {
		path += "?column=" + column
	}
	page, _ := issueRequest(t, c, 200, "GET", path, nil, "", "")
	return page
}

func issueTag(t *testing.T, c *client, path string) string {
	t.Helper()
	_, res := issueRequest(t, c, 200, "GET", path, nil, "", "")
	return res.Header.Get("ETag")
}

func TestBoardColumnsMovesAndRanks(t *testing.T) {
	_, owner, workspace, _, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	engineering := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	operations := createTeamFixture(t, owner, workspace, "operations", "Operations")
	putTeamFixture(t, owner, workspace, engineering, writerID, "member")
	alpha := createProjectFixture(t, owner, workspace, engineering, "alpha", "ALP", "Alpha")
	beta := createProjectFixture(t, owner, workspace, operations, "beta", "BET", "Beta")
	grantFixture(t, owner, alpha, "userId", readerID, "viewer")

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("doing", "active"),
		workflowStatus("review", "active"), workflowStatus("done", "done")}
	edges := []fieldObject{
		{"id": boardStartDoing, "name": "Start", "from": "backlog", "to": "doing"},
		{"id": boardStartReview, "name": "Send to review", "from": "backlog", "to": "review"},
		{"id": boardFinishDoing, "name": "Finish", "from": "doing", "to": "done"},
		{"id": boardFinishCheck, "name": "Approve", "from": "review", "to": "done"},
	}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, edges))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, alpha, flow, 1)

	types, _ := issueRequest(t, reader, 200, "GET", alpha+"/issue-types", nil, "", "")
	var readable []any
	for _, item := range types["items"].([]any) {
		if entry := item.(map[string]any); entry["type"].(map[string]any)["key"] == "task" {
			readable = entry["statuses"].([]any)
		}
	}
	if len(readable) != 4 || readable[2].(map[string]any)["id"] != "review" {
		t.Fatalf("project readers cannot see bound workflow statuses: %v", readable)
	}
	a1, a1Path := createGraphIssue(t, owner, workspace, alpha, "Alpha-one", nil)
	a2, a2Path := createGraphIssue(t, owner, workspace, alpha, "Alpha-two", nil)
	a3, _ := createGraphIssue(t, owner, workspace, alpha, "Alpha-three", nil)
	b1, _ := createGraphIssue(t, owner, workspace, beta, "Beta-one", nil)

	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Delivery", "scope": "workspace", "query": fieldObject{}}, "", "board")
	board := workspace + "/views/" + view["id"].(string)
	issueRequest(t, owner, 428, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{}}, "", "")
	invalid := []fieldObject{
		{"columns": []fieldObject{boardColumn(nil, "Todo", boardMapping(alpha, "todo", false))}},
		{"columns": []fieldObject{boardColumn(nil, "Todo", boardMapping(alpha, "backlog", false)), boardColumn(nil, "Again", boardMapping(alpha, "backlog", false))}},
		{"columns": []fieldObject{boardColumn(nil, "Two defaults", boardMapping(alpha, "doing", true), boardMapping(alpha, "review", true))}},
		{"columns": []fieldObject{boardColumn("00000000-0000-4000-8000-000000000099", "Foreign")}},
	}
	for _, body := range invalid {
		issueRequest(t, owner, 422, "PUT", board+"/columns", body, `"1"`, "")
	}
	issueRequest(t, writer, 403, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{}}, `"1"`, "")
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Backlog", boardMapping(alpha, "backlog", false)),
		boardColumn(nil, "In progress", boardMapping(alpha, "doing", false), boardMapping(alpha, "review", false),
			boardMapping(beta, "todo", false), boardMapping(beta, "active", false)),
		boardColumn(nil, "Done", boardMapping(alpha, "done", true), boardMapping(beta, "done", true)),
	}}, `"1"`, "")
	ids := columnIDs(columns)
	backlog, progress, done := ids[0], ids[1], ids[2]
	if columns["viewVersion"] != float64(2) || columns["unmappedCount"] != float64(1) || columns["manualRank"] != true {
		t.Fatalf("unexpected column state: %v", columns)
	}
	if unmapped := boardCards(t, owner, board, ""); !slices.Equal(itemIDs(unmapped), []string{b1["id"].(string)}) {
		t.Fatalf("unmapped issue was dropped: %v", unmapped)
	}

	// Writers cannot read Beta, so its mappings and cards are hidden from them.
	hidden, _ := issueRequest(t, writer, 200, "GET", board+"/columns", nil, "", "")
	for _, column := range hidden["columns"].([]any) {
		for _, mapping := range column.(map[string]any)["mappings"].([]any) {
			if mapping.(map[string]any)["projectId"] == leafID(beta) {
				t.Fatal("inaccessible project mapping disclosed")
			}
		}
	}
	if hidden["unmappedCount"] != float64(0) {
		t.Fatal("inaccessible unmapped issue counted")
	}
	page := boardCards(t, owner, board, backlog)
	if !slices.Equal(itemIDs(page), []string{a1["id"].(string), a2["id"].(string), a3["id"].(string)}) {
		t.Fatalf("unranked cards not in ID order: %v", page)
	}

	// Two mapped transitions without a default require a choice.
	move := fieldObject{"issueId": a1["id"], "columnId": progress}
	choice, _ := issueRequest(t, writer, 409, "POST", board+"/move-card", move, `"1"`, "a1-progress")
	if choice["code"] != "transition_choice_required" || len(choice["transitions"].([]any)) != 2 {
		t.Fatalf("expected transition prompt: %v", choice)
	}
	if row, _ := issueRequest(t, owner, 200, "GET", a1Path, nil, "", ""); row["status"] != "backlog" || row["version"] != float64(1) {
		t.Fatal("prompted move changed the issue")
	}
	issueRequest(t, reader, 403, "POST", board+"/move-card", move, `"1"`, "reader")
	issueRequest(t, writer, 404, "POST", board+"/move-card", fieldObject{"issueId": b1["id"], "columnId": progress}, `"1"`, "hidden")
	move["transitionId"] = boardFinishDoing
	issueRequest(t, writer, 422, "POST", board+"/move-card", move, `"1"`, "wrong-edge")
	move["transitionId"] = boardStartReview
	moved, res := issueRequest(t, writer, 200, "POST", board+"/move-card", move, `"1"`, "a1-progress")
	issue := moved["issue"].(map[string]any)
	if issue["status"] != "review" || moved["columnId"] != progress || moved["boardVersion"] != float64(2) || res.Header.Get("ETag") != `"2"` {
		t.Fatalf("move did not transition and rank: %v", moved)
	}
	retry, _ := issueRequest(t, writer, 200, "POST", board+"/move-card", move, `"1"`, "a1-progress")
	if retry["issue"].(map[string]any)["version"] != float64(2) || retry["boardVersion"] != float64(2) {
		t.Fatal("move retry applied twice")
	}

	// A column default resolves the choice; the previous neighbor sets the order.
	columns, _ = issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(backlog, "Backlog", boardMapping(alpha, "backlog", false)),
		boardColumn(progress, "Doing", boardMapping(alpha, "doing", true), boardMapping(alpha, "review", false),
			boardMapping(beta, "todo", true), boardMapping(beta, "active", false), boardMapping(beta, "backlog", false)),
		boardColumn(done, "Done", boardMapping(alpha, "done", true), boardMapping(beta, "done", true)),
	}}, `"2"`, "")
	if columns["unmappedCount"] != float64(0) {
		t.Fatalf("mapped backlog still unmapped: %v", columns)
	}
	moved, _ = issueRequest(t, writer, 200, "POST", board+"/move-card", fieldObject{"issueId": a2["id"], "columnId": progress, "previousId": a1["id"]}, `"1"`, "a2-progress")
	if moved["issue"].(map[string]any)["status"] != "doing" {
		t.Fatalf("default transition not used: %v", moved)
	}
	// Beta backlog is mapped to the same column, so moving within the column only ranks it.
	ranked, _ := issueRequest(t, owner, 200, "POST", board+"/reorder", fieldObject{"issueId": b1["id"], "nextId": a1["id"]}, `"1"`, "b1-first")
	if ranked["issue"].(map[string]any)["version"] != float64(1) || ranked["columnId"] != progress {
		t.Fatalf("reorder changed the issue: %v", ranked)
	}
	page = boardCards(t, owner, board, progress)
	if !slices.Equal(itemIDs(page), []string{b1["id"].(string), a1["id"].(string), a2["id"].(string)}) {
		t.Fatalf("incorrect column order: %v", itemIDs(page))
	}
	if writerPage := boardCards(t, writer, board, progress); !slices.Equal(itemIDs(writerPage), []string{a1["id"].(string), a2["id"].(string)}) {
		t.Fatalf("hidden card leaked or order changed: %v", itemIDs(writerPage))
	}
	// Positioning between the visible cards around a hidden card stays collision free.
	issueRequest(t, writer, 200, "POST", board+"/move-card", fieldObject{"issueId": a3["id"], "columnId": progress,
		"transitionId": boardStartDoing, "nextId": a1["id"]}, `"1"`, "a3-front")
	if page = boardCards(t, owner, board, progress); !slices.Equal(itemIDs(page), []string{b1["id"].(string), a3["id"].(string), a1["id"].(string), a2["id"].(string)}) {
		t.Fatalf("hidden neighbor broke placement: %v", itemIDs(page))
	}

	// A stale neighbor rolls back the transition.
	issueRequest(t, owner, 409, "POST", board+"/move-card", fieldObject{"issueId": a2["id"], "columnId": done, "previousId": a1["id"]},
		issueTag(t, owner, a2Path), "stale")
	issueRequest(t, owner, 409, "POST", board+"/reorder", fieldObject{"issueId": a1["id"], "previousId": a2["id"], "nextId": a3["id"]},
		issueTag(t, owner, a1Path), "reversed")
	if row, _ := issueRequest(t, owner, 200, "GET", a2Path, nil, "", ""); row["status"] != "doing" || row["version"] != float64(2) {
		t.Fatal("stale move kept its transition")
	}
	issueRequest(t, owner, 412, "POST", board+"/reorder", fieldObject{"issueId": a2["id"]}, `"1"`, "old-tag")

	// Paging across a reorder detects the stale board.
	first, _ := issueRequest(t, owner, 200, "GET", board+"/cards?limit=1&column="+progress, nil, "", "")
	issueRequest(t, owner, 200, "POST", board+"/reorder", fieldObject{"issueId": a2["id"]}, issueTag(t, owner, a2Path), "a2-last")
	issueRequest(t, owner, 400, "GET", board+"/cards?limit=1&column="+progress+"&cursor="+first["nextCursor"].(string), nil, "", "")

	// Ranks are independent per view.
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Second", "scope": "workspace", "query": fieldObject{}}, "", "second")
	second := workspace + "/views/" + other["id"].(string)
	copied, _ := issueRequest(t, owner, 200, "PUT", second+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Doing", boardMapping(alpha, "doing", false), boardMapping(alpha, "review", false), boardMapping(beta, "backlog", false)),
	}}, `"1"`, "")
	secondPage := boardCards(t, owner, second, columnIDs(copied)[0])
	if !slices.Equal(itemIDs(secondPage), []string{a1["id"].(string), a2["id"].(string), a3["id"].(string), b1["id"].(string)}) {
		t.Fatalf("ranks leaked across views: %v", itemIDs(secondPage))
	}

	// Sorted views disable manual positioning but still allow status moves.
	sorted, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Sorted", "scope": "workspace",
		"query": fieldObject{"sort": fieldObject{"field": "title", "direction": "asc"}}}, "", "sorted")
	sortedPath := workspace + "/views/" + sorted["id"].(string)
	sortedColumns, _ := issueRequest(t, owner, 200, "PUT", sortedPath+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Doing", boardMapping(alpha, "doing", false), boardMapping(alpha, "review", false)),
	}}, `"1"`, "")
	if sortedColumns["manualRank"] != false {
		t.Fatal("sorted view allowed manual rank")
	}
	issueRequest(t, owner, 409, "POST", sortedPath+"/reorder", fieldObject{"issueId": a2["id"], "nextId": a1["id"]}, issueTag(t, owner, a2Path), "sorted")
}

func TestBoardEditorKeepsHiddenMappings(t *testing.T) {
	_, owner, workspace, _, _ := bootMembershipServer(t)
	lead, leadID := registerWorkspaceMember(t, owner, workspace, "lead@example.test", "member")
	engineering := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	operations := createTeamFixture(t, owner, workspace, "operations", "Operations")
	putTeamFixture(t, owner, workspace, engineering, leadID, "lead")
	alpha := createProjectFixture(t, owner, workspace, engineering, "alpha", "ALP", "Alpha")
	beta := createProjectFixture(t, owner, workspace, operations, "beta", "BET", "Beta")
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Team", "scope": "team", "scopeId": engineering, "query": fieldObject{}}, "", "team")
	board := workspace + "/views/" + view["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Shared", boardMapping(alpha, "backlog", false), boardMapping(beta, "backlog", false)),
		boardColumn(nil, "Operations", boardMapping(beta, "todo", false)),
	}}, `"1"`, "")
	ids := columnIDs(columns)
	issueRequest(t, lead, 422, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(ids[0], "Shared", boardMapping(beta, "done", false)), boardColumn(ids[1], "Operations"),
	}}, `"2"`, "")
	issueRequest(t, lead, 403, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{boardColumn(ids[0], "Shared")}}, `"2"`, "")
	issueRequest(t, lead, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(ids[0], "Renamed", boardMapping(alpha, "todo", false)), boardColumn(ids[1], "Operations"),
	}}, `"2"`, "")
	after, _ := issueRequest(t, owner, 200, "GET", board+"/columns", nil, "", "")
	var kept []string
	for _, column := range after["columns"].([]any) {
		for _, mapping := range column.(map[string]any)["mappings"].([]any) {
			m := mapping.(map[string]any)
			kept = append(kept, m["projectId"].(string)[:8]+":"+m["status"].(string))
		}
	}
	want := []string{leafID(alpha)[:8] + ":todo", leafID(beta)[:8] + ":backlog", leafID(beta)[:8] + ":todo"}
	slices.Sort(kept)
	slices.Sort(want)
	if !slices.Equal(kept, want) {
		t.Fatalf("partial editor changed hidden mappings: %v", kept)
	}
}

func TestBoardConcurrentMovesKeepUniqueRanks(t *testing.T) {
	d, owner, workspace, _, _ := bootMembershipServer(t)
	team := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	project := createProjectFixture(t, owner, workspace, team, "alpha", "ALP", "Alpha")
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Board", "scope": "personal", "query": fieldObject{}}, "", "board")
	board := workspace + "/views/" + view["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Backlog", boardMapping(project, "backlog", false)),
		boardColumn(nil, "Planned", boardMapping(project, "todo", true)),
	}}, `"1"`, "")
	target := columnIDs(columns)[1]
	anchor, _ := createGraphIssue(t, owner, workspace, project, "Anchor", nil)
	issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": anchor["id"], "columnId": target}, `"1"`, "anchor")
	var issues []string
	for i := range 12 {
		row, _ := createGraphIssue(t, owner, workspace, project, "Card-"+strconv.Itoa(i), nil)
		issues = append(issues, row["id"].(string))
	}
	var wg sync.WaitGroup
	for _, id := range issues {
		wg.Go(func() {
			issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": id, "columnId": target, "previousId": anchor["id"]}, `"1"`, "move-"+id)
		})
	}
	wg.Wait()
	var count, distinct int
	if err := d.Owner.QueryRow(t.Context(), "SELECT count(*), count(DISTINCT rank) FROM board_ranks WHERE view_id=$1 AND column_id=$2",
		view["id"], target).Scan(&count, &distinct); err != nil || count != 13 || distinct != 13 {
		t.Fatalf("concurrent moves lost ranks: %d %d %v", count, distinct, err)
	}
	page := boardCards(t, owner, board, target)
	if page["total"] != float64(13) || itemIDs(page)[0] != anchor["id"] || page["boardVersion"] != float64(14) {
		t.Fatalf("concurrent board state: %v", page["boardVersion"])
	}
}

func TestBoardMappingsFollowWorkflowPublication(t *testing.T) {
	_, owner, workspace, _, _ := bootMembershipServer(t)
	team := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	project := createProjectFixture(t, owner, workspace, team, "alpha", "ALP", "Alpha")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("review", "active"), workflowStatus("done", "done")}
	edges := []fieldObject{{"id": boardStartReview, "name": "Review", "from": "backlog", "to": "review"}}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, edges))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, project, flow, 1)
	reviewed, _ := createGraphIssue(t, owner, workspace, project, "Reviewed", nil)
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Board", "scope": "workspace", "query": fieldObject{}}, "", "board")
	board := workspace + "/views/" + view["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Open", boardMapping(project, "backlog", false)),
		boardColumn(nil, "Review", boardMapping(project, "review", true)),
	}}, `"1"`, "")
	review := columnIDs(columns)[1]
	issueRequest(t, owner, 200, "POST", board+"/move-card", fieldObject{"issueId": reviewed["id"], "columnId": review}, `"1"`, "review")

	issueRequest(t, owner, 200, "POST", flow+"/draft", fieldObject{}, `"2"`, "clone")
	replacement := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("checking", "active"), workflowStatus("done", "done")}
	issueRequest(t, owner, 200, "PUT", flow+"/draft", workflowBody("backlog", replacement, []fieldObject{}), `"3"`, "")
	preview := workflowPreview(t, owner, flow, `"4"`, nil)
	if !slices.Equal(preview["missingBoardMappings"].([]any), []any{"review"}) ||
		preview["boardMappings"].([]any)[0].(map[string]any)["count"] != float64(1) {
		t.Fatalf("preview omitted board impact: %v", preview)
	}
	disabled, _ := issueRequest(t, owner, 200, "POST", flow+"/preview", fieldObject{"mappings": []fieldObject{}, "disableBoardMappings": []string{"review"}}, `"4"`, "")
	if len(disabled["missingBoardMappings"].([]any)) != 0 || len(disabled["missingMappings"].([]any)) != 1 {
		t.Fatalf("disable did not satisfy board mapping: %v", disabled)
	}
	issueRequest(t, owner, 422, "POST", flow+"/preview", fieldObject{"mappings": []fieldObject{}, "disableBoardMappings": []string{"done"}}, `"4"`, "")
	publishWorkflow(t, owner, flow, `"4"`, "publish", []fieldObject{{"from": "review", "to": "checking"}})

	after, _ := issueRequest(t, owner, 200, "GET", board+"/columns", nil, "", "")
	mapping := after["columns"].([]any)[1].(map[string]any)["mappings"].([]any)[0].(map[string]any)
	if after["viewVersion"] != float64(3) || mapping["status"] != "checking" || mapping["default"] != true || after["unmappedCount"] != float64(0) {
		t.Fatalf("board mapping not re-pointed atomically: %v", after)
	}
	if page := boardCards(t, owner, board, review); !slices.Equal(itemIDs(page), []string{reviewed["id"].(string)}) {
		t.Fatalf("migrated issue disappeared from its column: %v", page)
	}
}
