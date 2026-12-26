//go:build integration

package httpserver_test

import (
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
	"schoty/internal/realtime"

	"github.com/google/uuid"
)

// ADR 0174 (P17-001, P21-003, P25-007): without a recent sign-in, people hear first that the workspace or
// project is not theirs or that their role may not do this, and only those who may are asked for the
// password. Nobody gets in without it.
func TestRoleBeforeRecentSignIn(t *testing.T) {
	t.Parallel()
	d, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	hidden := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	admin, _ := registerWorkspaceMember(t, owner, workspace, "admin@example.test", "admin")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, otherWorkspace, "outsider@example.test", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	grantFixture(t, owner, eng, managerID, "manager")
	invite := issueBody(t, owner, 201, "POST", "/api/v4/admin/invites", fieldObject{"email": "someone@example.test"}, "", "")
	inviteID := invite["invite"].(map[string]any)["id"].(string)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 hour'`); err != nil {
		t.Fatal(err)
	}
	made := "/api/v4/workspaces/" + uuid.NewString()
	id := uuid.NewString
	workspaceOps := [][2]string{{"POST", "/projects"}, {"GET", "/export"}, {"POST", "/fields"}, {"PUT", "/fields/" + id()}, {"POST", "/issue-types"}, {"POST", "/workflows"},
		{"POST", "/invites"}, {"DELETE", "/invites/" + id()}, {"POST", "/invites/" + id() + "/renew"}, {"PATCH", "/members/" + id()}, {"DELETE", "/members/" + id()}, {"POST", "/plugins"}, {"DELETE", "/plugins/" + id()},
		{"POST", "/model-providers"}, {"POST", "/budgets"}, {"DELETE", "/budgets/" + id()}, {"POST", "/git/connections"}, {"DELETE", "/git/connections/" + id()},
		{"POST", "/service-identities/" + id() + "/tokens"}, {"DELETE", ""}}
	projectOps := [][2]string{{"PATCH", ""}, {"POST", "/archive"}, {"POST", "/grants"}, {"DELETE", "/grants/" + id()}, {"PUT", "/issue-types/task"}, {"POST", "/publications"}, {"DELETE", ""}, {"POST", "/purge"}}
	check := func(who string, c *client, method, path string, want int, code string) {
		t.Helper()
		got, body, _ := c.do(method, path, "{}", map[string]string{"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": "k"})
		if got != want || code != "" && body["code"] != code {
			t.Errorf("%s: %s %s: got %d %v, want %d %s", who, method, path, got, body["code"], want, code)
		}
	}
	for _, op := range workspaceOps {
		check("outsider", outsider, op[0], workspace+op[1], 404, "not_found")
		check("made-up workspace", owner, op[0], made+op[1], 404, "not_found")
		check("member", member, op[0], workspace+op[1], 403, "forbidden")
		check("owner", owner, op[0], workspace+op[1], 403, "recent_auth_required")
	}
	for _, op := range projectOps {
		check("outsider", outsider, op[0], eng+op[1], 404, "not_found")
		check("contributor", member, op[0], eng+op[1], 403, "forbidden")
		check("owner", owner, op[0], eng+op[1], 403, "recent_auth_required")
		if op[0] != "DELETE" && op[1] != "/purge" { // those are for the workspace's owners and admins, whatever the project
			check("no access to the project", member, op[0], hidden+op[1], 404, "not_found")
		}
	}
	check("project manager", manager, "PATCH", eng, 403, "recent_auth_required")
	check("project manager", manager, "POST", workspace+"/projects", 403, "forbidden")
	check("admin", admin, "DELETE", workspace, 403, "forbidden") // only owners delete a workspace
	// Everyone may leave, and make a token of their own: these only need the password.
	check("member leaving", member, "DELETE", workspace+"/members/"+memberID, 403, "recent_auth_required")
	check("member's token", member, "POST", workspace+"/me/api-tokens", 403, "recent_auth_required")
	check("instance invitation", owner, "DELETE", "/api/v4/admin/invites/"+inviteID, 403, "recent_auth_required")
	check("instance invitation, member", member, "DELETE", "/api/v4/admin/invites/"+inviteID, 403, "forbidden")
	code, body, _ := member.do("POST", "/api/v4/workspaces/import?slug=copy&name=Copy", "zip", map[string]string{"Origin": origin, "Content-Type": "application/zip"})
	if code != 403 || body["code"] != "forbidden" {
		t.Errorf("workspace import, member: %d %v", code, body)
	}
}

