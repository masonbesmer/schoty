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
	logs := &lockedBuffer{}
	loopback := []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")}
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{PublicBoards: true, Log: slog.New(slog.NewTextHandler(logs, nil)),
		Sec: httpserver.Security{TrustedProxies: loopback}})
	srv := owner.srv
	admin, _ := registerOrgMember(t, owner, a, "admin@example.test", "admin")
	manager, managerID := registerOrgMember(t, owner, a, "manager@example.test", "member")
	contributor, contributorID := registerOrgMember(t, owner, a, "contributor@example.test", "member")
	viewer, viewerID := registerOrgMember(t, owner, a, "viewer@example.test", "member")
	guest, guestID := registerOrgMember(t, owner, a, "guest@example.test", "guest")
	outsider, _ := registerOrgMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering Confidential")
	other := createProjectFixture(t, owner, a, team, "ops", "OPS", "Operations")
	managerGrant := grantFixture(t, owner, eng, "userId", managerID, "manager")
	grantFixture(t, owner, eng, "userId", contributorID, "contributor")
	grantFixture(t, owner, eng, "userId", viewerID, "viewer")
	grantFixture(t, owner, eng, "userId", guestID, "viewer")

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
	_, res := issueRequest(t, owner, 200, "GET", a+"/issues/"+one, nil, "", "")
	issueRequest(t, owner, 201, "POST", a+"/issues/"+one+"/relations", fieldObject{"issueId": hidden, "kind": "blocks"}, res.Header.Get("ETag"), "r1")

	pubs := eng + "/publications"
	input := func(fields []string, ids ...string) fieldObject {
		return fieldObject{"name": "Public roadmap", "layout": "board", "fields": fields, "issueIds": ids, "slug": "eng-roadmap"}
	}
	setPublicBoards := func(value string) {
		orgRequest(t, owner, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": value}, orgPrecondition(orgVersion(t, owner, a)))
	}

	// The organization setting starts off: nobody may publish.
	if org, _ := orgRequest(t, owner, 200, "GET", a, nil, nil); org["publicBoards"] != "off" {
		t.Fatalf("default setting: %v", org)
	}
	issueRequest(t, owner, 403, "POST", pubs, input([]string{"status"}, one), "", "")
	orgRequest(t, owner, 422, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "everyone"}, orgPrecondition(orgVersion(t, owner, a)))
	orgRequest(t, manager, 403, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "managers"}, orgPrecondition(orgVersion(t, owner, a)))
	orgRequest(t, admin, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "admins"}, orgPrecondition(orgVersion(t, owner, a)))

	// admins: project managers, contributors, viewers and guests may not; other organizations see nothing.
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
	if res.Header.Get("ETag") != `"1"` || len(token) != 43 || strings.Contains(mustJSON(t, pub), token) || pub["active"] != true ||
		pub["indexable"] != false || pub["slug"] != "eng-roadmap" || len(pub["issueIds"].([]any)) != 3 {
		t.Fatalf("created publication: %v %q", created, res.Header.Get("ETag"))
	}
	if got, _ := issueRequest(t, owner, 200, "GET", path, nil, "", ""); mustJSON(t, got) != mustJSON(t, pub) {
		t.Fatalf("GET differs from create: %v", got)
	}
	if list, _ := issueRequest(t, owner, 200, "GET", pubs, nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("list: %v", list)
	}
	// Other organization's routes: the project and publication are not there.
	issueRequest(t, owner, 404, "GET", b+"/projects/"+leafID(eng)+"/publications/"+pub["id"].(string), nil, "", "")
	issueRequest(t, outsider, 404, "GET", path, nil, "", "")
	issueRequest(t, outsider, 404, "PUT", path, input([]string{"status"}, one), `"1"`, "")
	issueRequest(t, outsider, 404, "POST", path+"/rotate-token", nil, `"1"`, "")
	issueRequest(t, outsider, 404, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, manager, 403, "GET", path, nil, "", "")
	issueRequest(t, contributor, 403, "PUT", path, input([]string{"status"}, one), `"1"`, "")
	issueRequest(t, viewer, 403, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, guest, 403, "POST", path+"/rotate-token", nil, `"1"`, "")

	board := "/api/v1/public/boards/" + token
	bySlug := "/api/v1/public/boards/s/eng-roadmap"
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
	if body["name"] != "Public roadmap" || body["layout"] != "board" || mustJSON(t, body["fields"]) != `["key","status"]` ||
		!slices.Equal(publicTitles(body), []string{"Published one", "Published two", "Published three"}) {
		t.Fatalf("public board: %v", body)
	}
	first := body["issues"].([]any)[0].(map[string]any)
	if !slices.Equal(slices.Sorted(maps.Keys(first)), []string{"key", "status", "title"}) || !strings.HasPrefix(first["key"].(string), "ENG-") ||
		first["status"].(map[string]any)["name"] != "Backlog" {
		t.Fatalf("public issue: %v", first)
	}
	for _, secret := range []string{"SECRET", "Unpublished", "Other project", "Confidential", "example.test", one, two, hidden, leafID(eng), leafID(a),
		ownerID, managerID, pub["id"].(string), "Roadmap", "high", "2026-12"} {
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
	expect("/api/v1/public/boards/not-a-token")
	expect("/api/v1/public/boards/" + strings.Repeat("A", 43))
	expect("/api/v1/public/boards/s/unknown-slug")

	// Slugs are unique on the instance.
	setPublicBoardsIn := func(org string) {
		orgRequest(t, owner, 200, "PATCH", org, map[string]string{"name": "Second Org", "publicBoards": "admins"}, orgPrecondition(orgVersion(t, owner, org)))
	}
	setPublicBoardsIn(b)
	bTeam := createTeamFixture(t, owner, b, "b-eng", "B")
	bProject := createProjectFixture(t, owner, b, bTeam, "b-eng", "BEN", "B project")
	if code, body, _ := owner.do("POST", bProject+"/publications", mustJSON(t, fieldObject{"name": "B", "layout": "list", "fields": []string{}, "issueIds": []string{}, "slug": "eng-roadmap"}), sameOrigin); code != 409 || body["code"] != "slug_taken" {
		t.Fatalf("duplicate slug: %d %v", code, body)
	}

	// Delegated to managers: the manager edits and becomes the publisher; all fields shown.
	setPublicBoards("managers")
	all := []string{"key", "status", "priority", "labels", "startDate", "dueDate", "assignees"}
	listInput := fieldObject{"name": "Public roadmap", "layout": "list", "fields": all, "issueIds": []string{one, two, three}, "slug": "eng-roadmap"}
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
	for _, secret := range []string{"SECRET", "example.test", managerID, "Unpublished"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("all-field board leaks %q: %s", secret, raw)
		}
	}

	// Removed from the list, moved to another project, trashed: gone on the next request.
	listInput["issueIds"] = []string{one, two}
	issueRequest(t, manager, 200, "PUT", path, listInput, `"2"`, "")
	expect(board, "Published one", "Published two")
	_, res = issueRequest(t, owner, 200, "GET", a+"/issues/"+two, nil, "", "")
	issueRequest(t, owner, 200, "POST", a+"/issues/"+two+"/move", fieldObject{"projectId": leafID(other)}, res.Header.Get("ETag"), "mv")
	expect(board, "Published one")
	_, res = issueRequest(t, owner, 200, "GET", a+"/issues/"+one, nil, "", "")
	version, _ := strconv.Atoi(strings.Trim(res.Header.Get("ETag"), `"`))
	issueRequest(t, owner, 204, "DELETE", a+"/issues/"+one, nil, res.Header.Get("ETag"), "trash")
	expect(board, []string{}...) // still published, no issue left
	issueRequest(t, owner, 200, "POST", a+"/issues/"+one+"/restore", nil, strconv.Quote(strconv.Itoa(version+1)), "restore")
	expect(board, "Published one")

	// The publisher loses the right: setting back to admins, then losing the project grant.
	setPublicBoards("admins")
	expect(board)
	expect(bySlug)
	setPublicBoards("managers")
	expect(board, "Published one")
	orgRequest(t, owner, 204, "DELETE", eng+"/grants/"+managerGrant, nil, orgPrecondition(orgVersion(t, owner, eng)))
	expect(board)
	issueRequest(t, manager, 404, "GET", path, nil, "", "")
	issueRequest(t, owner, 422, "PUT", path, listInput, `"3"`, "") // the moved issue cannot be listed again
	listInput["issueIds"] = []string{one}
	issueRequest(t, owner, 200, "PUT", path, listInput, `"3"`, "") // the owner republishes
	expect(board, "Published one")
	setPublicBoards("off")
	expect(board)
	issueRequest(t, owner, 403, "GET", path, nil, "", "")
	setPublicBoards("admins")
	expect(board, "Published one")

	// Revoke, then reactivate; indexable changes X-Robots-Tag.
	listInput["active"] = false
	issueRequest(t, owner, 200, "PUT", path, listInput, `"4"`, "")
	expect(board)
	expect(bySlug)
	listInput["active"], listInput["indexable"] = true, true
	issueRequest(t, owner, 200, "PUT", path, listInput, `"5"`, "")
	if _, _, _, header := publicGet(t, srv, bySlug, addr, ""); header.Get("X-Robots-Tag") != "all" {
		t.Fatalf("indexable robots: %v", header)
	}

	// Rotate: the old URL stops working at once.
	rotated, res := issueRequest(t, owner, 200, "POST", path+"/rotate-token", nil, `"6"`, "")
	newToken := strings.TrimPrefix(rotated["url"].(string), origin+"/p/")
	if newToken == token || len(newToken) != 43 || res.Header.Get("ETag") != `"7"` || rotated["publication"].(map[string]any)["publisherId"] != ownerID {
		t.Fatalf("rotate: %v", rotated)
	}
	issueRequest(t, owner, 428, "POST", path+"/rotate-token", nil, "", "")
	expect(board)
	newBoard := "/api/v1/public/boards/" + newToken
	expect(newBoard, "Published one")

	// Archived project: 404, and no edits.
	orgRequest(t, owner, 200, "POST", eng+"/archive", nil, orgPrecondition(orgVersion(t, owner, eng)))
	expect(newBoard)
	issueRequest(t, owner, 403, "PUT", path, listInput, `"7"`, "")
	orgRequest(t, owner, 200, "POST", eng+"/restore", nil, orgPrecondition(orgVersion(t, owner, eng)))
	expect(newBoard, "Published one")

	// Instance setting off (same database): 409 for publication routes, 404 for public URLs.
	disabled := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "t",
		Identity: identity.New(d.App), Sec: httpserver.Security{BaseURL: mustURL(origin), TrustedProxies: loopback}}))
	t.Cleanup(disabled.Close)
	off := &client{t: t, srv: disabled, cookie: owner.cookie}
	for _, call := range []struct{ method, path string }{{"GET", pubs}, {"POST", pubs}, {"GET", path}, {"PUT", path}, {"DELETE", path}, {"POST", path + "/rotate-token"}} {
		if code, body, _ := off.do(call.method, call.path, mustJSON(t, listInput), map[string]string{"Origin": origin, "If-Match": `"7"`}); code != 409 || body["code"] != "public_boards_disabled" {
			t.Fatalf("%s %s with the instance setting off: %d %v", call.method, call.path, code, body)
		}
	}
	for _, p := range []string{newBoard, bySlug} {
		if code, _, _, _ := publicGet(t, disabled, p, addr, ""); code != 404 {
			t.Fatalf("public board with the instance setting off: %d", code)
		}
	}
	if _, instance, _ := off.do("GET", "/api/v1/instance", "", nil); instance["publicBoardsEnabled"] != false {
		t.Fatalf("instance: %v", instance)
	}
	if _, instance, _ := owner.do("GET", "/api/v1/instance", "", nil); instance["publicBoardsEnabled"] != true {
		t.Fatalf("instance: %v", instance)
	}

	// Delete: both URLs 404, the publication is gone and its slug is free again.
	issueRequest(t, owner, 412, "DELETE", path, nil, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", path, nil, `"7"`, "")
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
	if code, _, _, _ := publicGet(t, srv, "/api/v1/public/boards/s/unknown-slug", "203.0.113.7", ""); code != 429 {
		t.Fatalf("limit counts every public request: %d", code)
	}
	expect(bySlug, "Published three") // another address is unaffected

	// One audit entry and one outbox event per change.
	id := pub["id"].(string)
	want := map[string][]string{
		"publication.created":       {id, again["publication"].(map[string]any)["id"].(string)},
		"publication.updated":       {id, id, id, id, id},
		"publication.token_rotated": {id},
		"publication.deleted":       {id},
	}
	slices.Sort(want["publication.created"])
	for _, sql := range []string{
		`SELECT action, target_id FROM audit_events WHERE action LIKE 'publication.%' AND target_type = 'publication' ORDER BY 1, 2`,
		`SELECT type, resource_id::text FROM outbox_events WHERE type LIKE 'publication.%' AND resource_type = 'publication' ORDER BY 1, 2`,
	} {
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
		if !maps.EqualFunc(got, want, slices.Equal) {
			t.Fatalf("%s: %v, want %v", sql, got, want)
		}
	}

	// Request logs never hold the token or slug, also for the web route /p/{token}.
	if code, _, _, _ := publicGet(t, srv, "/p/"+newToken, addr, ""); code != 404 && code != 503 && code != 200 {
		t.Fatalf("web route: %d", code)
	}
	logged := logs.String()
	for _, secret := range []string{token, newToken, "eng-roadmap"} {
		if strings.Contains(logged, secret) {
			t.Fatalf("token or slug in the request log")
		}
	}
	if !strings.Contains(logged, "/api/v1/public/boards/{token}") || !strings.Contains(logged, "/api/v1/public/boards/s/{slug}") {
		t.Fatal("public requests missing from the request log")
	}
}

func mustURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil {
		panic(err)
	}
	return u
}
