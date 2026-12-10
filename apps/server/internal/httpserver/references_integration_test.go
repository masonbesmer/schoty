//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/api"
	"schoty/internal/httpserver"
	"schoty/internal/richtext"
)

func taskItem(checked bool, text string, nested ...fieldObject) fieldObject {
	content := []fieldObject{paragraph(richText(text))}
	if len(nested) > 0 {
		content = append(content, fieldObject{"type": "taskList", "content": nested})
	}
	return fieldObject{"type": "taskItem", "attrs": fieldObject{"checked": checked}, "content": content}
}

// refIssue is createGraphIssue with an idempotency key valid for titles with spaces.
func refIssue(t *testing.T, owner *client, workspace, project, title string, options fieldObject) (fieldObject, string) {
	t.Helper()
	body := fieldObject{"projectId": leafID(project), "title": title}
	for key, value := range options {
		body[key] = value
	}
	row, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", body, "", strings.ReplaceAll(title, " ", "-"))
	return row, workspace + "/issues/" + row["id"].(string)
}

func taskList(items ...fieldObject) fieldObject {
	return fieldObject{"type": "taskList", "content": items}
}

func issueRef(id any) fieldObject {
	return fieldObject{"type": "issueRef", "attrs": fieldObject{"id": id}}
}

func checklistOf(v any) string {
	c, ok := v.(map[string]any)["checklist"].(map[string]any)
	if !ok {
		return "none"
	}
	return fmt.Sprintf("%v/%v", c["done"], c["total"])
}

