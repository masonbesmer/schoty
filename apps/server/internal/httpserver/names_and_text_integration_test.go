//go:build integration

package httpserver_test

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/realtime"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

func fieldCode(body map[string]any) string {
	fields, _ := body["fieldErrors"].([]any)
	if len(fields) == 0 {
		return ""
	}
	first := fields[0].(map[string]any)
	return first["field"].(string) + ":" + first["code"].(string)
}

// ADR 0172 (P25-001, P26-007, P08-013): one rule for one-line text on every way in. Text stored before
// the rule keeps working until somebody changes it.
func TestOneLineTextRule(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ctx := t.Context()
	bad := map[string]string{"bidi override": "photo ‮gnp.exe", "isolate": "a⁦b", "newline": "two\nlines", "line separator": "a b", "escape": "a\x1b[31m", "invisible": "​​", "nul": "a\x00"}
	good := []string{"👩‍👩‍👧 Family", "שלום עולם‏ (v2)", "مرحبا بالعالم", "می‌خواهم", "café", "❤️", "a\tb"}
	issues, labels := workspace+"/issues", workspace+"/labels"
	milestones, views := eng+"/milestones", workspace+"/views"
	view := func(name string) fieldObject {
		return fieldObject{"name": name, "scope": "personal", "query": fieldObject{}, "display": fieldObject{"layout": "list", "grouping": "none"}}
	}
	issue, _ := issueRequest(t, owner, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Plain"}, "", "plain")
	path := issues + "/" + issue["id"].(string)
	for what, text := range bad {
		for name, body := range map[string]map[string]any{
			"issue":           issueBody(t, owner, 422, "POST", issues, fieldObject{"projectId": leafID(eng), "title": text}, "", uuid.NewString()),
			"issue edit":      issueBody(t, owner, 422, "PATCH", path, fieldObject{"title": text}, `"1"`, ""),
			"label":           issueBody(t, owner, 422, "POST", labels, fieldObject{"name": text}, "", ""),
			"milestone":       issueBody(t, owner, 422, "POST", milestones, fieldObject{"name": text}, "", ""),
			"view":            issueBody(t, owner, 422, "POST", views, view(text), "", uuid.NewString()),
			"workspace":       issueBody(t, owner, 422, "PATCH", workspace, fieldObject{"name": text}, workspaceVersion(t, owner, workspace), ""),
			"project":         issueBody(t, owner, 422, "PATCH", eng, fieldObject{"name": text}, workspaceVersion(t, owner, eng), ""),
			"template title":  issueBody(t, owner, 422, "POST", eng+"/templates", fieldObject{"name": "T", "type": "task", "title": text}, "", ""),
			"custom field":    issueBody(t, owner, 422, "POST", workspace+"/fields", fieldObject{"name": text, "kind": "boolean", "active": true}, "", ""),
			"service account": issueBody(t, owner, 422, "POST", workspace+"/service-identities", fieldObject{"name": text}, "", ""),
		} {
			if got := fieldCode(body); !strings.HasSuffix(got, ":invalid_characters") && what != "nul" {
				t.Errorf("%s with %s: %s %v", name, what, got, body)
			}
		}
	}
	for i, text := range good {
		made := issueBody(t, owner, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": text}, "", uuid.NewString())
		if made["title"] != text {
			t.Errorf("title %q stored as %q", text, made["title"])
		}
		issueBody(t, owner, 201, "POST", labels, fieldObject{"name": text}, "", "")
		if i == 0 {
			issueBody(t, owner, 201, "POST", milestones, fieldObject{"name": text}, "", "")
			issueBody(t, owner, 201, "POST", views, view(text), "", uuid.NewString())
		}
	}

	// Stored before the rule: everything else about them can be edited with the same name sent back.
	const old = "old ‮txt.exe"
	milestone := issueBody(t, owner, 201, "POST", milestones, fieldObject{"name": "Old"}, "", "")
	saved := issueBody(t, owner, 201, "POST", views, view("Old"), "", uuid.NewString())
	template := issueBody(t, owner, 201, "POST", eng+"/templates", fieldObject{"name": "Old", "type": "task", "title": "Old"}, "", "")
	for table, id := range map[string]any{"issues SET title": issue["id"], "milestones SET name": milestone["id"], "saved_views SET name": saved["id"], "issue_templates SET title": template["id"], "projects SET name": leafID(eng)} {
		if _, err := d.Owner.Exec(ctx, "UPDATE "+table+" = $1 WHERE id = $2", old, id); err != nil {
			t.Fatal(err)
		}
	}
	issueBody(t, owner, 200, "PATCH", path, fieldObject{"title": old, "priority": "high"}, `"1"`, "")
	issueBody(t, owner, 200, "PATCH", path, fieldObject{"priority": "low"}, `"2"`, "")
	issueBody(t, owner, 200, "PUT", milestones+"/"+milestone["id"].(string), fieldObject{"name": old, "description": "More"}, `"1"`, "")
	issueBody(t, owner, 200, "PUT", views+"/"+saved["id"].(string), view(old), `"1"`, "")
	issueBody(t, owner, 200, "PATCH", eng, fieldObject{"name": old, "visibility": "workspace"}, workspaceVersion(t, owner, eng), "")
	issueBody(t, owner, 422, "PATCH", path, fieldObject{"title": old + "!"}, `"3"`, "")
	issueBody(t, owner, 200, "PATCH", path, fieldObject{"title": "Renamed"}, `"3"`, "")
	// A template's old title still makes an issue, without what the rule refuses.
	made := issueBody(t, owner, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "templateId": template["id"]}, "", uuid.NewString())
	if made["title"] != "old txt.exe" {
		t.Errorf("from the old template: %q", made["title"])
	}
	// A copy of a view with an old name gets a clean one.
	if out := issueBody(t, owner, 201, "POST", views+"/"+saved["id"].(string)+"/duplicate", fieldObject{}, "", uuid.NewString()); out["name"] != "old txt.exe (copy)" {
		t.Errorf("copied view: %v", out["name"])
	}

	// CSV cleans instead of refusing, so an older export still imports.
	file := "title,labels\n\"RTL ‮reversed\",\"spoof‮ed\"\n\"two\nlines\",\n​​,\n"
	preview := csvImport(t, owner, 200, eng+"/imports/csv/preview", "", file, map[string]string{"mapping": `{"title":"title","labels":"labels"}`})
	rows := preview["rows"].([]any)
	if first := rows[0].(map[string]any); first["title"] != "RTL reversed" || first["newLabels"].([]any)[0] != "spoofed" {
		t.Errorf("CSV row 1: %v", first)
	}
	if second := rows[1].(map[string]any); second["title"] != "two lines" {
		t.Errorf("CSV row 2: %v", second)
	}
	if third := rows[2].(map[string]any); third["outcome"] != "failed" || third["errors"].([]any)[0].(map[string]any)["code"] != "invalid_title" {
		t.Errorf("CSV row 3: %v", third)
	}

	// MCP goes through the same rule.
	token := issueBody(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "mcp", "scopes": []string{"mcp", "issues:read", "issues:write"}}, "", "")
	cs := mcpConnect(t, owner.srv, token["secret"].(string))
	if _, msg := mcpCall(t, cs, "create_issue", map[string]any{"projectId": leafID(eng), "title": "nl\nx", "idempotencyKey": "k1"}, true); !strings.Contains(msg, "title: invalid_characters (Keep it on one line.)") {
		t.Errorf("MCP newline: %s", msg)
	}
}