// P17-005: whoever could never publish is refused for their role, not told how the server is set up.
func TestPublishingRoleBeforeFeature(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{PublicBoards: false})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	input := fieldObject{"name": "Board", "layout": "list", "fields": []string{"key"}, "issueIds": []string{}}
	if out := issueBody(t, member, 403, "POST", eng+"/publications", input, "", ""); out["code"] != "forbidden" {
		t.Errorf("contributor: %v", out)
	}
	if out := issueBody(t, owner, 409, "POST", eng+"/publications", input, "", ""); out["code"] != "public_boards_disabled" {
		t.Errorf("owner: %v", out)
	}
}

// ADR 0174 (P25-002, P17-006): a request that carries what its operation does not take is refused, by name and after
// the caller, and does nothing.
func TestUnknownInputIsRefused(t *testing.T) {
	t.Parallel()
	_, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	outsider, _ := registerWorkspaceMember(t, owner, otherWorkspace, "outsider@example.test", "member")
	anon := &client{t: t, srv: owner.srv}
	milestone := issueBody(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "One"}, "", "m")
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "A", "milestoneId": milestone["id"]}, "", "a")
	path := workspace + "/issues/" + issue["id"].(string)
	for _, c := range []struct{ method, path, body, want string }{
		{"POST", workspace + "/issues/query", `{"projectIds":["` + leafID(eng) + `"]}`, "projectIds:unknown_property"},
		{"PATCH", path, `{"milestoneId":{"milestone":"` + uuid.NewString() + `"}}`, "milestoneId.milestone:unknown_property"},
		{"PATCH", path, `{"Title":"B"}`, "Title:unknown_property"},
		{"PATCH", path, `{"title":"B","title":"C"}`, "title:duplicate_property"},
		{"POST", workspace + "/labels?projectId=" + leafID(eng), `{"name":"x"}`, "projectId:unknown_parameter"},
		{"GET", workspace + "/issues?project=" + leafID(eng), "", "project:unknown_parameter"},
		{"DELETE", path + "?hard=true", "", "hard:unknown_parameter"},
	} {
		headers := map[string]string{"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": "k"}
		code, body, _ := owner.do(c.method, c.path, c.body, headers)
		if code != 400 || body["code"] != "bad_request" || fieldCode(body) != c.want {
			t.Errorf("%s %s: %d %v, want field %s", c.method, c.path, code, body, c.want)
		}
		if code, body, _ := anon.do(c.method, c.path, c.body, headers); code != 401 {
			t.Errorf("signed out, %s %s: %d %v", c.method, c.path, code, body["code"])
		}
		if code, body, _ := outsider.do(c.method, c.path, c.body, headers); code != 404 {
			t.Errorf("outsider, %s %s: %d %v", c.method, c.path, code, body["code"])
		}
	}
	if code, body, _ := owner.do("PATCH", path, `{"title":"B"} {"title":"C"}`, map[string]string{"Origin": origin, "If-Match": `"1"`}); code != 400 || body["title"] != "The request body is not valid JSON." {
		t.Errorf("trailing data: %d %v", code, body)
	}
	if now := issueBody(t, owner, 200, "GET", path, nil, "", ""); now["title"] != "A" || now["milestoneId"] != milestone["id"] || now["version"] != issue["version"] {
		t.Errorf("a refused request changed the issue: %v", now)
	}

	// What the contract leaves open takes any name: a document's attributes, and OAuth's own parameters.
	heading := fieldObject{"type": "heading", "attrs": fieldObject{"level": 2, "later": "x"}, "content": []any{richText("Hi")}}
	if code, body, _ := owner.do("POST", workspace+"/issues", mustJSON(t, fieldObject{"projectId": leafID(eng), "title": "Open", "description": document(heading)}),
		map[string]string{"Origin": origin, "Idempotency-Key": "open"}); body["code"] == "bad_request" {
		t.Errorf("document attributes: %d %v", code, body)
	}
	for _, path := range []string{"/api/v4/auth/oidc/callback?code=x&state=y&session_state=z&iss=w", "/api/v4/auth/authorize?resource=x"} {
		if _, body, _ := owner.do("GET", path, "", nil); strings.Contains(fmt.Sprint(body), "unknown_parameter") {
			t.Errorf("%s: %v", path, body)
		}
	}

	// Signing in is checked too, and no body is read past its limit, declared or not.
	if code, body, _ := anon.do("POST", "/api/v4/auth/login", `{"email":"a@example.test","password":"x","remember":true}`, sameOrigin); code != 400 || fieldCode(body) != "remember:unknown_property" {
		t.Errorf("sign-in: %d %v", code, body)
	}
	endless := io.MultiReader(strings.NewReader(`{"email":"`), strings.NewReader(strings.Repeat("x", 3<<20)))
	req, err := http.NewRequestWithContext(t.Context(), "POST", owner.srv.URL+"/api/v4/auth/login", endless)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 413 || req.ContentLength > 0 {
		t.Errorf("a chunked body past the limit: %d", res.StatusCode)
	}
}