// V8-1 checklist counts on every description write path and issue representation (ADR 0060).
func TestIssueChecklistProgress(t *testing.T) {
	d, owner, workspace, _, ownerID := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, workspace, "core", "Core")
	project := createProjectFixture(t, owner, workspace, team, "core", "CORE", "Core")

	// Create: nested items count, comments do not.
	desc := document(taskList(taskItem(true, "one", taskItem(false, "nested"), taskItem(true, "nested done")), taskItem(false, "two")))
	created, path := refIssue(t, owner, workspace, project, "Checklist", fieldObject{"description": desc, "assigneeIds": []string{ownerID}})
	if got := checklistOf(created); got != "2/4" {
		t.Fatalf("created checklist %s", got)
	}
	issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(taskList(taskItem(true, "comment item")))}, `"1"`, "c1")
	plain, _ := refIssue(t, owner, workspace, project, "Plain", nil)
	if got := checklistOf(plain); got != "none" {
		t.Fatalf("issue without items has checklist %s", got)
	}

	// Every issue representation carries it: detail, list, query and My work.
	detail, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
	list, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues?projectId="+leafID(project), nil, "", "")
	query, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/query", fieldObject{}, "", "")
	mine, _ := issueRequest(t, owner, 200, "GET", workspace+"/me/dashboard?timeZone=UTC", nil, "", "")
	find := func(items any) any {
		for _, item := range items.([]any) {
			if item.(map[string]any)["id"] == created["id"] {
				return item
			}
		}
		t.Fatal("issue missing from list")
		return nil
	}
	for name, v := range map[string]any{"detail": detail, "list": find(list["items"]), "query": find(query["items"]), "my work": find(mine["createdByMe"])} {
		if got := checklistOf(v); got != "2/4" {
			t.Fatalf("%s checklist %s", name, got)
		}
	}
	// Board cards and a dashboard view_list widget.
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Board", "scope": "workspace", "query": fieldObject{}}, "", "board")
	board := workspace + "/views/" + view["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Backlog", boardMapping(project, "backlog", true))}}, `"1"`, "")
	if got := checklistOf(find(boardCards(t, owner, board, columnIDs(columns)[0])["items"])); got != "2/4" {
		t.Fatalf("board card checklist %s", got)
	}
	dash, _ := issueRequest(t, owner, 201, "POST", workspace+"/dashboards", fieldObject{"name": "Mine", "scope": "personal",
		"widgets": []fieldObject{widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": view["id"], "limit": 10})}}, "", "")
	data, _ := issueRequest(t, owner, 200, "GET", workspace+"/dashboards/"+dash["id"].(string)+"/data?timeZone=UTC", nil, "", "")
	listWidget := data["widgets"].([]any)[0].(map[string]any)["list"].(map[string]any)
	if got := checklistOf(find(listWidget["items"])); got != "2/4" {
		t.Fatalf("view_list checklist %s", got)
	}

	// Edit.
	edited, _ := issueRequest(t, owner, 200, "PATCH", path, fieldObject{"description": document(taskList(taskItem(true, "a"), taskItem(true, "b")))}, `"1"`, "")
	if got := checklistOf(edited); got != "2/2" {
		t.Fatalf("edited checklist %s", got)
	}
	cleared, _ := issueRequest(t, owner, 200, "PATCH", path, fieldObject{"description": document(paragraph(richText("none")))}, `"2"`, "")
	if got := checklistOf(cleared); got != "none" {
		t.Fatalf("cleared checklist %s", got)
	}

	// Template; read-only reference attributes sent with it are not stored.
	forged := fieldObject{"type": "issueRef", "attrs": fieldObject{"id": plain["id"], "title": "Forged title", "statusName": "Forged", "statusCategory": "done"}}
	tpl, _ := issueRequest(t, owner, 201, "POST", project+"/templates", fieldObject{"name": "Release", "type": "task", "title": "Release",
		"description": document(paragraph(forged), taskList(taskItem(false, "tag"), taskItem(true, "notes")))}, "", "")
	readTpl, _ := issueRequest(t, owner, 200, "GET", project+"/templates/"+tpl["id"].(string), nil, "", "")
	var storedTpl string
	if err := d.Owner.QueryRow(t.Context(), `SELECT description::text FROM issue_templates WHERE id = $1`, tpl["id"]).Scan(&storedTpl); err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(readTpl); strings.Contains(storedTpl, "Forged") || strings.Contains(string(raw), "Forged") || !strings.Contains(storedTpl, plain["id"].(string)) {
		t.Fatalf("template kept client attributes: %s", storedTpl)
	}
	fromTemplate, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "templateId": tpl["id"]}, "", "tpl")
	if got := checklistOf(fromTemplate); got != "1/2" {
		t.Fatalf("template checklist %s", got)
	}

	// CSV import: descriptions are text (richtext.FromText), so Markdown task syntax is no checklist.
	out := csvImport(t, owner, 200, project+"/imports/csv", "csv-1", "Title,Description\nImported,\"- [x] done\n- [ ] open\"\n",
		map[string]string{"mapping": `{"Title":"title","Description":"description"}`})
	imported, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues/"+out["rows"].([]any)[0].(map[string]any)["issueId"].(string), nil, "", "")
	if got := checklistOf(imported); got != "none" || !strings.Contains(fmt.Sprint(imported["description"]), "- [x] done") {
		t.Fatalf("CSV import checklist %s", got)
	}

	// MCP: replacing the description with text clears the count.
	withItems, withItemsPath := refIssue(t, owner, workspace, project, "Agent target", fieldObject{"description": document(taskList(taskItem(true, "x")))})
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Assistant"}, "", "")
	grantFixture(t, owner, project, "userId", bot["id"].(string), "contributor")
	_, secret := serviceToken(t, owner, workspace, bot["id"].(string), []string{"mcp", "issues:read", "issues:write"})
	cs := mcpConnect(t, owner.srv, secret)
	mcpCall(t, cs, "update_issue", map[string]any{"issue": withItems["key"], "expectedVersion": withItems["version"], "description": "Rewritten by the agent"}, false)
	if after, _ := issueRequest(t, owner, 200, "GET", withItemsPath, nil, "", ""); checklistOf(withItems) != "1/1" || checklistOf(after) != "none" {
		t.Fatalf("MCP checklist %s -> %s", checklistOf(withItems), checklistOf(after))
	}
	agentIssue, _ := mcpCall(t, cs, "create_issue", map[string]any{"projectId": leafID(project), "title": "From agent", "description": "- [ ] text", "idempotencyKey": "mcp-1"}, false)
	var total, done int
	if err := d.Owner.QueryRow(t.Context(), `SELECT checklist_total, checklist_done FROM issues WHERE id = $1`, agentIssue["id"]).Scan(&total, &done); err != nil || total != 0 || done != 0 {
		t.Fatalf("MCP create stored %d/%d %v", done, total, err)
	}
}