func issueBody(t *testing.T, c *client, want int, method, path string, body any, tag, key string) map[string]any {
	t.Helper()
	out, _ := issueRequest(t, c, want, method, path, body, tag, key)
	return out
}

// ADR 0143 as applied by ADR 0173 (P17-002): a guest reads no name but their own, on every path a
// name could take. A member reads them all on the same paths.
func TestGuestsReadNoNames(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, workspace, _, ownerID := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	for id, name := range map[string]string{ownerID: "Olivia Owner", guestID: "Gina Guest", memberID: "Milo Member"} {
		if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET display_name = $1 WHERE id = $2", name, id); err != nil {
			t.Fatal(err)
		}
	}
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, eng, guestID, "guest-commenter")
	grantFixture(t, owner, eng, memberID, "contributor")
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": memberID, "label": "x"}}
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Shared", "assigneeIds": []string{ownerID, memberID},
		"description": document(paragraph(richText("Ask "), mention))}, "", "shared")
	path := workspace + "/issues/" + issue["id"].(string)
	issueBody(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText("Hello "), mention))}, issueTag(t, owner, path), "c1")
	issueBody(t, guest, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText("Mine")))}, issueTag(t, owner, path), "c2")
	mentionGuest := fieldObject{"type": "mention", "attrs": fieldObject{"id": guestID, "label": "x"}}
	issueBody(t, member, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(mentionGuest))}, issueTag(t, owner, path), "c3")
	issueBody(t, member, 200, "POST", path+"/approvals", nil, issueTag(t, owner, path), "")
	// Past 20,000 characters a search result's text comes from the index instead (ADR 0175).
	issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Longread",
		"description": document(paragraph(richText("Start "), mention, richText(strings.Repeat(" filler", 3000))))}, "", "long")
	view := issueBody(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Shared", "scope": "project", "scopeId": leafID(eng),
		"query": fieldObject{}, "display": fieldObject{"layout": "list", "grouping": "none"}}, "", "v1")

	reads := []string{path, path + "/comments", path + "/comments?order=newest", path + "/activity", path + "/approvals", path + "/markdown", workspace + "/people",
		workspace + "/notifications", workspace + "/search?q=milo", workspace + "/search?q=olivia&kind=user", workspace + "/views/" + view["id"].(string) + "/export.csv",
		workspace + "/search?q=shared&limit=8", workspace + "/search?q=ask&kind=issue", workspace + "/search?q=longread&limit=8",
		eng + "/assignable-users", workspace + "/views/" + view["id"].(string) + "/results"}
	read := func(c *client, path string) string {
		code, raw := rawRequest(t, c, "GET", path, "", nil)
		if code != 200 {
			t.Fatalf("GET %s: %d %s", path, code, raw)
		}
		return string(raw)
	}
	for _, path := range reads {
		if got := read(guest, path); strings.Contains(got, "Olivia") || strings.Contains(got, "Milo") {
			t.Errorf("guest reads a name at %s: %s", path, got)
		}
	}
	comments := issueBody(t, guest, 200, "GET", path+"/comments", nil, "", "")["items"].([]any)
	if first, own := comments[0].(map[string]any), comments[1].(map[string]any); first["authorName"] != tenancy.HiddenName || first["authorId"] != ownerID || own["authorName"] != "Gina Guest" {
		t.Errorf("comment authors: %v, %v", first, own)
	}
	if raw := read(guest, path+"/comments"); !strings.Contains(raw, `"label":"Name not shown"`) || !strings.Contains(raw, `"label":"Gina Guest"`) {
		t.Errorf("mentions: %s", raw)
	}
	// Search: the suggestions under the search field and the results page show a mention as the reader may see it, and
	// the name of someone mentioned finds nothing for a guest, so it cannot be guessed either (ADR 0173, ADR 0175).
	for _, query := range []string{"q=shared&limit=8", "q=ask&kind=issue"} {
		for who, want := range map[*client]string{guest: "Ask @" + tenancy.HiddenName, member: "Ask @Milo Member"} {
			items := issueBody(t, who, 200, "GET", workspace+"/search?"+query, nil, "", "")["items"].([]any)
			if len(items) != 1 || items[0].(map[string]any)["snippet"] != want {
				t.Errorf("search %s: %v, want the snippet %q", query, items, want)
			}
		}
	}
	for _, name := range []string{"milo", "Milo Member", "olivia"} {
		if out := issueBody(t, guest, 200, "GET", workspace+"/search?q="+url.QueryEscape(name), nil, "", ""); len(out["items"].([]any)) != 0 {
			t.Errorf("a guest finds %s: %v", name, out)
		}
	}
	if items, _ := inbox(t, guest, workspace, ""); len(items) != 1 || items[0]["actorName"] != tenancy.HiddenName {
		t.Errorf("guest inbox: %v", items)
	}
	// What a guest writes back keeps the people it mentions: names are stored, only not shown.
	own := comments[1].(map[string]any)
	issueBody(t, guest, 200, "PATCH", path+"/comments/"+own["id"].(string), fieldObject{"body": document(paragraph(mentionGuest, richText(" edited")))}, `"1"`, "")
	for path, want := range map[string][]string{path + "/comments": {"Olivia Owner", "Milo Member", "Gina Guest"}, path + "/approvals": {"Milo Member"},
		path + "/markdown": {"Olivia Owner", "Milo Member"}, workspace + "/search?q=olivia&kind=user": {"Olivia Owner"}} {
		got := read(member, path)
		for _, name := range want {
			if !strings.Contains(got, name) {
				t.Errorf("member misses %s at %s: %s", name, path, got)
			}
		}
	}

	// Presence: everyone is counted, but a guest hears no one else's name.
	watching, seen := openStream(t, guest, workspace), openStream(t, member, workspace)
	seen.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	watching.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	viewers := func(s *stream) string {
		for {
			if m := s.next("presence"); len(m["viewers"].([]any)) == 2 {
				raw, _ := json.Marshal(m["viewers"])
				return string(raw)
			}
		}
	}
	if got := viewers(watching); strings.Contains(got, "Milo") || !strings.Contains(got, "Gina Guest") || !strings.Contains(got, tenancy.HiddenName) {
		t.Errorf("guest's presence: %s", got)
	}
	if got := viewers(seen); !strings.Contains(got, "Gina Guest") || !strings.Contains(got, "Milo Member") {
		t.Errorf("member's presence: %s", got)
	}
}