// ADR 0174 (P25-003, P25-007, P25-014, P25-015): a request that cannot be read is answered for the caller
// first, then names what is wrong.
func TestRequestInputProblems(t *testing.T) {
	t.Parallel()
	_, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	outsider, _ := registerWorkspaceMember(t, owner, otherWorkspace, "outsider@example.test", "member")
	anon := &client{t: t, srv: owner.srv}
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "A"}, "", "a")
	path := workspace + "/issues/" + issue["id"].(string)
	for _, c := range []struct{ method, path, body, want string }{
		{"PATCH", path, `{"milestoneId":"` + uuid.NewString() + `"}`, "milestoneId:invalid"},
		{"PATCH", path, `{"dueDate":{"value":"2026-02-30"}}`, "dueDate.value:invalid"},
		{"PATCH", path, `{"title":123}`, "title:invalid"},
		{"POST", workspace + "/issues", `{"projectId":"eng","title":"x"}`, "projectId:invalid"},
		{"GET", workspace + "/issues?limit=abc", "", "limit:invalid"},
		{"GET", workspace + "/issues?trashed=yes", "", "trashed:invalid"},
		{"GET", workspace + "/me/dashboard", "", "timeZone:required"},
	} {
		headers := map[string]string{"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": "k"}
		code, body, _ := owner.do(c.method, c.path, c.body, headers)
		if code != 400 || body["code"] != "bad_request" || fieldCode(body) != c.want || body["detail"] == nil {
			t.Errorf("%s %s: %d %v, want field %s", c.method, c.path, code, body, c.want)
		}
		if code, body, _ := anon.do(c.method, c.path, c.body, headers); code != 401 {
			t.Errorf("signed out, %s %s: %d %v", c.method, c.path, code, body["code"])
		}
		if code, body, _ := outsider.do(c.method, c.path, c.body, headers); code != 404 {
			t.Errorf("outsider, %s %s: %d %v", c.method, c.path, code, body["code"])
		}
	}
	// A missing required header is named, to someone who is signed in.
	if code, body, _ := owner.do("POST", workspace+"/issues", `{}`, sameOrigin); code != 400 || body["title"] != "Send the Idempotency-Key header." {
		t.Errorf("no key: %d %v", code, body)
	}
	if code, _, _ := anon.do("POST", workspace+"/issues", `{}`, sameOrigin); code != 401 {
		t.Errorf("no key, signed out: %d", code)
	}
	for body, title := range map[string]string{`{"title":`: "The request body is not valid JSON.", "": "Send a JSON body."} {
		if code, out, _ := owner.do("PATCH", path, body, map[string]string{"Origin": origin, "If-Match": `"1"`}); code != 400 || out["title"] != title {
			t.Errorf("body %q: %d %v", body, code, out)
		}
	}
	// Public operations keep their own answer: nobody is signed in there.
	if code, out, _ := anon.do("POST", "/api/v4/auth/login", `{"email":1}`, sameOrigin); code != 400 || fieldCode(out) != "email:invalid" {
		t.Errorf("sign-in with a bad body: %d %v", code, out)
	}
	for media, want := range map[string]int{"text/plain": 415, "application/x-www-form-urlencoded": 415, "application/json; charset=utf-8": 200, "": 200} {
		headers := map[string]string{"Origin": origin, "If-Match": issueTag(t, owner, path), "Content-Type": media}
		if code, out, _ := owner.do("PATCH", path, fmt.Sprintf(`{"title":"As %s"}`, strings.Fields(media + " none")[0]), headers); code != want {
			t.Errorf("Content-Type %q: %d %v, want %d", media, code, out["code"], want)
		}
	}

	// HEAD is GET without the body, with the same checks.
	head := func(c *client, path string) (int, int, string) {
		req, _ := http.NewRequest("HEAD", c.srv.URL+path, nil)
		if c.cookie != "" {
			req.Header.Set("Cookie", c.cookie)
		}
		if c.bearer != "" {
			req.Header.Set("Authorization", "bearer "+c.bearer)
		}
		res, err := c.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, len(raw), res.Header.Get("ETag")
	}
	if code, n, tag := head(owner, path); code != 200 || n != 0 || tag == "" {
		t.Errorf("HEAD issue: %d, %d bytes, ETag %q", code, n, tag)
	}
	if code, _, _ := head(anon, path); code != 401 {
		t.Errorf("HEAD signed out: %d", code)
	}
	// The bearer scheme in any case, with a token whose scopes still decide, for HEAD too.
	token := issueBody(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "cli", "scopes": []string{"issues:read"}}, "", "")
	cli := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if code, _, _ := head(cli, path); code != 200 {
		t.Errorf("HEAD with a lowercase bearer: %d", code)
	}
	if code, _, _ := head(cli, workspace+"/members"); code != 403 {
		t.Errorf("HEAD outside the token's scopes: %d", code)
	}
}