// V8-1 reference attributes on read, unavailable references, and referenced-by (ADR 0060).
func TestIssueReferencesAndReferencedBy(t *testing.T) {
	d, owner, workspace, otherWorkspace, _ := bootServer(t, httpserver.Deps{})
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	team := createTeamFixture(t, owner, workspace, "core", "Core")
	core := createProjectFixture(t, owner, workspace, team, "core", "CORE", "Core")
	ops := createProjectFixture(t, owner, workspace, team, "ops", "OPS", "Operations")
	private := createProjectFixture(t, owner, workspace, team, "private", "PRV", "Private")
	lost := createProjectFixture(t, owner, workspace, team, "lost", "LOST", "Lost")
	grantFixture(t, owner, core, "userId", memberID, "contributor")
	lostGrant := grantFixture(t, owner, lost, "userId", memberID, "viewer")

	target, targetPath := refIssue(t, owner, workspace, core, "Target", nil)
	opsIssue, _ := refIssue(t, owner, workspace, ops, "Deploy pipeline", nil)
	hidden, _ := refIssue(t, owner, workspace, private, "Confidential plan", nil)
	trashed, trashedPath := refIssue(t, owner, workspace, core, "Soon trashed", nil)
	gone, _ := refIssue(t, owner, workspace, lost, "Access revoked", nil)

	// A client-sent title and status are accepted and dropped, never stored.
	forged := fieldObject{"type": "issueRef", "attrs": fieldObject{"id": opsIssue["id"], "key": "X-1", "title": "Forged title", "statusName": "Forged status", "statusCategory": "done"}}
	doc := document(paragraph(forged), paragraph(issueRef(hidden["id"])), paragraph(issueRef(trashed["id"])), paragraph(issueRef(gone["id"])))
	source, sourcePath := refIssue(t, owner, workspace, core, "Source", fieldObject{"description": doc})
	var stored string
	if err := d.Owner.QueryRow(t.Context(), `SELECT description::text FROM issues WHERE id = $1`, source["id"]).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, "Forged") || strings.Contains(stored, "title") || strings.Contains(stored, "statusName") || strings.Contains(stored, "statusCategory") {
		t.Fatalf("stored client attributes: %s", stored)
	}
	issueRequest(t, owner, 204, "DELETE", trashedPath, nil, `"1"`, "trash")
	workspaceRequest(t, owner, 204, "DELETE", lost+"/grants/"+lostGrant, nil, workspacePrecondition(workspaceVersion(t, owner, lost)))

	// The owner reads all live references with the current key, title and status.
	nodes := func(c *client) []string {
		row, _ := issueRequest(t, c, 200, "GET", sourcePath, nil, "", "")
		var out []string
		for _, p := range row["description"].(map[string]any)["content"].([]any) {
			raw, _ := json.Marshal(p.(map[string]any)["content"].([]any)[0])
			out = append(out, string(raw))
		}
		return out
	}
	ownerView := nodes(owner)
	want := fmt.Sprintf(`{"attrs":{"id":"%s","key":"OPS-1","statusCategory":"backlog","statusName":"Backlog","title":"Deploy pipeline"},"type":"issueRef"}`, opsIssue["id"])
	if ownerView[0] != want || !strings.Contains(ownerView[1], `"title":"Confidential plan"`) || !strings.Contains(ownerView[3], `"key":"LOST-1"`) {
		t.Fatalf("owner view %v", ownerView)
	}
	// Unreadable, trashed and lost-access targets are the same neutral text for the member.
	neutral := `{"text":"Unavailable reference","type":"text"}`
	memberView := nodes(member)
	if memberView[1] != neutral || memberView[2] != neutral || memberView[3] != neutral || memberView[0] != neutral {
		t.Fatalf("member view %v", memberView)
	}
	if ownerView[2] != neutral {
		t.Fatalf("trashed target shown to owner: %s", ownerView[2])
	}
	raw, _ := issueRequest(t, member, 200, "GET", sourcePath, nil, "", "")
	text, _ := json.Marshal(raw)
	for _, leak := range []any{hidden["id"], hidden["key"], "Confidential", trashed["id"], "Soon trashed", gone["id"], "Access revoked", opsIssue["id"], "Deploy"} {
		if strings.Contains(string(text), leak.(string)) {
			t.Fatalf("member view leaks %v", leak)
		}
	}

	// A document read with a long non-Latin title saves again unchanged (the attributes are dropped).
	cyrillic, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(core), "title": strings.Repeat("ж", 300)}, "", "cyrillic")
	roundTrip, roundTripPath := refIssue(t, owner, workspace, core, "Round trip", fieldObject{"description": document(paragraph(issueRef(cyrillic["id"])))})
	if !strings.Contains(fmt.Sprint(roundTrip["description"]), strings.Repeat("ж", 300)) {
		t.Fatalf("no title on read: %v", roundTrip["description"])
	}
	issueRequest(t, owner, 200, "PATCH", roundTripPath, fieldObject{"description": roundTrip["description"]}, `"1"`, "")

	// referenced-by: sources in the description and comments, newest first, paged.
	ref := document(paragraph(richText("see "), issueRef(target["id"])))
	s1, s1Path := refIssue(t, owner, workspace, core, "S1 core description", fieldObject{"description": ref})
	_, s2Path := refIssue(t, owner, workspace, ops, "S2 ops comment", nil)
	comment, _ := issueRequest(t, owner, 201, "POST", s2Path+"/comments", fieldObject{"body": ref}, `"1"`, "s2")
	s3, _ := refIssue(t, owner, workspace, ops, "S3 ops description", fieldObject{"description": ref})
	backlinks := func(c *client, query string) ([]string, map[string]any) {
		page, _ := issueRequest(t, c, 200, "GET", targetPath+"/referenced-by"+query, nil, "", "")
		var out []string
		for _, item := range page["items"].([]any) {
			i := item.(map[string]any)
			out = append(out, fmt.Sprintf("%s:%s:%s:%s", i["key"], i["source"], i["statusName"], i["projectKey"]))
		}
		return out, page
	}
	all, _ := backlinks(owner, "")
	if want := []string{"OPS-3:description:Backlog:OPS", "OPS-2:comment:Backlog:OPS", "CORE-6:description:Backlog:CORE"}; !slices.Equal(all, want) {
		t.Fatalf("referenced-by %v, want %v", all, want)
	}
	first, page := backlinks(owner, "?limit=2")
	if len(first) != 2 || page["nextCursor"] == nil {
		t.Fatalf("first page %v %v", first, page["nextCursor"])
	}
	rest, page := backlinks(owner, "?limit=2&cursor="+page["nextCursor"].(string))
	if !slices.Equal(rest, all[2:]) || page["nextCursor"] != nil {
		t.Fatalf("second page %v %v", rest, page["nextCursor"])
	}
	// Unreadable sources are left out and not counted.
	if got, _ := backlinks(member, ""); !slices.Equal(got, all[2:]) {
		t.Fatalf("member referenced-by %v", got)
	}
	// Trashing a source hides it; restoring brings it back.
	issueRequest(t, owner, 204, "DELETE", s1Path, nil, `"1"`, "trash-s1")
	if got, _ := backlinks(owner, ""); !slices.Equal(got, all[:2]) {
		t.Fatalf("after trash %v", got)
	}
	issueRequest(t, owner, 200, "POST", s1Path+"/restore", nil, `"2"`, "restore-s1")
	if got, _ := backlinks(owner, ""); !slices.Equal(got, all) {
		t.Fatalf("after restore %v", got)
	}
	// Deleting the comment and editing the reference out of a description remove the entries.
	issueRequest(t, owner, 204, "DELETE", s2Path+"/comments/"+comment["id"].(string), nil, `"1"`, "")
	issueRequest(t, owner, 200, "PATCH", workspace+"/issues/"+s3["id"].(string), fieldObject{"description": document(paragraph(richText("no ref")))}, `"1"`, "")
	if got, _ := backlinks(owner, ""); !slices.Equal(got, all[2:]) {
		t.Fatalf("after comment deletion and edit %v", got)
	}
	var rows int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM issue_references WHERE target_issue_id = $1`, target["id"]).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("index rows %d %v", rows, err)
	}
	if _, ok := s1["checklist"]; ok {
		t.Fatal("unexpected checklist")
	}

	// Other workspace, unreadable issue: 404. API tokens with issues:read may call it.
	issueRequest(t, owner, 404, "GET", otherWorkspace+"/issues/"+target["id"].(string)+"/referenced-by", nil, "", "")
	issueRequest(t, member, 404, "GET", workspace+"/issues/"+hidden["id"].(string)+"/referenced-by", nil, "", "")
	issueRequest(t, member, 404, "GET", trashedPath+"/referenced-by", nil, "", "")
	token, _ := issueRequest(t, member, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "cli", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if got, _ := backlinks(bearer, ""); !slices.Equal(got, all[2:]) {
		t.Fatalf("token referenced-by %v", got)
	}
	writeOnly, _ := issueRequest(t, member, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "w", "scopes": []string{"issues:write"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	issueRequest(t, &client{t: t, srv: owner.srv, bearer: writeOnly["secret"].(string)}, 403, "GET", targetPath+"/referenced-by", nil, "", "")

	// The index cannot point across workspaces.
	foreign, _ := issueRequest(t, owner, 201, "POST", otherWorkspace+"/issues", fieldObject{"projectId": leafID(createProjectFixture(t, owner, otherWorkspace,
		createTeamFixture(t, owner, otherWorkspace, "foreign", "Foreign"), "foreign", "XO", "Foreign")), "title": "Foreign"}, "", "foreign")
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO issue_references (workspace_id, source_issue_id, target_issue_id) SELECT workspace_id, id, $2 FROM issues WHERE id = $1`,
		source["id"], foreign["id"]); err == nil || !strings.Contains(err.Error(), "23503") {
		t.Fatalf("cross-workspace reference: %v", err)
	}
	issueRequest(t, owner, 422, "PATCH", sourcePath, fieldObject{"description": document(paragraph(issueRef(foreign["id"])))}, `"1"`, "")
}