// ADR 0173 (P24-001): deleting a comment blanks its earlier versions, and an export carries none.
func TestDeletedCommentTextIsGone(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Talk"}, "", "i")
	comments := workspace + "/issues/" + issue["id"].(string) + "/comments"
	post := func(key, text string) string {
		return issueBody(t, owner, 201, "POST", comments, fieldObject{"body": document(paragraph(richText(text)))}, `"1"`, key)["id"].(string)
	}
	gone, kept := post("c1", "first-hushed"), post("c2", "first-draft")
	issueBody(t, owner, 200, "PATCH", comments+"/"+gone, fieldObject{"body": document(paragraph(richText("second-hushed")))}, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", comments+"/"+gone, nil, `"2"`, "")
	issueBody(t, owner, 200, "PATCH", comments+"/"+kept, fieldObject{"body": document(paragraph(richText("final-text")))}, `"1"`, "")
	var revisions, blank int
	var stored string
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*), count(*) FILTER (WHERE body->'content' = '[]'), string_agg(body::text, ' ') FROM comment_revisions WHERE comment_id = $1`, gone).
		Scan(&revisions, &blank, &stored); err != nil || revisions != 2 || blank != 2 || strings.Contains(stored, "hushed") {
		t.Fatalf("revisions of the deleted comment: %d, %d blank, %s, %v", revisions, blank, stored, err)
	}
	// Edit history of a comment that is still there stays in the database.
	if n := countRows(t, d, `SELECT count(*) FROM comment_revisions WHERE comment_id = $1 AND body::text LIKE '%first-draft%'`, kept); n != 1 {
		t.Fatalf("history of the edited comment: %d", n)
	}
	code, export := rawRequest(t, owner, "GET", workspace+"/export", "", nil)
	if text := string(export); code != 200 || !strings.Contains(text, "final-text") || strings.Contains(text, "hushed") || strings.Contains(text, "first-draft") || strings.Contains(text, `"table":"comment_revisions"`) {
		t.Fatalf("export %d has earlier or deleted comment text, or lacks the current one", code)
	}
	if out := issueBody(t, owner, 422, "GET", workspace+"/export?format=bogus", nil, "", ""); fieldCode(out) != "format:invalid" {
		t.Errorf("unknown format: %v", out)
	}
}

// P18-010, P19-009: pickers show statuses and templates by name alone, so one list holds each name once.
func TestNamesInOneListAreUnique(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	input := func(name string) fieldObject { return fieldObject{"name": name, "type": "task", "title": "x"} }
	bug := issueBody(t, owner, 201, "POST", eng+"/templates", input("Bug"), "", "")
	chore := issueBody(t, owner, 201, "POST", eng+"/templates", input("Chore"), "", "")
	issueBody(t, owner, 201, "POST", ops+"/templates", input("Bug"), "", "") // another project's list
	if out := issueBody(t, owner, 409, "POST", eng+"/templates", input(" bUG "), "", ""); out["code"] != "name_taken" {
		t.Errorf("second template: %v", out)
	}
	if out := issueBody(t, owner, 409, "PUT", eng+"/templates/"+chore["id"].(string), input("BUG"), `"1"`, ""); out["code"] != "name_taken" {
		t.Errorf("renamed template: %v", out)
	}
	issueBody(t, owner, 200, "PUT", eng+"/templates/"+bug["id"].(string), input("BUG"), `"1"`, "")

	status := func(id, name string) fieldObject {
		return fieldObject{"id": id, "name": name, "category": "todo", "color": "#6b7280"}
	}
	flow := func(second string) fieldObject {
		return fieldObject{"name": "Flow", "definition": fieldObject{"initialStatus": "in-review", "transitions": []any{},
			"statuses": []any{status("in-review", "In review"), status("in-review-2", second)}}}
	}
	if out := issueBody(t, owner, 422, "POST", workspace+"/workflows", flow("in REVIEW "), "", "flow-1"); fieldCode(out) != "definition.statuses:duplicate" {
		t.Errorf("two statuses of one name: %v", out)
	}
	issueBody(t, owner, 201, "POST", workspace+"/workflows", flow("In QA"), "", "flow-2")
}
