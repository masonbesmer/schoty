//go:build integration

package httpserver_test

import (
	"encoding/json"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func itemIDs(page map[string]any) []string {
	ids := []string{}
	for _, item := range page["items"].([]any) {
		ids = append(ids, item.(map[string]any)["id"].(string))
	}
	return ids
}

func TestAuthorizedSearchCountsSnippetsAndPagination(t *testing.T) {
	t.Parallel()
	d, owner, workspace, foreignWorkspace, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	_, visibleUser := registerWorkspaceMember(t, owner, workspace, "candidate-visible@example.test", "member")
	_, hiddenUser := registerWorkspaceMember(t, owner, workspace, "candidate-hidden@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "visible", "VIS", "Quartz Visible")
	hiddenProject := createProjectFixture(t, owner, workspace, "hidden", "SECRETKEY", "Quartz Hidden")
	otherProject := createProjectFixture(t, owner, foreignWorkspace, "outside", "OUT", "Quartz Outside")
	grant := grantFixture(t, owner, project, readerID, "viewer")
	grantFixture(t, owner, project, visibleUser, "contributor")
	grantFixture(t, owner, hiddenProject, hiddenUser, "contributor")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET display_name=CASE WHEN id=$1 THEN 'Quartz Visible Candidate' ELSE 'Quartz Hidden Candidate' END WHERE id IN ($1,$2)`, visibleUser, hiddenUser); err != nil {
		t.Fatal(err)
	}
	hidden, _ := createGraphIssue(t, owner, workspace, hiddenProject, "Quartz-hidden-issue", nil)
	createGraphIssue(t, owner, foreignWorkspace, otherProject, "Quartz-foreign-issue", nil)
	trashed, trashedPath := createGraphIssue(t, owner, workspace, project, "Quartz-trashed", nil)
	issueRequest(t, owner, 204, "DELETE", trashedPath, nil, `"1"`, "trash-search")
	ref := fieldObject{"type": "issueRef", "attrs": fieldObject{"id": hidden["id"], "key": "forged-term"}}
	body := document(paragraph(richText("Searchable quartz body"), ref))
	first, _ := createGraphIssue(t, owner, workspace, project, "Quartz-first", fieldObject{"description": body})
	second, _ := createGraphIssue(t, owner, workspace, project, "Quartz-second", nil)
	visibleLabel, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"projectId": leafID(project), "name": "Quartz Visible Label"}, "", "")
	hiddenLabel, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"projectId": leafID(hiddenProject), "name": "Quartz Hidden Label"}, "", "")

	search := func(c *client, term, kind string, limit string, want int) fieldObject {
		t.Helper()
		query := url.Values{"q": {term}, "limit": {limit}}
		if kind != "" {
			query.Set("kind", kind)
		}
		page, _ := issueRequest(t, c, want, "GET", workspace+"/search?"+query.Encode(), nil, "", "")
		return page
	}
	page := search(reader, "quartz", "issue", "1", 200)
	if page["total"] != float64(2) || len(itemIDs(page)) != 1 || page["nextCursor"] == nil {
		t.Fatalf("incorrect initial search page: %v", page)
	}
	nextQuery := url.Values{"q": {"quartz"}, "kind": {"issue"}, "limit": {"1"}, "cursor": {page["nextCursor"].(string)}}
	next, _ := issueRequest(t, reader, 200, "GET", workspace+"/search?"+nextQuery.Encode(), nil, "", "")
	actual := append(itemIDs(page), itemIDs(next)...)
	slices.Sort(actual)
	want := []string{first["id"].(string), second["id"].(string)}
	slices.Sort(want)
	if !slices.Equal(actual, want) || next["total"] != float64(2) || next["nextCursor"] != nil {
		t.Fatalf("authorization affected search pagination: %v", next)
	}
	for _, p := range []fieldObject{page, next} {
		raw, _ := json.Marshal(p)
		for _, private := range []any{hidden["id"], hidden["key"], trashed["id"], "forged-term", "Quartz-hidden-issue"} {
			if strings.Contains(string(raw), private.(string)) {
				t.Fatalf("search disclosed %q", private)
			}
		}
	}
	if got := search(reader, hidden["key"].(string), "issue", "50", 200); got["total"] != float64(0) {
		t.Fatal("nested reference entered the search index")
	}
	if got := search(reader, "searchable quartz body", "issue", "50", 200); !slices.Equal(itemIDs(got), []string{first["id"].(string)}) {
		t.Fatalf("authored issue text did not enter search: %v", got)
	}
	if got := search(reader, first["key"].(string), "issue", "50", 200); !slices.Equal(itemIDs(got), []string{first["id"].(string)}) {
		t.Fatal("issue key search did not return the canonical issue")
	}
	// A bare number finds that issue number in readable projects only (A17-13): VIS-1 is trashed and
	// SECRETKEY-1 is in a project the reader cannot see, so "1" finds nothing.
	number := strings.TrimPrefix(first["key"].(string), "VIS-")
	for _, term := range []string{number, "#" + number} {
		if got := search(reader, term, "issue", "50", 200); len(itemIDs(got)) == 0 || itemIDs(got)[0] != first["id"].(string) {
			t.Fatalf("number search %q did not put the issue first: %v", term, got)
		}
	}
	if got := search(reader, "1", "issue", "50", 200); got["total"] != float64(0) {
		t.Fatalf("number search found a trashed or unreadable issue: %v", got)
	}
	for _, tc := range []struct{ kind, id string }{{"project", leafID(project)}, {"label", visibleLabel["id"].(string)}, {"user", visibleUser}} {
		got := search(reader, "quartz", tc.kind, "50", 200)
		if got["total"] != float64(1) || !slices.Equal(itemIDs(got), []string{tc.id}) {
			t.Fatalf("%s search disclosed a private candidate: %v (hidden label %s)", tc.kind, got, hiddenLabel["id"])
		}
	}
	nextQuery.Set("q", "different")
	issueRequest(t, reader, 400, "GET", workspace+"/search?"+nextQuery.Encode(), nil, "", "")
	search(reader, "  ", "issue", "50", 422)
	workspaceRequest(t, owner, 204, "DELETE", project+"/grants/"+grant, nil, workspacePrecondition(workspaceVersion(t, owner, project)))
	if got := search(reader, "quartz", "issue", "50", 200); got["total"] != float64(0) || len(itemIDs(got)) != 0 {
		t.Fatal("search ignored grant revocation in the same session")
	}
}

// Comment text finds its issue (ADR 0110), only where the issue itself is readable and the comment is live; the
// comment's mention labels and references are not indexed.
func TestCommentTextSearch(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "comment-reader@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "said", "SAID", "Said")
	hiddenProject := createProjectFixture(t, owner, workspace, "unsaid", "UNSAID", "Unsaid")
	grantFixture(t, owner, project, readerID, "viewer")
	visible, visiblePath := createGraphIssue(t, owner, workspace, project, "Plain-title", nil)
	_, hiddenPath := createGraphIssue(t, owner, workspace, hiddenProject, "Other-title", nil)
	_, trashedPath := createGraphIssue(t, owner, workspace, project, "Trashed-title", nil)
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": readerID, "label": "Labelonly"}}
	comment, _ := issueRequest(t, owner, 201, "POST", visiblePath+"/comments",
		fieldObject{"body": document(paragraph(richText("Zirconium fails with errYearTooLarge "), mention))}, `"1"`, "said-1")
	issueRequest(t, owner, 201, "POST", hiddenPath+"/comments", fieldObject{"body": document(paragraph(richText("Zirconium unsaid")))}, `"1"`, "unsaid-1")
	issueRequest(t, owner, 201, "POST", trashedPath+"/comments", fieldObject{"body": document(paragraph(richText("Zirconium trashed")))}, `"1"`, "trashed-1")
	trashed, _ := issueRequest(t, owner, 200, "GET", trashedPath, nil, "", "")
	issueRequest(t, owner, 204, "DELETE", trashedPath, nil, `"`+strconv.Itoa(int(trashed["version"].(float64)))+`"`, "trash-said")
	search := func(term string) []string {
		t.Helper()
		page, _ := issueRequest(t, reader, 200, "GET", workspace+"/search?"+url.Values{"q": {term}, "kind": {"issue"}}.Encode(), nil, "", "")
		return itemIDs(page)
	}
	for _, term := range []string{"zirconium", "errYearTooLarge"} {
		if got := search(term); !slices.Equal(got, []string{visible["id"].(string)}) {
			t.Fatalf("comment search %q: %v", term, got)
		}
	}
	if got := search("Labelonly"); len(got) != 0 {
		t.Fatalf("a mention label was searched: %v", got)
	}
	issueRequest(t, owner, 204, "DELETE", visiblePath+"/comments/"+comment["id"].(string), nil, `"1"`, "")
	if got := search("zirconium"); len(got) != 0 {
		t.Fatalf("a deleted comment was searched: %v", got)
	}
}

// A result says its status and project, and its snippet reads as the reader may see the description: around the searched
// word, with "…" where it is cut, mentions as names, and references only where the issue is readable (ADR 0175).
func TestSearchResultDetails(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "detail-reader@example.test", "member")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET display_name='Detail Reader' WHERE id=$1`, readerID); err != nil {
		t.Fatal(err)
	}
	project := createProjectFixture(t, owner, workspace, "detail", "DET", "Detail Project")
	hiddenProject := createProjectFixture(t, owner, workspace, "undetail", "UNDET", "Undetail Project")
	grantFixture(t, owner, project, readerID, "viewer")
	readable, _ := createGraphIssue(t, owner, workspace, project, "Referenced", nil)
	hidden, _ := createGraphIssue(t, owner, workspace, hiddenProject, "Hidden-title", nil)
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": readerID, "label": "Stale label"}}
	ref := func(issue fieldObject) fieldObject {
		return fieldObject{"type": "issueRef", "attrs": fieldObject{"id": issue["id"], "key": issue["key"]}}
	}
	long := strings.Repeat("filler words before ", 30)
	issue, _ := createGraphIssue(t, owner, workspace, project, "Tungsten", fieldObject{"description": document(
		paragraph(richText("Reported by "), mention, richText(", see "), ref(readable), richText(" and "), ref(hidden), richText(".")),
		paragraph(richText(long+"then molybdenum and "+long)))})
	label, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"projectId": leafID(project), "name": "Tungsten label"}, "", "")
	shared, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"name": "Tungsten shared"}, "", "")
	result := func(c *client, term, id string) fieldObject {
		t.Helper()
		page, _ := issueRequest(t, c, 200, "GET", workspace+"/search?"+url.Values{"q": {term}}.Encode(), nil, "", "")
		for _, item := range page["items"].([]any) {
			if item.(map[string]any)["id"] == id {
				return item.(map[string]any)
			}
		}
		t.Fatalf("%q did not find %s: %v", term, id, page)
		return nil
	}
	id := issue["id"].(string)
	got := result(reader, "tungsten", id)
	status, _ := got["status"].(map[string]any)
	if got["projectName"] != "Detail Project" || status["id"] != issue["status"] || status["name"] == "" || status["category"] == "" {
		t.Fatalf("no project or status on a result: %v", got)
	}
	start := "Reported by @Detail Reader, see " + readable["key"].(string) + " and "
	snippet := got["snippet"].(string)
	if !strings.HasPrefix(snippet, start+"Unavailable reference. filler words") || !strings.HasSuffix(snippet, "…") {
		t.Fatalf("snippet for a reader: %q", snippet)
	}
	if snippet := result(owner, "tungsten", id)["snippet"].(string); !strings.HasPrefix(snippet, start+hidden["key"].(string)+". filler") {
		t.Fatalf("snippet for the owner: %q", snippet)
	}
	snippet = result(reader, "molybdenum", id)["snippet"].(string)
	if !strings.HasPrefix(snippet, "…") || !strings.HasSuffix(snippet, "…") || !strings.Contains(snippet, "then molybdenum and filler") {
		t.Fatalf("snippet around a later match: %q", snippet)
	}
	if got := result(reader, "tungsten", label["id"].(string)); got["projectName"] != "Detail Project" {
		t.Fatalf("a project label without its project: %v", got)
	}
	if got := result(reader, "tungsten", shared["id"].(string)); got["projectName"] != nil || got["status"] != nil {
		t.Fatalf("a workspace label with a project: %v", got)
	}
}