// V9-1: references the writer cannot read survive an edit of a description, comment or
// template, and nothing about their targets is revealed (ADR 0064).
func TestUnreadableReferencesSurviveSave(t *testing.T) {
	d, owner, workspace, otherWorkspace, _ := bootServer(t, httpserver.Deps{})
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	team := createTeamFixture(t, owner, workspace, "core", "Core")
	core := createProjectFixture(t, owner, workspace, team, "core", "CORE", "Core")
	private := createProjectFixture(t, owner, workspace, team, "private", "PRV", "Private")
	lost := createProjectFixture(t, owner, workspace, team, "lost", "LOST", "Lost")
	grantFixture(t, owner, core, "userId", memberID, "manager")
	lostGrant := grantFixture(t, owner, lost, "userId", memberID, "contributor")

	readable, _ := refIssue(t, owner, workspace, core, "Readable", nil)
	hidden, hiddenPath := refIssue(t, owner, workspace, private, "Confidential plan", nil)
	trashed, trashedPath := refIssue(t, owner, workspace, core, "Soon trashed", nil)
	gone, _ := refIssue(t, owner, workspace, lost, "Access revoked", nil)
	foreign, _ := issueRequest(t, owner, 201, "POST", otherWorkspace+"/issues", fieldObject{"projectId": leafID(createProjectFixture(t, owner, otherWorkspace,
		createTeamFixture(t, owner, otherWorkspace, "foreign", "Foreign"), "foreign", "XO", "Foreign")), "title": "Foreign"}, "", "foreign")

	// The owner writes a description with a hidden, a readable and a soon trashed reference.
	source, sourcePath := refIssue(t, owner, workspace, core, "Source", fieldObject{"description": document(
		paragraph(richText("see "), issueRef(hidden["id"]), richText(" and "), issueRef(readable["id"])),
		paragraph(issueRef(trashed["id"])))})
	issueRequest(t, owner, 204, "DELETE", trashedPath, nil, `"1"`, "trash")
	// A reference whose target no longer exists (written before it was deleted).
	const ghost = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f"
	if _, err := d.Owner.Exec(t.Context(), `UPDATE issues SET description = jsonb_set(description, '{content}', (description->'content') || $2::jsonb) WHERE id = $1`,
		source["id"], `[{"type":"paragraph","content":[{"type":"issueRef","attrs":{"id":"`+ghost+`"}}]}]`); err != nil {
		t.Fatal(err)
	}
	// The member comments with a reference to an issue they can read, then loses access to it.
	comment, _ := issueRequest(t, member, 201, "POST", sourcePath+"/comments", fieldObject{"body": document(
		paragraph(richText("blocked by "), issueRef(gone["id"])))}, `"1"`, "c1")
	commentPath := sourcePath + "/comments/" + comment["id"].(string)
	workspaceRequest(t, owner, 204, "DELETE", lost+"/grants/"+lostGrant, nil, workspacePrecondition(workspaceVersion(t, owner, lost)))

	leaks := func(name string, v any) {
		t.Helper()
		raw, _ := json.Marshal(v)
		for _, leak := range []any{hidden["id"], hidden["key"], "Confidential", trashed["id"], "Soon trashed", gone["id"], gone["key"], "Access revoked", ghost} {
			if strings.Contains(string(raw), leak.(string)) {
				t.Fatalf("%s leaks %v: %s", name, leak, raw)
			}
		}
	}
	// stored is a stored document as text; merged documents must still be valid.
	stored := func(query, id string) string {
		t.Helper()
		var doc string
		if err := d.Owner.QueryRow(t.Context(), query, id).Scan(&doc); err != nil {
			t.Fatal(err)
		}
		var parsed api.RichTextDoc
		if err := json.Unmarshal([]byte(doc), &parsed); err != nil || richtext.Validate(parsed) != nil {
			t.Fatalf("stored document invalid (%v): %s", err, doc)
		}
		return doc
	}
	const description, body, template = `SELECT description::text FROM issues WHERE id = $1`,
		`SELECT body::text FROM issue_comments WHERE id = $1`, `SELECT description::text FROM issue_templates WHERE id = $1`
	indexed := func(source string, comment any) []string {
		t.Helper()
		rows, err := d.Owner.Query(t.Context(), `SELECT target_issue_id::text FROM issue_references WHERE source_issue_id = $1
			AND source_comment_id IS NOT DISTINCT FROM $2::uuid ORDER BY 1`, source, comment)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			out = append(out, id)
		}
		return out
	}
	ids := func(v ...fieldObject) []string {
		var out []string
		for _, row := range v {
			out = append(out, row["id"].(string))
		}
		slices.Sort(out)
		return out
	}

	// The member edits the description they read: the placeholders go back in place, the
	// readable reference they removed is gone.
	read, _ := issueRequest(t, member, 200, "GET", sourcePath, nil, "", "")
	leaks("member read", read)
	if raw, _ := json.Marshal(read["description"]); !strings.Contains(string(raw), `"content":[{"text":"see ","type":"text"},{"text":"Unavailable reference","type":"text"}`) {
		t.Fatalf("member read %s", raw)
	}
	edited, _ := issueRequest(t, member, 200, "PATCH", sourcePath, fieldObject{"description": document(
		paragraph(richText("see Unavailable reference, edited")), paragraph(richText("Unavailable reference")))}, `"1"`, "")
	leaks("member edit response", edited)
	if doc := stored(description, source["id"].(string)); !strings.Contains(doc, hidden["id"].(string)) || !strings.Contains(doc, trashed["id"].(string)) ||
		!strings.Contains(doc, ghost) || strings.Contains(doc, readable["id"].(string)) || !strings.Contains(doc, `{"text": ", edited", "type": "text"}`) {
		t.Fatalf("stored after member edit: %s", doc)
	}
	if got := indexed(source["id"].(string), nil); !slices.Equal(got, ids(hidden, trashed)) {
		t.Fatalf("index after member edit %v", got)
	}
	// The reference still resolves for a reader with access, and lists the source.
	ownerRead, _ := issueRequest(t, owner, 200, "GET", sourcePath, nil, "", "")
	if raw, _ := json.Marshal(ownerRead["description"]); !strings.Contains(string(raw), `"title":"Confidential plan"`) {
		t.Fatalf("owner read %s", raw)
	}
	if backlinks, _ := issueRequest(t, owner, 200, "GET", hiddenPath+"/referenced-by", nil, "", ""); len(backlinks["items"].([]any)) != 1 {
		t.Fatalf("referenced-by %v", backlinks)
	}

	// Deleting every placeholder keeps the references, appended at the end.
	issueRequest(t, member, 200, "PATCH", sourcePath, fieldObject{"description": document(paragraph(richText("rewritten")))}, `"2"`, "")
	if doc := stored(description, source["id"].(string)); !strings.Contains(doc, hidden["id"].(string)) || !strings.Contains(doc, trashed["id"].(string)) || !strings.Contains(doc, ghost) {
		t.Fatalf("stored after placeholders deleted: %s", doc)
	}
	if got := indexed(source["id"].(string), nil); !slices.Equal(got, ids(hidden, trashed)) {
		t.Fatalf("index after placeholders deleted %v", got)
	}

	// Guessed ids the member cannot read: missing, trashed, unreadable and other-workspace
	// targets get the same refusal and nothing is stored.
	refused := func(method, path string, payload func(any) fieldObject, tag string) {
		t.Helper()
		var first string
		for _, target := range []any{"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", trashed["id"], hidden["id"], gone["id"], foreign["id"]} {
			raw, _ := json.Marshal(payload(target))
			code, out, _ := member.do(method, path, string(raw), map[string]string{"Origin": origin, "If-Match": tag})
			delete(out, "requestId")
			got, _ := json.Marshal(out)
			if code != 422 || first != "" && string(got) != first {
				t.Fatalf("%s %s with %v: %d %s, first %s", method, path, target, code, got, first)
			}
			first = string(got)
		}
	}
	refused("PATCH", sourcePath, func(id any) fieldObject { return fieldObject{"description": document(paragraph(issueRef(id)))} }, `"3"`)
	refused("PATCH", commentPath, func(id any) fieldObject { return fieldObject{"body": document(paragraph(issueRef(id)))} }, `"1"`)
	if doc := stored(description, source["id"].(string)); !strings.Contains(doc, "rewritten") {
		t.Fatalf("refused write changed the description: %s", doc)
	}

	// The member edits their comment whose target they can no longer read.
	readComments, _ := issueRequest(t, member, 200, "GET", sourcePath+"/comments", nil, "", "")
	leaks("member comments", readComments)
	editedComment, _ := issueRequest(t, member, 200, "PATCH", commentPath, fieldObject{"body": document(
		paragraph(richText("still blocked by Unavailable reference")))}, `"1"`, "")
	leaks("member comment edit", editedComment)
	if doc := stored(body, comment["id"].(string)); !strings.Contains(doc, gone["id"].(string)) || !strings.Contains(doc, "still blocked by ") {
		t.Fatalf("stored comment %s", doc)
	}
	if got := indexed(source["id"].(string), comment["id"]); !slices.Equal(got, ids(gone)) {
		t.Fatalf("comment index %v", got)
	}
	ownerComments, _ := issueRequest(t, owner, 200, "GET", sourcePath+"/comments", nil, "", "")
	if raw, _ := json.Marshal(ownerComments); !strings.Contains(string(raw), `"title":"Access revoked"`) {
		t.Fatalf("owner comments %s", raw)
	}

	// Templates: read with placeholders, kept on update, guessed ids refused, kept on use.
	tpl, _ := issueRequest(t, owner, 201, "POST", core+"/templates", fieldObject{"name": "Release", "type": "task", "title": "Release",
		"description": document(paragraph(richText("see "), issueRef(hidden["id"]), richText(" and "), issueRef(readable["id"])))}, "", "")
	tplPath := core + "/templates/" + tpl["id"].(string)
	readTpl, _ := issueRequest(t, member, 200, "GET", tplPath, nil, "", "")
	leaks("member template", readTpl)
	list, _ := issueRequest(t, member, 200, "GET", core+"/templates", nil, "", "")
	leaks("member template list", list)
	updated, _ := issueRequest(t, member, 200, "PUT", tplPath, fieldObject{"name": "Release", "type": "task", "title": "Release",
		"description": document(paragraph(richText("check Unavailable reference")))}, `"1"`, "")
	leaks("member template update", updated)
	if doc := stored(template, tpl["id"].(string)); !strings.Contains(doc, hidden["id"].(string)) || strings.Contains(doc, readable["id"].(string)) {
		t.Fatalf("stored template %s", doc)
	}
	refused("PUT", tplPath, func(id any) fieldObject {
		return fieldObject{"name": "Release", "type": "task", "description": document(paragraph(issueRef(id)))}
	}, `"2"`)
	created, _ := issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(core), "templateId": tpl["id"]}, "", "from-tpl")
	leaks("member create from template", created)
	if doc := stored(description, created["id"].(string)); !strings.Contains(doc, hidden["id"].(string)) {
		t.Fatalf("issue from template %s", doc)
	}
	if got := indexed(created["id"].(string), nil); !slices.Equal(got, ids(hidden)) {
		t.Fatalf("index of issue from template %v", got)
	}

	// Once the trashed target is restored the member reads it and can remove it.
	issueRequest(t, owner, 200, "POST", trashedPath+"/restore", nil, `"2"`, "restore")
	read, _ = issueRequest(t, member, 200, "GET", sourcePath, nil, "", "")
	if raw, _ := json.Marshal(read["description"]); !strings.Contains(string(raw), trashed["id"].(string)) {
		t.Fatalf("restored target not shown: %s", raw)
	}
	issueRequest(t, member, 200, "PATCH", sourcePath, fieldObject{"description": document(paragraph(richText("only hidden left")))}, `"3"`, "")
	if got := indexed(source["id"].(string), nil); !slices.Equal(got, ids(hidden)) {
		t.Fatalf("index after removing the readable reference %v", got)
	}
}