// P25-005, P11-016 and P11-002: dates in a plausible range, and an explicit null keeps a template's date out.
func TestIssueDatesOnCreate(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	issues := workspace + "/issues"
	create := func(want int, body fieldObject) map[string]any {
		t.Helper()
		body["projectId"], body["title"] = leafID(eng), "Dated"
		return issueBody(t, owner, want, "POST", issues, body, "", uuid.NewString())
	}
	for _, date := range []string{"0271-12-25", "0001-01-01", "1899-12-31", "2201-01-01", "9999-12-31"} {
		if out := create(422, fieldObject{"dueDate": date}); fieldCode(out) != "dueDate:invalid_date" {
			t.Errorf("due %s: %v", date, out)
		}
		if out := issueBody(t, owner, 422, "POST", eng+"/milestones", fieldObject{"name": date, "targetDate": date}, "", ""); fieldCode(out) != "targetDate:invalid_date" {
			t.Errorf("milestone %s: %v", date, out)
		}
	}
	create(201, fieldObject{"startDate": "1900-01-01", "dueDate": "2200-12-31"})
	// A date stored before the rule may stay while something else changes.
	old := create(201, fieldObject{})
	if _, err := d.Owner.Exec(t.Context(), "UPDATE issues SET due_date = '0271-12-25' WHERE id = $1", old["id"]); err != nil {
		t.Fatal(err)
	}
	issueBody(t, owner, 200, "PATCH", issues+"/"+old["id"].(string), fieldObject{"title": "Kept", "dueDate": fieldObject{"value": "0271-12-25"}}, `"1"`, "")

	template := issueBody(t, owner, 201, "POST", eng+"/templates", fieldObject{"name": "Bug", "type": "task", "startOffsetDays": 2, "dueOffsetDays": 7}, "", "")
	start, due := time.Now().UTC().AddDate(0, 0, 2).Format(time.DateOnly), time.Now().UTC().AddDate(0, 0, 7).Format(time.DateOnly)
	for _, c := range []struct {
		body       fieldObject
		start, due any
	}{
		{fieldObject{}, start, due},
		{fieldObject{"dueDate": nil}, start, nil},
		{fieldObject{"startDate": nil, "dueDate": nil}, nil, nil},
		{fieldObject{"startDate": nil, "dueDate": "2027-01-31"}, nil, "2027-01-31"},
	} {
		c.body["templateId"] = template["id"]
		if out := create(201, c.body); out["startDate"] != c.start || out["dueDate"] != c.due {
			t.Errorf("%v: start %v due %v, want %v %v", c.body, out["startDate"], out["dueDate"], c.start, c.due)
		}
	}
	// The key covers it: the same key without the null is another request.
	body := fieldObject{"projectId": leafID(eng), "title": "Once", "templateId": template["id"], "dueDate": nil}
	first := issueBody(t, owner, 201, "POST", issues, body, "", "once")
	if again := issueBody(t, owner, 201, "POST", issues, body, "", "once"); again["id"] != first["id"] {
		t.Errorf("retry made another issue: %v", again)
	}
	delete(body, "dueDate")
	issueBody(t, owner, 409, "POST", issues, body, "", "once")
}