func TestIssueQueryTypedFiltersAndStableSorting(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	estimate := createFieldFixture(t, owner, workspace, fieldObject{"name": "Estimate", "kind": "decimal", "active": true})
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": estimate, "required": false})
	label, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"name": "On deck"}, "", "")
	create := func(name, due, decimal string, labels bool) map[string]any {
		t.Helper()
		fields := fieldObject{"title": "Same-name", "priority": "high"}
		if due != "" {
			fields["dueDate"] = due
		}
		if decimal != "" {
			fields["customFields"] = []fieldObject{{"fieldId": estimate, "value": fieldObject{"decimal": decimal}}}
		}
		if labels {
			fields["labelIds"] = []any{label["id"]}
		}
		data, _ := createGraphIssue(t, owner, workspace, project, name, fields)
		return data
	}
	a := create("a", "2026-12-17", "10", true)
	b := create("b", "2026-12-17", "2", true)
	c := create("c", "", "", true)
	create("d", "2026-12-01", "5", false)
	query := fieldObject{
		"filter": fieldObject{"kind": "and", "children": []fieldObject{
			{"kind": "project", "id": leafID(project)}, {"kind": "status", "value": "backlog"}, {"kind": "label", "id": label["id"]},
			{"kind": "not", "children": []fieldObject{{"kind": "priority", "value": "low"}}},
		}},
		"sort": fieldObject{"field": "due-date", "direction": "asc"},
	}
	var ids []string
	path := workspace + "/issues/query?limit=1"
	for i := range 3 {
		page, _ := issueRequest(t, owner, 200, "POST", path, query, "", "")
		if page["total"] != float64(3) {
			t.Fatalf("invalid filter total: %v", page)
		}
		ids = append(ids, itemIDs(page)...)
		if i == 2 {
			if page["nextCursor"] != nil {
				t.Fatal("last page included a cursor")
			}
		} else {
			path = workspace + "/issues/query?limit=1&cursor=" + url.QueryEscape(page["nextCursor"].(string))
		}
	}
	if !slices.Equal(ids, []string{a["id"].(string), b["id"].(string), c["id"].(string)}) {
		t.Fatalf("unstable sort or null ordering: %v", ids)
	}
	query["sort"] = fieldObject{"field": "custom-field", "fieldId": estimate, "direction": "asc"}
	page, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/query", query, "", "")
	if !slices.Equal(itemIDs(page), []string{b["id"].(string), a["id"].(string), c["id"].(string)}) {
		t.Fatalf("decimal key sorted lexically: %v", page)
	}
	page, _ = issueRequest(t, owner, 200, "POST", workspace+"/issues/query?limit=1", query, "", "")
	path = workspace + "/issues/query?limit=1&cursor=" + url.QueryEscape(page["nextCursor"].(string))
	page, _ = issueRequest(t, owner, 200, "POST", path, query, "", "")
	if !slices.Equal(itemIDs(page), []string{a["id"].(string)}) {
		t.Fatalf("decimal cursor skipped the next issue: %v", page)
	}
	query["filter"] = fieldObject{"kind": "and", "children": []fieldObject{
		{"kind": "custom-field", "id": estimate, "operator": "lte", "value": "2.5"}, {"kind": "due-date", "operator": "gte", "value": "2026-12-10"},
	}}
	page, _ = issueRequest(t, owner, 200, "POST", workspace+"/issues/query", query, "", "")
	if !slices.Equal(itemIDs(page), []string{b["id"].(string)}) {
		t.Fatalf("typed filter selected wrong issues: %v", page)
	}
	for _, bad := range []fieldObject{
		{"filter": fieldObject{"kind": "priority", "value": "high' OR TRUE"}},
		{"filter": fieldObject{"kind": "not", "children": []fieldObject{}}},
		{"filter": fieldObject{"kind": "custom-field", "id": estimate, "operator": "contains", "value": "2"}},
		{"sort": fieldObject{"field": "i.id; select", "direction": "asc"}},
	} {
		issueRequest(t, owner, 422, "POST", workspace+"/issues/query", bad, "", "")
	}
	deep := fieldObject{"kind": "priority", "value": "high"}
	for range 12 {
		deep = fieldObject{"kind": "not", "children": []fieldObject{deep}}
	}
	issueRequest(t, owner, 422, "POST", workspace+"/issues/query", fieldObject{"filter": deep}, "", "")
	longTitle, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues",
		fieldObject{"projectId": leafID(project), "title": strings.Repeat("<", 500)}, "", "long-title")
	titleSort := fieldObject{"sort": fieldObject{"field": "title", "direction": "asc"}}
	page, _ = issueRequest(t, owner, 200, "POST", workspace+"/issues/query?limit=1", titleSort, "", "")
	if !slices.Equal(itemIDs(page), []string{longTitle["id"].(string)}) {
		t.Fatalf("incorrect first title page: %v", page)
	}
	path = workspace + "/issues/query?limit=1&cursor=" + url.QueryEscape(page["nextCursor"].(string))
	issueRequest(t, owner, 200, "POST", path, titleSort, "", "")
}