// ADR 0064: a document may hold more than the 100 distinct references a write may send
// (references kept for other readers); every read still works.
func TestReferencesBeyondTheWriteLimit(t *testing.T) {
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	team := createTeamFixture(t, owner, workspace, "core", "Core")
	core := createProjectFixture(t, owner, workspace, team, "core", "CORE", "Core")
	private := createProjectFixture(t, owner, workspace, team, "private", "PRV", "Private")
	grantFixture(t, owner, core, "userId", memberID, "manager")
	refs := func(project, prefix string, n int) []fieldObject {
		var out []fieldObject
		for i := range n {
			row, _ := refIssue(t, owner, workspace, project, fmt.Sprintf("%s %d", prefix, i), nil)
			out = append(out, issueRef(row["id"]))
		}
		return out
	}
	hidden, shown, added := refs(private, "Hidden", 60), refs(core, "Shown", 40), refs(core, "Added", 50)
	full := document(paragraph(append(slices.Clone(hidden), shown...)...))
	// The member saves what they read plus 50 new references: 90 sent, 150 stored.
	extend := func(read map[string]any) map[string]any {
		doc := read["description"].(map[string]any)
		doc["content"] = append(doc["content"].([]any), paragraph(added...))
		return doc
	}
	count := func(c *client, path string) int {
		t.Helper()
		row, _ := issueRequest(t, c, 200, "GET", path, nil, "", "")
		raw, _ := json.Marshal(row["description"])
		return strings.Count(string(raw), `"type":"issueRef"`)
	}

	_, sourcePath := refIssue(t, owner, workspace, core, "Source", fieldObject{"description": full})
	read, _ := issueRequest(t, member, 200, "GET", sourcePath, nil, "", "")
	issueRequest(t, member, 200, "PATCH", sourcePath, fieldObject{"description": extend(read)}, `"1"`, "")
	if got := count(owner, sourcePath); got != 150 {
		t.Fatalf("owner reads %d references", got)
	}
	if got := count(member, sourcePath); got != 90 {
		t.Fatalf("member reads %d references", got)
	}
	issueRequest(t, owner, 200, "GET", workspace+"/issues?projectId="+leafID(core), nil, "", "")
	issueRequest(t, member, 200, "GET", workspace+"/issues?projectId="+leafID(core), nil, "", "")
	issueRequest(t, owner, 200, "POST", workspace+"/issues/query", fieldObject{}, "", "")

	tpl, _ := issueRequest(t, owner, 201, "POST", core+"/templates", fieldObject{"name": "Big", "type": "task", "title": "Big", "description": full}, "", "")
	tplPath := core + "/templates/" + tpl["id"].(string)
	readTpl, _ := issueRequest(t, member, 200, "GET", tplPath, nil, "", "")
	issueRequest(t, member, 200, "PUT", tplPath, fieldObject{"name": "Big", "type": "task", "title": "Big", "description": extend(readTpl)}, `"1"`, "")
	if got := count(owner, tplPath); got != 150 {
		t.Fatalf("owner reads %d template references", got)
	}
	issueRequest(t, member, 200, "GET", core+"/templates", nil, "", "")
	issueRequest(t, owner, 200, "GET", core+"/templates", nil, "", "")
	created, _ := issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(core), "templateId": tpl["id"]}, "", "from-big")
	if got := count(owner, workspace+"/issues/"+created["id"].(string)); got != 150 {
		t.Fatalf("issue from template has %d references", got)
	}
}