// P05-002, P25-009: no new label repeats a name people already see beside it; labels that did before stay.
func TestLabelNamesAcrossScopes(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.test", "member")
	grantFixture(t, owner, eng, managerID, "manager")
	labels := workspace + "/labels"
	add := func(c *client, want int, project, name string) map[string]any {
		t.Helper()
		body := fieldObject{"name": name}
		if project != "" {
			body["projectId"] = leafID(project)
		}
		return issueBody(t, c, want, "POST", labels, body, "", "")
	}
	add(owner, 201, "", "Regression")
	for _, name := range []string{"Regression", "regression", " REGRESSION "} {
		if out := add(manager, 409, eng, name); out["code"] != "label_name_taken" || !strings.HasPrefix(out["title"].(string), "The workspace already has a label") {
			t.Errorf("%q in a project: %v", name, out)
		}
	}
	add(manager, 201, eng, "api")
	add(owner, 201, ops, "API") // two projects may use the same name: nobody sees both in one picker
	if out := add(owner, 409, "", "Api"); out["code"] != "label_name_taken" || !strings.HasPrefix(out["title"].(string), "A project already has a label") {
		t.Errorf("workspace label over a project's: %v", out)
	}
	add(manager, 409, eng, "API")
	// Nobody sees a deleted project's labels, so they hold no name back.
	gone := createProjectFixture(t, owner, workspace, "old", "OLD", "Old")
	add(owner, 201, gone, "legacy")
	add(owner, 409, "", "Legacy")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE projects SET deleted_at = now() WHERE id = $1`, leafID(gone)); err != nil {
		t.Fatal(err)
	}
	add(owner, 201, "", "Legacy")
	// A pair from before the rule keeps working.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO labels (workspace_id, project_id, name) VALUES ($1, $2, 'regression')`, leafID(workspace), leafID(eng)); err != nil {
		t.Fatal(err)
	}
	list := issueBody(t, owner, 200, "GET", labels+"?projectId="+leafID(eng), nil, "", "")["items"].([]any)
	var ids []string
	for _, l := range list {
		if l := l.(map[string]any); strings.EqualFold(l["name"].(string), "regression") {
			ids = append(ids, l["id"].(string))
		}
	}
	if len(ids) != 2 {
		t.Fatalf("labels: %v", list)
	}
	issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Both", "labelIds": ids}, "", "both")
}

// P25-004, P10-011: a release is recorded once; reopening is the way to do it again.
func TestReleaseOnlyAnOpenMilestone(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	made := issueBody(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "1.0"}, "", "")
	path := eng + "/milestones/" + made["id"].(string)
	first := issueBody(t, owner, 200, "POST", path+"/release", fieldObject{"releaseName": "v1"}, `"1"`, "")
	if out := issueBody(t, owner, 409, "POST", path+"/release", fieldObject{"releaseName": "v2"}, `"2"`, ""); out["code"] != "milestone_released" {
		t.Errorf("released twice: %v", out)
	}
	if now := issueBody(t, owner, 200, "GET", path, nil, "", ""); now["releaseName"] != "v1" || now["releasedAt"] != first["releasedAt"] {
		t.Errorf("release rewritten: %v", now)
	}
	issueBody(t, owner, 200, "PUT", path, fieldObject{"name": "1.0", "state": "open"}, `"2"`, "")
	issueBody(t, owner, 200, "PUT", path, fieldObject{"name": "1.0", "state": "closed"}, `"3"`, "")
	if out := issueBody(t, owner, 409, "POST", path+"/release", fieldObject{}, `"4"`, ""); out["code"] != "milestone_closed" {
		t.Errorf("closed: %v", out)
	}
	issueBody(t, owner, 200, "PUT", path, fieldObject{"name": "1.0", "state": "open"}, `"4"`, "")
	issueBody(t, owner, 200, "POST", path+"/release", fieldObject{"releaseName": "v2"}, `"5"`, "")
}