func TestSavedViewOwnershipAndPermissionRecheck(t *testing.T) {
	t.Parallel()
	_, owner, workspace, foreignWorkspace, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	lead, leadID := registerWorkspaceMember(t, owner, workspace, "lead@example.test", "member")
	visible := createProjectFixture(t, owner, workspace, "visible", "VIS", "Visible")
	grantFixture(t, owner, visible, memberID, "contributor")
	grantFixture(t, owner, visible, leadID, "manager")
	secret := createProjectFixture(t, owner, workspace, "secret", "SEC", "Secret")
	guestGrant := grantFixture(t, owner, visible, guestID, "viewer")
	known, _ := createGraphIssue(t, owner, workspace, visible, "Visible", nil)
	createGraphIssue(t, owner, workspace, secret, "Private", nil)
	input := func(name, scope string, scopeID *string, query fieldObject) fieldObject {
		body := fieldObject{"name": name, "scope": scope, "query": query}
		if scopeID != nil {
			body["scopeId"] = *scopeID
		}
		return body
	}
	views := workspace + "/views"
	create := func(c *client, body fieldObject, key string, want int) fieldObject {
		t.Helper()
		value, _ := issueRequest(t, c, want, "POST", views, body, "", key)
		return value
	}
	personal := input("Private view", "personal", nil, fieldObject{})
	private := create(member, personal, "private", 201)
	if private["ownerId"] != memberID || private["canEdit"] != true {
		t.Fatal("server did not bind ownership to the actor")
	}
	if retry := create(member, personal, "private", 201); retry["id"] != private["id"] {
		t.Fatal("view retry changed identity")
	}
	issueRequest(t, owner, 404, "GET", views+"/"+private["id"].(string), nil, "", "")
	issueRequest(t, owner, 404, "GET", foreignWorkspace+"/views/"+private["id"].(string), nil, "", "")
	visibleID := leafID(visible)
	projectInput := input("Shared project", "project", &visibleID, fieldObject{"filter": fieldObject{"kind": "or", "children": []fieldObject{
		{"kind": "project", "id": visibleID}, {"kind": "project", "id": leafID(secret)},
	}}})
	create(member, projectInput, "unwritable", 403)
	shared := create(owner, projectInput, "shared", 201)
	sharedPath := views + "/" + shared["id"].(string)
	page, _ := issueRequest(t, member, 200, "GET", sharedPath, nil, "", "")
	if page["canEdit"] != false || page["query"] != nil {
		t.Fatalf("shared query projection exposed inaccessible inputs: %v", page)
	}
	page, _ = issueRequest(t, guest, 200, "GET", sharedPath+"/results", nil, "", "")
	if page["total"] != float64(1) || !slices.Equal(itemIDs(page), []string{known["id"].(string)}) {
		t.Fatalf("shared view gave elevated issue access or dropped the visible OR branch: %v", page)
	}
	issueRequest(t, member, 403, "PUT", sharedPath, projectInput, `"1"`, "")
	issueRequest(t, lead, 422, "PUT", sharedPath, projectInput, `"1"`, "")
	updated := input("Edited by the project manager", "project", &visibleID, fieldObject{})
	issueRequest(t, lead, 200, "PUT", sharedPath, updated, `"1"`, "")
	issueRequest(t, owner, 412, "DELETE", sharedPath, nil, `"1"`, "")
	// The team scope is gone (ADR 0083).
	create(lead, input("Team board", "team", &visibleID, fieldObject{}), "team-removed", 422)
	workspaceView := create(owner, input("Workspace board", "workspace", nil, fieldObject{}), "workspace", 201)
	issueRequest(t, guest, 404, "GET", views+"/"+workspaceView["id"].(string), nil, "", "")
	// The guest reads the visible project's default board (ADR 0083) and the shared view, nothing else.
	list, _ := issueRequest(t, guest, 200, "GET", views+"?limit=2", nil, "", "")
	if !slices.Equal(itemIDs(list), []string{defaultBoard(t, owner, workspace, visible)["id"].(string), shared["id"].(string)}) || list["nextCursor"] != nil {
		t.Fatalf("inaccessible scopes changed guest view pagination: %v", list)
	}
	workspaceRequest(t, owner, 204, "DELETE", visible+"/grants/"+guestGrant, nil, workspacePrecondition(workspaceVersion(t, owner, visible)))
	issueRequest(t, guest, 404, "GET", sharedPath+"/results", nil, "", "")
	issueRequest(t, lead, 204, "DELETE", sharedPath, nil, `"2"`, "")
	issueRequest(t, owner, 404, "GET", sharedPath, nil, "", "")
}
