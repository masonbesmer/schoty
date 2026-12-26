//go:build integration

package httpserver_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
)

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// publicGet fetches a public board as an anonymous client from addr (X-Forwarded-For
// through the trusted loopback proxy), optionally sending a cookie that must be ignored.
func publicGet(t *testing.T, srv *httptest.Server, path, addr, cookie string) (int, map[string]any, string, http.Header) {
	t.Helper()
	req, _ := http.NewRequest("GET", srv.URL+path, nil)
	req.Header.Set("X-Forwarded-For", addr)
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	return res.StatusCode, body, string(raw), res.Header
}

func publicTitles(body map[string]any) []string {
	var out []string
	for _, issue := range body["issues"].([]any) {
		out = append(out, issue.(map[string]any)["title"].(string))
	}
	return out
}

func TestPublicBoards(t *testing.T) {
	t.Parallel()
	logs := &lockedBuffer{}
	loopback := []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")}
	storage, err := attachment.Open(t.TempDir(), 1<<20, 10<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	web := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>Schoty</title>")}}
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{PublicBoards: true, Log: slog.New(slog.NewTextHandler(logs, nil)),
		Sec: httpserver.Security{TrustedProxies: loopback}, Attachments: storage, Web: web})
	srv := owner.srv
	admin, adminID := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	manager, managerID := registerWorkspaceMember(t, owner, a, "manager@example.test", "member")
	contributor, contributorID := registerWorkspaceMember(t, owner, a, "contributor@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	eng := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering Confidential")
	other := createProjectFixture(t, owner, a, "ops", "OPS", "Operations")
	managerGrant := grantFixture(t, owner, eng, managerID, "manager")
	grantFixture(t, owner, eng, contributorID, "contributor")
	grantFixture(t, owner, eng, viewerID, "viewer")
	grantFixture(t, owner, eng, guestID, "viewer")

	label, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(eng), "name": "Roadmap"}, "", "")
	create := func(project, title string, extra fieldObject) string {
		extra["projectId"], extra["title"] = leafID(project), title
		row, _ := issueRequest(t, owner, 201, "POST", a+"/issues", extra, "", "create-"+strings.ReplaceAll(title, " ", "-"))
		return row["id"].(string)
	}
	one := create(eng, "Published one", fieldObject{"priority": "high", "assigneeIds": []string{managerID}, "labelIds": []any{label["id"]},
		"startDate": "2026-12-01", "dueDate": "2026-12-20",
		"description": json.RawMessage(`{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"SECRET-DESCRIPTION"}]}]}`)})
	two := create(eng, "Published two", fieldObject{})
	three := create(eng, "Published three", fieldObject{})
	hidden := create(eng, "Unpublished sibling", fieldObject{})
	elsewhere := create(other, "Other project issue", fieldObject{})
	issueRequest(t, owner, 201, "POST", a+"/issues/"+one+"/comments", fieldObject{"body": document(paragraph(richText("SECRET-COMMENT")))}, `"1"`, "c1")
	issueTag := func(id string) string {
		_, res := issueRequest(t, owner, 200, "GET", a+"/issues/"+id, nil, "", "")
		return res.Header.Get("ETag")
	}
	issueRequest(t, owner, 201, "POST", a+"/issues/"+one+"/relations", fieldObject{"issueId": hidden, "kind": "blocks"}, issueTag(one), "r1")
	// An attachment and a custom field value on a published issue.
	file := []byte("SECRET-ATTACHMENT-CONTENT")
	asset, _ := issueRequest(t, owner, 201, "POST", a+"/issues/"+one+"/attachments/initiate", attachmentInput("SECRET-ATTACHMENT.txt", file), issueTag(one), "att")
	assetPath := a + "/issues/" + one + "/attachments/" + asset["id"].(string)
	uploadFixture(t, owner, assetPath, `"1"`, file, 200)
	issueRequest(t, owner, 200, "POST", assetPath+"/complete", nil, `"2"`, "complete")
	secretField := createFieldFixture(t, owner, a, fieldObject{"name": "SECRET-FIELD-NAME", "kind": "short-text", "active": true, "maxLength": 100})
	setProjectType(t, owner, eng, "task", true, fieldObject{"fieldId": secretField, "required": false})
	issueRequest(t, owner, 200, "PATCH", a+"/issues/"+one, fieldObject{"customFields": []fieldObject{
		{"fieldId": secretField, "value": fieldObject{"text": "SECRET-FIELD-VALUE"}}}}, issueTag(one), "")
	if row, _ := issueRequest(t, owner, 200, "GET", a+"/issues/"+one, nil, "", ""); issueField(row, secretField)["text"] != "SECRET-FIELD-VALUE" {
		t.Fatalf("custom field fixture: %v", row)
	}
	trashed := create(eng, "Trashed issue", fieldObject{})
	issueRequest(t, owner, 204, "DELETE", a+"/issues/"+trashed, nil, `"1"`, "trash-fixture")

	pubs := eng + "/publications"
	input := func(fields []string, ids ...string) fieldObject {
		return fieldObject{"name": "Public roadmap", "layout": "board", "fields": fields, "issueIds": ids, "slug": "eng-roadmap"}
	}
	setPublicBoards := func(value string) {
		workspaceRequest(t, owner, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": value}, workspacePrecondition(workspaceVersion(t, owner, a)))
	}

	// The workspace setting starts off: nobody may publish.
	if workspace, _ := workspaceRequest(t, owner, 200, "GET", a, nil, nil); workspace["publicBoards"] != "off" {
		t.Fatalf("default setting: %v", workspace)
	}
	issueRequest(t, owner, 403, "POST", pubs, input([]string{"status"}, one), "", "")
	workspaceRequest(t, owner, 422, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "everyone"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	workspaceRequest(t, manager, 403, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "managers"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	workspaceRequest(t, admin, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "admins"}, workspacePrecondition(workspaceVersion(t, owner, a)))

	// admins: project managers, contributors, viewers and guests may not; other workspaces see nothing.
	for _, c := range []*client{manager, contributor, viewer, guest} {
		issueRequest(t, c, 403, "POST", pubs, input([]string{"status"}, one), "", "")
		issueRequest(t, c, 403, "GET", pubs, nil, "", "")
	}
	issueRequest(t, outsider, 404, "POST", pubs, input([]string{"status"}, one), "", "")
	issueRequest(t, outsider, 404, "GET", pubs, nil, "", "")
	for _, bad := range []fieldObject{
		input([]string{"status"}, one, elsewhere),                                        // issue of another project
		input([]string{"status"}, one, one),                                              // duplicate
		input([]string{"key"}, one),                                                      // board without status
		input([]string{"status", "description"}, one),                                    // unknown field
		input([]string{"status", "status"}, one),                                         // duplicate field
		{"name": " ", "layout": "list", "fields": []string{}, "issueIds": []string{one}}, // blank name
		{"name": "x", "layout": "grid", "fields": []string{}, "issueIds": []string{one}}, // unknown layout
		{"name": "x", "layout": "list", "fields": []string{}, "issueIds": []string{one}, "slug": "No"},
		{"name": "x", "layout": "list", "fields": []string{}, "issueIds": []string{"00000000-0000-4000-8000-000000000000"}},
	} {
		if code, body, _ := admin.do("POST", pubs, mustJSON(t, bad), sameOrigin); code != 422 || body["code"] != "invalid_publication" {
			t.Fatalf("invalid input %v: %d %v", bad, code, body)
		}
	}
	// A trashed issue cannot be published; the problem names it.
	if code, body, _ := admin.do("POST", pubs, mustJSON(t, input([]string{"status"}, one, trashed)), sameOrigin); code != 422 ||
		body["code"] != "invalid_publication" || mustJSON(t, body["fieldErrors"]) != mustJSON(t, []fieldObject{{"field": "issueIds", "code": "not_publishable", "message": trashed}}) {
		t.Fatalf("trashed issue: %d %v", code, body)
	}
	tooMany := make([]string, 501)
	for i := range tooMany {
		tooMany[i] = one
	}
	issueRequest(t, admin, 422, "POST", pubs, fieldObject{"name": "x", "layout": "list", "fields": []string{}, "issueIds": tooMany}, "", "")

	created, res := issueRequest(t, admin, 201, "POST", pubs, input([]string{"key", "status"}, one, two, three), "", "")
	pub := created["publication"].(map[string]any)
	path := pubs + "/" + pub["id"].(string)
	publicURL := created["url"].(string)
	token := strings.TrimPrefix(publicURL, origin+"/p/")
	if res.Header.Get("ETag") != `"1"` || !strings.HasPrefix(token, "schoty_pub_") || len(token) != 54 || strings.Contains(mustJSON(t, pub), token) || pub["active"] != true ||
		pub["indexable"] != false || pub["slug"] != "eng-roadmap" || len(pub["issueIds"].([]any)) != 3 {
		t.Fatalf("created publication: %v %q", created, res.Header.Get("ETag"))
	}
	if got, _ := issueRequest(t, owner, 200, "GET", path, nil, "", ""); mustJSON(t, got) != mustJSON(t, pub) {
		t.Fatalf("GET differs from create: %v", got)
	}
	if list, _ := issueRequest(t, owner, 200, "GET", pubs, nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("list: %v", list)
	}
	// Other workspace's routes: the project and publication are not there.
	issueRequest(t, owner, 404, "GET", b+"/projects/"+leafID(eng)+"/publications/"+pub["id"].(string), nil, "", "")
	issueRequest(t, outsider, 404, "GET", path, nil, "", "")
	putInput := input([]string{"status"}, one)
	putInput["active"] = true
	issueRequest(t, outsider, 404, "PUT", path, putInput, `"1"`, "")
	issueRequest(t, outsider, 404, "POST", path+"/rotate-token", nil, `"1"`, "")
	issueRequest(t, outsider, 404, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, manager, 403, "GET", path, nil, "", "")
	issueRequest(t, contributor, 403, "PUT", path, putInput, `"1"`, "")
	issueRequest(t, viewer, 403, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, guest, 403, "POST", path+"/rotate-token", nil, `"1"`, "")

	board := "/api/v4/public/boards/" + token
	bySlug := "/api/v4/public/boards/s/eng-roadmap"
	const addr = "198.51.100.1"
	expect := func(path string, want ...string) map[string]any {
		t.Helper()
		code, body, _, _ := publicGet(t, srv, path, addr, "")
		if want == nil {
			if code != 404 || body["code"] != "not_found" {
				t.Fatalf("GET %s: %d %v, want 404", path, code, body)
			}
			return body
		}
		if code != 200 || !slices.Equal(publicTitles(body), want) {
			t.Fatalf("GET %s: %d %v, want %v", path, code, body, want)
		}
		return body
	}

	// Projection: only listed issues, title plus allowlisted fields; cookies ignored and none set.
	code, body, raw, header := publicGet(t, srv, board, addr, owner.cookie)
	if code != 200 || header.Get("Set-Cookie") != "" || header.Get("Cache-Control") != "no-store" ||
		header.Get("X-Robots-Tag") != "noindex, nofollow" || header.Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(header.Get("Content-Security-Policy"), "default-src 'none'") || header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("public response: %d %v %v", code, header, body)
	}
	if body["name"] != "Public roadmap" || body["workspaceName"] != "Primary" || body["layout"] != "board" || mustJSON(t, body["fields"]) != `["key","status"]` ||
		!slices.Equal(publicTitles(body), []string{"Published one", "Published two", "Published three"}) {
		t.Fatalf("public board: %v", body)
	}
	first := body["issues"].([]any)[0].(map[string]any)
	if !slices.Equal(slices.Sorted(maps.Keys(first)), []string{"key", "status", "title"}) || !strings.HasPrefix(first["key"].(string), "ENG-") ||
		first["status"].(map[string]any)["name"] != "Backlog" {
		t.Fatalf("public issue: %v", first)
	}
	for _, secret := range []string{"SECRET", "Unpublished", "Other project", "Confidential", "example.test", one, two, hidden, leafID(eng), leafID(a),
		ownerID, managerID, pub["id"].(string), "Roadmap", "high", "2026-12", asset["id"].(string), secretField, "Invitee"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("public board leaks %q: %s", secret, raw)
		}
	}
	if _, forged, _, _ := publicGet(t, srv, board, addr, "schoty_session=forged"); mustJSON(t, forged) != mustJSON(t, body) {
		t.Fatal("a cookie changed the public response")
	}
	if _, slugBody, _, _ := publicGet(t, srv, bySlug, addr, ""); mustJSON(t, slugBody) != mustJSON(t, body) {
		t.Fatalf("slug board differs: %v", slugBody)
	}
	expect("/api/v4/public/boards/not-a-token")
	expect("/api/v4/public/boards/schoty_pub_" + strings.Repeat("A", 43))
	expect("/api/v4/public/boards/" + strings.Repeat("A", 43))
	expect("/api/v4/public/boards/s/unknown-slug")

	// Slugs are unique on the instance.
	setPublicBoardsIn := func(workspace string) {
		workspaceRequest(t, owner, 200, "PATCH", workspace, map[string]string{"name": "Second Workspace", "publicBoards": "admins"}, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	}
	setPublicBoardsIn(b)
	bProject := createProjectFixture(t, owner, b, "b-eng", "BEN", "B project")
	if code, body, _ := owner.do("POST", bProject+"/publications", mustJSON(t, fieldObject{"name": "B", "layout": "list", "fields": []string{}, "issueIds": []string{}, "slug": "eng-roadmap"}), sameOrigin); code != 409 || body["code"] != "slug_taken" {
		t.Fatalf("duplicate slug: %d %v", code, body)
	}

	// Delegated to managers: the manager edits and becomes the publisher; all fields shown.
	// A guest holding a (stale) manager grant still may not.
	setPublicBoards("managers")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE project_grants SET role = 'manager' WHERE user_id = $1`, guestID); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, guest, 404, "POST", pubs, input([]string{"status"}, one), "", "")
	issueRequest(t, guest, 404, "GET", path, nil, "", "")
	all := []string{"key", "status", "priority", "labels", "startDate", "dueDate", "assignees"}
	listInput := fieldObject{"name": "Public roadmap", "layout": "list", "fields": all, "issueIds": []string{one, two, three}, "slug": "eng-roadmap", "active": true}
	issueRequest(t, manager, 428, "PUT", path, listInput, "", "")
	issueRequest(t, manager, 412, "PUT", path, listInput, `"7"`, "")
	updated, res := issueRequest(t, manager, 200, "PUT", path, listInput, `"1"`, "")
	if updated["publisherId"] != managerID || updated["layout"] != "list" || res.Header.Get("ETag") != `"2"` {
		t.Fatalf("update: %v", updated)
	}
	body = expect(board, "Published one", "Published two", "Published three")
	first = body["issues"].([]any)[0].(map[string]any)
	if mustJSON(t, first["labels"]) != `["Roadmap"]` || mustJSON(t, first["assignees"]) != `["Invitee"]` || first["priority"] != "high" ||
		first["startDate"] != "2026-12-01" || first["dueDate"] != "2026-12-20" || len(first) != 8 {
		t.Fatalf("all fields: %v", first)
	}
	if second := body["issues"].([]any)[1].(map[string]any); second["startDate"] != nil || mustJSON(t, second["labels"]) != `[]` {
		t.Fatalf("empty fields: %v", second)
	}
	_, _, raw, _ = publicGet(t, srv, board, addr, "")
	for _, secret := range []string{"SECRET", "example.test", managerID, "Unpublished", asset["id"].(string), secretField} {
		if strings.Contains(raw, secret) {
			t.Fatalf("all-field board leaks %q: %s", secret, raw)
		}
	}

	// Removed from the list, moved to another project, trashed: gone on the next request.
	tagOf := func() string {
		_, res := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		return res.Header.Get("ETag")
	}
	listInput["issueIds"] = []string{one, two}
	issueRequest(t, manager, 200, "PUT", path, listInput, `"2"`, "")
	expect(board, "Published one", "Published two")
	issueRequest(t, owner, 200, "POST", a+"/issues/"+two+"/move", fieldObject{"projectId": leafID(other)}, issueTag(two), "mv")
	expect(board, "Published one")
	// The move took the issue off the list, so moving it back does not republish it.
	if got, _ := issueRequest(t, owner, 200, "GET", path, nil, "", ""); mustJSON(t, got["issueIds"]) != mustJSON(t, []string{one}) {
		t.Fatalf("moved issue still listed: %v", got)
	}
	issueRequest(t, owner, 200, "POST", a+"/issues/"+two+"/move", fieldObject{"projectId": leafID(eng)}, issueTag(two), "mv-back")
	expect(board, "Published one")
	listInput["issueIds"] = []string{one}
	trashTag := issueTag(one)
	version, _ := strconv.Atoi(strings.Trim(trashTag, `"`))
	issueRequest(t, owner, 204, "DELETE", a+"/issues/"+one, nil, trashTag, "trash")
	expect(board, []string{}...) // still published, no issue left
	// A listed issue that was trashed does not block renaming, revoking or reactivating.
	listInput["name"], listInput["active"] = "Renamed roadmap", false
	issueRequest(t, manager, 200, "PUT", path, listInput, tagOf(), "")
	expect(board)
	// A10-6: active is required on replace, so a rename that leaves it out cannot republish.
	delete(listInput, "active")
	if code, body, _ := manager.do("PUT", path, mustJSON(t, listInput), map[string]string{"Origin": origin, "If-Match": tagOf()}); code != 422 ||
		body["code"] != "invalid_publication" || mustJSON(t, body["fieldErrors"]) != mustJSON(t, []fieldObject{{"field": "active", "code": "required"}}) {
		t.Fatalf("PUT without active: %d %v", code, body)
	}
	if got, _ := issueRequest(t, owner, 200, "GET", path, nil, "", ""); got["active"] != false || got["name"] != "Renamed roadmap" {
		t.Fatalf("PUT without active changed the publication: %v", got)
	}
	expect(board)
	listInput["name"], listInput["active"] = "Public roadmap", true
	issueRequest(t, manager, 200, "PUT", path, listInput, tagOf(), "")
	expect(board, []string{}...)
	issueRequest(t, owner, 200, "POST", a+"/issues/"+one+"/restore", nil, strconv.Quote(strconv.Itoa(version+1)), "restore")
	expect(board, "Published one")

	// The publisher loses the right: setting back to admins, then losing the project grant.
	setPublicBoards("admins")
	expect(board)
	expect(bySlug)
	setPublicBoards("managers")
	expect(board, "Published one")
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+managerGrant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	expect(board)
	issueRequest(t, manager, 404, "GET", path, nil, "", "")
	listInput["issueIds"] = []string{one, elsewhere}
	issueRequest(t, owner, 422, "PUT", path, listInput, tagOf(), "") // another project's issue cannot be added
	listInput["issueIds"] = []string{one}
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "") // the owner republishes
	expect(board, "Published one")

	// Setting off: nothing is public; owners and admins still list, read, revoke and delete,
	// but cannot publish.
	setPublicBoards("off")
	expect(board)
	issueRequest(t, owner, 200, "GET", path, nil, "", "")
	issueRequest(t, admin, 200, "GET", pubs, nil, "", "")
	issueRequest(t, owner, 403, "PUT", path, listInput, tagOf(), "")
	issueRequest(t, owner, 403, "POST", path+"/rotate-token", nil, tagOf(), "")
	issueRequest(t, owner, 403, "POST", pubs, input([]string{"status"}, three), "", "")
	listInput["active"] = false
	issueRequest(t, admin, 200, "PUT", path, listInput, tagOf(), "")
	setPublicBoards("admins")
	expect(board)
	listInput["active"] = true
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	expect(board, "Published one")

	// The web pages: noindex unless the path names a live indexable publication, always
	// not stored, no referrer, CSP.
	page := func(path, robots string) {
		t.Helper()
		code, _, raw, header := publicGet(t, srv, path, "198.51.100.9", "")
		if code != 200 || !strings.Contains(raw, "<title>Schoty") || header.Get("X-Robots-Tag") != robots || header.Get("Cache-Control") != "no-store" ||
			header.Get("Referrer-Policy") != "no-referrer" || !strings.Contains(header.Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatalf("web page %s: %d %v", path, code, header)
		}
	}
	page("/p/s/eng-roadmap", "noindex, nofollow") // live, not indexable
	page("/p/"+token, "noindex, nofollow")

	// Revoke, then reactivate; indexable changes X-Robots-Tag.
	listInput["active"] = false
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	expect(board)
	expect(bySlug)
	listInput["active"], listInput["indexable"] = true, true
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	if _, _, _, header := publicGet(t, srv, bySlug, addr, ""); header.Get("X-Robots-Tag") != "all" {
		t.Fatalf("indexable robots: %v", header)
	}
	page("/p/s/eng-roadmap", "")
	page("/p/"+token, "")
	page("/p/s/other-slug", "noindex, nofollow")
	page("/p/"+strings.Repeat("A", 43), "noindex, nofollow")
	page("/p/s/eng-roadmap/extra", "noindex, nofollow")
	listInput["active"] = false // revoked: noindex again
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	page("/p/s/eng-roadmap", "noindex, nofollow")
	page("/p/"+token, "noindex, nofollow")
	listInput["active"] = true
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	page("/p/s/eng-roadmap", "")

	// Rotate: the old URL and the slug URL stop working at once; the slug is cleared and
	// can be set again (QA A10-13, ADR 0052 amendment).
	before := tagOf()
	rotated, res := issueRequest(t, owner, 200, "POST", path+"/rotate-token", nil, before, "")
	newToken := strings.TrimPrefix(rotated["url"].(string), origin+"/p/")
	if newToken == token || !strings.HasPrefix(newToken, "schoty_pub_") || len(newToken) != 54 || res.Header.Get("ETag") == before || rotated["publication"].(map[string]any)["publisherId"] != ownerID {
		t.Fatalf("rotate: %v", rotated)
	}
	issueRequest(t, owner, 428, "POST", path+"/rotate-token", nil, "", "")
	expect(board)
	expect(bySlug)
	if _, has := rotated["publication"].(map[string]any)["slug"]; has {
		t.Fatalf("rotate kept the slug: %v", rotated)
	}
	newBoard := "/api/v4/public/boards/" + newToken
	expect(newBoard, "Published one")

	// A token issued before the schoty_pub_ prefix (43 base64url characters) still works (V6-7 F7).
	legacy := strings.Repeat("L", 42) + "A"
	if _, err := d.Owner.Exec(t.Context(), `UPDATE publications SET token_hash = sha256($1::bytea) WHERE id = $2`, []byte(legacy), pub["id"]); err != nil {
		t.Fatal(err)
	}
	expect("/api/v4/public/boards/"+legacy, "Published one")
	expect(newBoard)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE publications SET token_hash = sha256($1::bytea) WHERE id = $2`, []byte(newToken), pub["id"]); err != nil {
		t.Fatal(err)
	}

	// Archived project: 404, and no edits.
	workspaceRequest(t, owner, 200, "POST", eng+"/archive", nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	expect(newBoard)
	issueRequest(t, owner, 403, "PUT", path, listInput, tagOf(), "")
	workspaceRequest(t, owner, 200, "POST", eng+"/restore", nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	expect(newBoard, "Published one")

	// Instance setting off (same database): publishing 409 and public URLs 404; owners and
	// admins still list, read, revoke and delete. Someone who could never publish gets the 403
	// their role gives, not the instance's setting (ADR 0174).
	disabled := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "t",
		Identity: identity.New(d.App), Sec: httpserver.Security{BaseURL: mustURL(origin), TrustedProxies: loopback}}))
	t.Cleanup(disabled.Close)
	off := &client{t: t, srv: disabled, cookie: owner.cookie}
	offContributor := &client{t: t, srv: disabled, cookie: contributor.cookie}
	for _, call := range []struct {
		c            *client
		method, path string
	}{{off, "POST", pubs}, {off, "PUT", path}, {off, "POST", path + "/rotate-token"}} {
		if code, body, _ := call.c.do(call.method, call.path, mustJSON(t, listInput), map[string]string{"Origin": origin, "If-Match": tagOf()}); code != 409 || body["code"] != "public_boards_disabled" {
			t.Fatalf("%s %s with the instance setting off: %d %v", call.method, call.path, code, body)
		}
	}
	issueRequest(t, off, 200, "GET", pubs, nil, "", "")
	issueRequest(t, off, 200, "GET", path, nil, "", "")
	issueRequest(t, offContributor, 403, "GET", pubs, nil, "", "")
	issueRequest(t, offContributor, 403, "GET", path, nil, "", "")
	listInput["active"] = false
	issueRequest(t, off, 200, "PUT", path, listInput, tagOf(), "")
	expect(newBoard)
	listInput["active"] = true
	issueRequest(t, owner, 200, "PUT", path, listInput, tagOf(), "")
	expect(newBoard, "Published one")
	for _, p := range []string{newBoard, bySlug} {
		if code, _, _, _ := publicGet(t, disabled, p, addr, ""); code != 404 {
			t.Fatalf("public board with the instance setting off: %d", code)
		}
	}
	if _, instance, _ := off.do("GET", "/api/v4/instance", "", nil); instance["publicBoardsEnabled"] != false {
		t.Fatalf("instance: %v", instance)
	}
	if _, instance, _ := owner.do("GET", "/api/v4/instance", "", nil); instance["publicBoardsEnabled"] != true {
		t.Fatalf("instance: %v", instance)
	}

	// Delete: both URLs 404, the publication is gone and its slug is free again.
	issueRequest(t, owner, 412, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, off, 204, "DELETE", path, nil, tagOf(), "") // deleting works with the instance setting off
	expect(newBoard)
	expect(bySlug)
	issueRequest(t, owner, 404, "GET", path, nil, "", "")
	again, _ := issueRequest(t, owner, 201, "POST", pubs, input([]string{"status"}, three), "", "")
	expect(bySlug, "Published three")
	if list, _ := issueRequest(t, owner, 200, "GET", pubs, nil, "", ""); len(list["items"].([]any)) != 1 ||
		list["items"].([]any)[0].(map[string]any)["id"] != again["publication"].(map[string]any)["id"] {
		t.Fatalf("list after delete: %v", list)
	}

	// Rate limit: 60 requests a minute per client address (X-Forwarded-For from the trusted proxy).
	for i := range 60 {
		if code, _, _, _ := publicGet(t, srv, bySlug, "203.0.113.7", ""); code != 200 {
			t.Fatalf("request %d: %d", i+1, code)
		}
	}
	if code, body, _, header := publicGet(t, srv, bySlug, "203.0.113.7", ""); code != 429 || body["code"] != "rate_limited" || header.Get("Retry-After") != "60" {
		t.Fatalf("61st request: %d %v", code, body)
	}
	if code, _, _, _ := publicGet(t, srv, "/api/v4/public/boards/s/unknown-slug", "203.0.113.7", ""); code != 429 {
		t.Fatalf("limit counts every public request: %d", code)
	}
	// The web pages have the same limit of their own, so that one view of a board counts once (P27-007).
	for i := range 60 {
		if code, _, _, _ := publicGet(t, srv, "/p/s/eng-roadmap", "203.0.113.7", ""); code != 200 {
			t.Fatalf("web request %d: %d", i+1, code)
		}
	}
	if code, _, raw, header := publicGet(t, srv, "/p/unknown-token", "203.0.113.7", ""); code != 429 || header.Get("Retry-After") != "60" ||
		!strings.Contains(raw, "<title>Schoty") || header.Get("X-Robots-Tag") != "noindex, nofollow" || header.Get("Cache-Control") != "no-store" {
		t.Fatalf("web page over the limit: %d %v", code, header)
	}
	for i := range 60 { // the page and its call, sixty times
		page, _, _, _ := publicGet(t, srv, "/p/s/eng-roadmap", "203.0.113.8", "")
		if code, _, _, _ := publicGet(t, srv, bySlug, "203.0.113.8", ""); page != 200 || code != 200 {
			t.Fatalf("view %d: %d %d", i+1, page, code)
		}
	}
	expect(bySlug, "Published three") // another address is unaffected
	// IPv6 clients share one limit per /64.
	for i := range 60 {
		addr := []string{"2001:db8::1", "2001:db8::ffff:2"}[i%2]
		if code, _, _, _ := publicGet(t, srv, bySlug, addr, ""); code != 200 {
			t.Fatalf("IPv6 request %d: %d", i+1, code)
		}
	}
	if code, _, _, _ := publicGet(t, srv, bySlug, "2001:db8::abcd", ""); code != 429 {
		t.Fatalf("same /64: %d", code)
	}
	expect(bySlug, "Published three")
	if code, _, _, _ := publicGet(t, srv, bySlug, "2001:db8:0:1::1", ""); code != 200 {
		t.Fatalf("another /64: %d", code)
	}

	// One audit entry and one outbox event per change.
	id := pub["id"].(string)
	grouped := func(sql string) map[string][]string {
		rows, err := d.Owner.Query(t.Context(), sql)
		if err != nil {
			t.Fatal(err)
		}
		got := map[string][]string{}
		for rows.Next() {
			var action, target string
			if err := rows.Scan(&action, &target); err != nil {
				t.Fatal(err)
			}
			got[action] = append(got[action], target)
		}
		return got
	}
	audits := grouped(`SELECT action, target_id FROM audit_events WHERE action LIKE 'publication.%' AND target_type = 'publication' ORDER BY 1, 2`)
	events := grouped(`SELECT type, resource_id::text FROM outbox_events WHERE type LIKE 'publication.%' AND resource_type = 'publication' ORDER BY 1, 2`)
	createdIDs := []string{id, again["publication"].(map[string]any)["id"].(string)}
	slices.Sort(createdIDs)
	if !maps.EqualFunc(audits, events, slices.Equal) || !slices.Equal(audits["publication.created"], createdIDs) ||
		!slices.Equal(audits["publication.token_rotated"], []string{id}) || !slices.Equal(audits["publication.deleted"], []string{id}) ||
		len(audits["publication.updated"]) != 14 { // 12 plus the revoke and reactivate of the web page checks
		t.Fatalf("audit %v\nevents %v", audits, events)
	}

	// The web page /p/{token}: noindex, not stored, no referrer. Request logs never hold the
	// token or slug.
	if code, _, raw, header := publicGet(t, srv, "/p/"+newToken, addr, owner.cookie); code != 200 || !strings.Contains(raw, "<title>Schoty") ||
		header.Get("X-Robots-Tag") != "noindex, nofollow" || header.Get("Cache-Control") != "no-store" ||
		header.Get("Referrer-Policy") != "no-referrer" || header.Get("Set-Cookie") != "" {
		t.Fatalf("web route: %d %v", code, header)
	}
	if _, _, _, header := publicGet(t, srv, "/", addr, ""); header.Get("X-Robots-Tag") != "" || header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("app shell headers changed: %v", header)
	}
	logged := logs.String()
	for _, secret := range []string{token, newToken, "eng-roadmap"} {
		if strings.Contains(logged, secret) {
			t.Fatalf("token or slug in the request log")
		}
	}
	if !strings.Contains(logged, "/api/v4/public/boards/{token}") || !strings.Contains(logged, "/api/v4/public/boards/s/{slug}") {
		t.Fatal("public requests missing from the request log")
	}

	// Publishing needs a recent sign-in: create, rotate, reactivate, turning indexable on and
	// widening the workspace setting. Revoking, deleting and narrowing do not (V6-7 F5).
	signedInAgo := func(ago string) {
		if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - $2::interval WHERE user_id = $1`, adminID, ago); err != nil {
			t.Fatal(err)
		}
	}
	recentRequired := func(method, path string, body any, tag string) {
		t.Helper()
		if code, out, _ := admin.do(method, path, mustJSON(t, body), map[string]string{"Origin": origin, "If-Match": tag}); code != 403 || out["code"] != "recent_auth_required" {
			t.Fatalf("%s %s with stale authentication: %d %v", method, path, code, out)
		}
	}
	againPath := pubs + "/" + again["publication"].(map[string]any)["id"].(string)
	againInput := input([]string{"status"}, three)
	againInput["active"] = true
	signedInAgo("1 day")
	recentRequired("POST", pubs, input([]string{"status"}, three), "")
	recentRequired("POST", againPath+"/rotate-token", nil, tagOfPath(t, owner, againPath))
	againInput["indexable"] = true
	recentRequired("PUT", againPath, againInput, tagOfPath(t, owner, againPath))
	againInput["indexable"], againInput["name"] = false, "Renamed while stale" // a plain edit of a live board is not a new publication
	issueRequest(t, admin, 200, "PUT", againPath, againInput, tagOfPath(t, owner, againPath), "")
	againInput["active"] = false
	issueRequest(t, admin, 200, "PUT", againPath, againInput, tagOfPath(t, owner, againPath), "")
	againInput["active"] = true
	recentRequired("PUT", againPath, againInput, tagOfPath(t, owner, againPath))
	recentRequired("PATCH", a, map[string]string{"name": "Primary", "publicBoards": "managers"}, workspaceVersion(t, owner, a))
	workspaceRequest(t, admin, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "off"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	recentRequired("PATCH", a, map[string]string{"name": "Primary", "publicBoards": "admins"}, workspaceVersion(t, owner, a))
	workspaceRequest(t, admin, 200, "PATCH", a, map[string]string{"name": "Renamed while stale", "publicBoards": "off"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	issueRequest(t, admin, 204, "DELETE", againPath, nil, tagOfPath(t, owner, againPath), "")
	signedInAgo("0 seconds")
	workspaceRequest(t, admin, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "managers"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	issueRequest(t, admin, 201, "POST", pubs, input([]string{"status"}, three), "", "")
}

func tagOfPath(t *testing.T, c *client, path string) string {
	t.Helper()
	_, res := issueRequest(t, c, 200, "GET", path, nil, "", "")
	return res.Header.Get("ETag")
}

func mustURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil {
		panic(err)
	}
	return u
}