// P13-001: a long discussion can be read from its end, and P04-002, P28-002: notifications by kind.
func TestNewestFirstAndKinds(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, eng, memberID, "contributor")
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Long", "assigneeIds": []string{memberID}}, "", "long")
	path := workspace + "/issues/" + issue["id"].(string)
	var ids []string
	for i := range 5 {
		ids = append(ids, issueBody(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText(fmt.Sprint("c", i))))}, issueTag(t, owner, path), fmt.Sprint("c", i))["id"].(string))
	}
	for _, list := range []string{"/comments", "/activity"} {
		all := func(order string) []string {
			var out []string
			query := "?limit=2&order=" + order
			for range 10 {
				page := issueBody(t, owner, 200, "GET", path+list+query, nil, "", "")
				out = append(out, itemIDs(page)...)
				next, ok := page["nextCursor"].(string)
				if !ok {
					break
				}
				query = "?limit=2&order=" + order + "&cursor=" + next
			}
			return out
		}
		oldest, newest := all("oldest"), all("newest")
		slices.Reverse(newest)
		if !slices.Equal(oldest, newest) || list == "/comments" && !slices.Equal(oldest, ids) || len(oldest) < 5 {
			t.Errorf("%s: oldest first %v, newest first reversed %v", list, oldest, newest)
		}
	}
	issueBody(t, owner, 422, "GET", path+"/comments?order=latest", nil, "", "")
	issueBody(t, owner, 422, "GET", path+"/activity?order=latest", nil, "", "")
	first := issueBody(t, owner, 200, "GET", path+"/comments?limit=1&order=newest", nil, "", "")
	if got := itemIDs(first); len(got) != 1 || got[0] != ids[4] {
		t.Errorf("newest comment: %v", got)
	}

	page := issueBody(t, member, 200, "GET", workspace+"/notifications?unread=true&kind=assigned", nil, "", "")
	if page["unreadCount"] != 6.0 || page["kindUnreadCount"] != 1.0 {
		t.Errorf("counts: %v of all, %v of the kind", page["unreadCount"], page["kindUnreadCount"])
	}
	if out := issueBody(t, member, 200, "POST", workspace+"/notifications/read-all?kind=assigned", nil, "", ""); out["updated"] != 1.0 {
		t.Errorf("marked %v", out)
	}
	if items, unread := inbox(t, member, workspace, "?unread=true"); unread != 5 || slices.Contains(kinds(items), "assigned") {
		t.Errorf("after one kind: %v unread, %v", unread, kinds(items))
	}
	issueBody(t, member, 422, "POST", workspace+"/notifications/read-all?kind=bogus", nil, "", "")
	// The workspace comes before the operation's own checks.
	missing := "/api/v4/workspaces/" + uuid.NewString()
	issueBody(t, member, 404, "POST", missing+"/notifications/read-all?kind=bogus", nil, "", "")
	issueBody(t, member, 404, "GET", missing+"/notifications?kind=bogus", nil, "", "")
	issueBody(t, member, 404, "PUT", missing+"/notifications", fieldObject{"ids": []any{}, "read": true}, "", "")
	if out := issueBody(t, member, 200, "POST", workspace+"/notifications/read-all", nil, "", ""); out["updated"] != 5.0 {
		t.Errorf("marked all: %v", out)
	}
}

// P26-001: writing back what is already there changes nothing, for every field an update takes.
func TestUnchangedUpdateIsANoOp(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, ownerID := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	label := issueBody(t, owner, 201, "POST", workspace+"/labels", fieldObject{"name": "api"}, "", "")["id"].(string)
	field := createFieldFixture(t, owner, workspace, fieldObject{"name": "Score", "kind": "integer", "active": true})
	setProjectType(t, owner, eng, "task", true, fieldObject{"fieldId": field, "required": false})
	text := document(paragraph(richText("Body")))
	values := []fieldObject{{"fieldId": field, "value": fieldObject{"integer": 3}}}
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Same", "description": text, "priority": "high",
		"dueDate": "2027-01-31", "assigneeIds": []string{ownerID}, "labelIds": []string{label}, "customFields": values}, "", "same")
	path := workspace + "/issues/" + issue["id"].(string)
	for _, body := range []fieldObject{{"title": "Same"}, {"title": " Same "}, {"description": text}, {"priority": "high"}, {"dueDate": fieldObject{"value": "2027-01-31"}},
		{"startDate": fieldObject{}}, {"assigneeIds": []string{ownerID}}, {"labelIds": []string{label}}, {"customFields": values}, {"parentId": fieldObject{}}, {"milestoneId": fieldObject{}}} {
		if out := issueBody(t, owner, 200, "PATCH", path, body, `"1"`, ""); out["version"] != 1.0 || out["title"] != "Same" {
			t.Errorf("%v: version %v", body, out["version"])
		}
	}
	if items := issueBody(t, owner, 200, "GET", path+"/activity", nil, "", "")["items"].([]any); len(items) != 1 {
		t.Errorf("activity: %v", items)
	}
	issueBody(t, owner, 412, "PATCH", path, fieldObject{"title": "Same"}, `"9"`, "")
	version := 1.0
	for _, body := range []fieldObject{{"labelIds": []string{}}, {"assigneeIds": []string{}}, {"customFields": []fieldObject{{"fieldId": field, "value": fieldObject{"integer": 4}}}}, {"title": "Other"}} {
		out := issueBody(t, owner, 200, "PATCH", path, body, fmt.Sprintf(`"%d"`, int(version)), "")
		if version++; out["version"] != version {
			t.Errorf("%v: version %v, want %v", body, out["version"], version)
		}
	}
}

// P08-001: only people who may import use up the workspace's import budget.
func TestRefusedImportsKeepTheBudget(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 2})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")
	parts := map[string]string{"mapping": `{"title":"title"}`}
	for range 4 {
		csvImport(t, viewer, 403, eng+"/imports/csv/preview", "", "title\nx\n", parts)
	}
	csvImport(t, owner, 200, eng+"/imports/csv/preview", "", "title\nx\n", parts)
	csvImport(t, owner, 200, eng+"/imports/csv/preview", "", "title\nx\n", parts)
	csvImport(t, owner, 429, eng+"/imports/csv/preview", "", "title\nx\n", parts)
}

// P25-013: the 21st unfinished upload says when room comes, and its uploader can find and delete the others.
func TestUnfinishedUploadsCanBeFound(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 1<<30)
	if err != nil {
		t.Fatal(err)
	}
	_, owner, workspace, _, _ := bootMembershipServerWithStorage(t, storage)
	other, otherID := registerWorkspaceMember(t, owner, workspace, "other@example.test", "member")
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, eng, otherID, "contributor")
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Files"}, "", "files")
	path := workspace + "/issues/" + issue["id"].(string)
	for i := range 20 {
		issueBody(t, owner, 201, "POST", path+"/attachments/initiate", attachmentInput(fmt.Sprintf("f%d.txt", i), []byte("x")), `"1"`, fmt.Sprint("f", i))
	}
	out, res := issueRequest(t, owner, 429, "POST", path+"/attachments/initiate", attachmentInput("one-more.txt", []byte("x")), `"1"`, "f20")
	if res.Header.Get("Retry-After") == "" || res.Header.Get("Retry-After") == "0" || !strings.Contains(fmt.Sprint(out["detail"]), "20 unfinished uploads") {
		t.Errorf("over the cap: %v, Retry-After %q", out, res.Header.Get("Retry-After"))
	}
	if page := issueBody(t, owner, 200, "GET", path+"/attachments", nil, "", ""); len(page["items"].([]any)) != 0 {
		t.Errorf("unfinished uploads in the list: %v", page)
	}
	mine := issueBody(t, owner, 200, "GET", path+"/attachments?unfinished=true", nil, "", "")["items"].([]any)
	if len(mine) != 20 {
		t.Fatalf("own unfinished uploads: %d", len(mine))
	}
	if theirs := issueBody(t, other, 200, "GET", path+"/attachments?unfinished=true", nil, "", "")["items"].([]any); len(theirs) != 0 {
		t.Errorf("someone else sees them: %v", theirs)
	}
	one := mine[0].(map[string]any)
	issueRequest(t, owner, 204, "DELETE", path+"/attachments/"+one["id"].(string), nil, fmt.Sprintf(`"%v"`, one["version"]), "")
	issueBody(t, owner, 201, "POST", path+"/attachments/initiate", attachmentInput("one-more.txt", []byte("x")), `"1"`, "f21")
}

// P26-013: a client that floods the stream is read slowly, not served faster than people type.
func TestEventStreamInboundPace(t *testing.T) {
	// Serial (ADR 0202): asserts a minimum duration.
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 10 * time.Second})
	s := openStream(t, owner, workspace)
	for range 60 {
		s.send(map[string]any{"type": "nonsense"})
	}
	start := time.Now()
	for range 30 {
		s.next("error")
	}
	if took := time.Since(start); took < time.Second {
		t.Errorf("30 of 60 messages answered in %v", took)
	}
}
