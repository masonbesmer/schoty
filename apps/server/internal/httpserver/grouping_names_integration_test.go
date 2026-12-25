//go:build integration

package httpserver_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
)

// V7-5 (ADR 0059): grouping by custom field, accent preference, comment author names
// and assignable users.

func TestViewGroupingByField(t *testing.T) {
	t.Parallel()
	_, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	private := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	grantFixture(t, owner, project, memberID, "manager") // edits the project's views
	choiceDef := fieldObject{"name": "Platform", "kind": "single-select", "active": true,
		"options": []fieldObject{{"id": "3db91f66-ebb0-43e0-b54a-af8bd80109e4", "name": "iOS", "active": true}}}
	choice := createFieldFixture(t, owner, workspace, choiceDef)
	flag := createFieldFixture(t, owner, workspace, fieldObject{"name": "Blocked", "kind": "boolean", "active": true})
	people := createFieldFixture(t, owner, workspace, fieldObject{"name": "Reviewers", "kind": "multi-user", "active": true})
	text := createFieldFixture(t, owner, workspace, fieldObject{"name": "Notes", "kind": "short-text", "active": true})
	unbound := createFieldFixture(t, owner, workspace, fieldObject{"name": "Unbound", "kind": "multi-select", "active": true,
		"options": []fieldObject{{"id": "c8f4dc24-0fc5-4ef6-b832-90ffd6205742", "name": "A", "active": true}}})
	secret := createFieldFixture(t, owner, workspace, fieldObject{"name": "Secret", "kind": "user", "active": true})
	foreign := createFieldFixture(t, owner, otherWorkspace, fieldObject{"name": "Foreign", "kind": "boolean", "active": true})
	bind := func(id string) fieldObject { return fieldObject{"fieldId": id, "required": false} }
	setProjectType(t, owner, project, "task", true, bind(choice), bind(flag), bind(people), bind(text))
	setProjectType(t, owner, private, "task", true, bind(secret))

	views := workspace + "/views"
	create := func(c *client, want int, key, scope string, display map[string]any) map[string]any {
		t.Helper()
		row, _ := issueRequest(t, c, want, "POST", views, map[string]any{"name": key, "scope": scope, "query": map[string]any{}, "display": display}, "", key)
		return row
	}
	grouped := func(id string) map[string]any {
		return map[string]any{"layout": "list", "grouping": "field", "groupFieldId": id, "columns": []string{}}
	}
	// Supported kinds applicable in a readable project are stored.
	for _, id := range []string{choice, flag, people} {
		row := create(member, 201, "ok-"+id, "personal", grouped(id))
		got, _ := issueRequest(t, member, 200, "GET", views+"/"+row["id"].(string), nil, "", "")
		if d := got["display"].(map[string]any); d["grouping"] != "field" || d["groupFieldId"] != id {
			t.Fatalf("grouping not stored: %v", d)
		}
	}
	// Unsupported kind, not applicable, applicable only where the caller cannot read,
	// another workspace's, unknown, missing or misplaced groupFieldId: 422.
	for name, display := range map[string]map[string]any{
		"text":     grouped(text),
		"unbound":  grouped(unbound),
		"hidden":   grouped(secret),
		"foreign":  grouped(foreign),
		"unknown":  grouped("0193a1b2-0000-7000-8000-0000000000ff"),
		"missing":  {"layout": "list", "grouping": "field", "columns": []string{}},
		"stray-id": {"layout": "list", "grouping": "status", "groupFieldId": choice, "columns": []string{}},
		"none-id":  {"layout": "list", "grouping": "none", "groupFieldId": choice, "columns": []string{}},
	} {
		if out := create(member, 422, "bad-"+name, "personal", display); out["code"] != "invalid_saved_view" {
			t.Fatalf("%s: %v", name, out)
		}
	}
	// The owner reads the private project, so may group by its field; a member's copy of
	// that shared view drops the grouping it could not save.
	shared := create(owner, 201, "shared", "workspace", grouped(secret))
	copied, _ := issueRequest(t, member, 201, "POST", views+"/"+shared["id"].(string)+"/duplicate", nil, "", "dup")
	if d := copied["display"].(map[string]any); d["grouping"] != "none" || d["groupFieldId"] != nil {
		t.Fatalf("copy kept an unsavable grouping: %v", d)
	}
	// A copy keeps a grouping the caller can read.
	readable := create(owner, 201, "readable", "workspace", grouped(flag))
	copied, _ = issueRequest(t, member, 201, "POST", views+"/"+readable["id"].(string)+"/duplicate", nil, "", "dup-readable")
	if d := copied["display"].(map[string]any); d["grouping"] != "field" || d["groupFieldId"] != flag {
		t.Fatalf("copy dropped a readable grouping: %v", d)
	}
	// An owner editing the member's project view is checked as the editor: the owner may
	// group it by the field of the private project, the member may not.
	input := func(display map[string]any) map[string]any {
		return map[string]any{"name": "member-shared", "scope": "project", "scopeId": leafID(project), "query": map[string]any{}, "display": display}
	}
	memberShared, _ := issueRequest(t, member, 201, "POST", views, input(grouped(flag)), "", "member-shared")
	sharedPath := views + "/" + memberShared["id"].(string)
	issueRequest(t, member, 422, "PUT", sharedPath, input(grouped(secret)), `"1"`, "")
	if out, _ := issueRequest(t, owner, 200, "PUT", sharedPath, input(grouped(secret)), `"1"`, ""); out["display"].(map[string]any)["groupFieldId"] != secret {
		t.Fatalf("admin edit: %v", out)
	}
	// A field deactivated later: the view keeps its grouping; saving it again is refused.
	kept := create(member, 201, "kept", "personal", grouped(choice))
	choiceDef["active"] = false
	issueRequest(t, owner, 200, "PUT", workspace+"/fields/"+choice, fieldObject{"definition": choiceDef}, `"1"`, "")
	path := views + "/" + kept["id"].(string)
	got, res := issueRequest(t, member, 200, "GET", path, nil, "", "")
	if d := got["display"].(map[string]any); d["grouping"] != "field" || d["groupFieldId"] != choice {
		t.Fatalf("deactivation changed the stored grouping: %v", d)
	}
	// Sent back unchanged it is kept; changing to another unusable field is refused.
	resaved, res := issueRequest(t, member, 200, "PUT", path, map[string]any{"name": "renamed", "scope": "personal", "query": map[string]any{}, "display": grouped(choice)}, res.Header.Get("ETag"), "")
	if d := resaved["display"].(map[string]any); d["grouping"] != "field" || d["groupFieldId"] != choice {
		t.Fatalf("unchanged grouping not kept: %v", d)
	}
	issueRequest(t, member, 422, "PUT", path, map[string]any{"name": "renamed", "scope": "personal", "query": map[string]any{}, "display": grouped(text)}, res.Header.Get("ETag"), "")
	issueRequest(t, member, 200, "PUT", path, map[string]any{"name": "again", "scope": "personal", "query": map[string]any{}}, res.Header.Get("ETag"), "")
}

func TestAccentPreference(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	prefs := "/api/v4/me/preferences"
	accent := func(c *client) any {
		t.Helper()
		row, _ := issueRequest(t, c, 200, "GET", prefs, nil, "", "")
		return row["accent"]
	}
	if accent(owner) != "blue" {
		t.Fatal("default accent must be blue")
	}
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{"accent": "graphite"}, "", ""); row["accent"] != "graphite" {
		t.Fatalf("patch: %v", row)
	}
	if accent(owner) != "graphite" || accent(member) != "blue" {
		t.Fatal("accent must be stored per user")
	}
	for _, bad := range []any{"magenta", ""} {
		issueRequest(t, owner, 422, "PATCH", prefs, map[string]any{"accent": bad}, "", "")
	}
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{}, "", ""); row["accent"] != "graphite" {
		t.Fatalf("empty patch changed the accent: %v", row)
	}
	if code, out, _ := owner.do("PATCH", prefs, `{"accent":"red"}`, map[string]string{"Origin": "https://evil.example"}); code != 403 {
		t.Fatalf("foreign origin: %d %v", code, out)
	}
	if accent(owner) != "graphite" {
		t.Fatal("foreign-origin patch changed the accent")
	}
	issueRequest(t, &client{t: t, srv: owner.srv}, 401, "GET", prefs, nil, "", "")
	token, _ := issueRequest(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if out, _ := issueRequest(t, bearer, 403, "GET", prefs, nil, "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("token: %v", out)
	}
}

// ADR 0095: the display time zone is per account, null (the device's zone) by default, an IANA
// name the server knows otherwise; omitting it keeps it and null clears it.
func TestTimeZonePreference(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	prefs := "/api/v4/me/preferences"
	get := func(c *client) map[string]any {
		t.Helper()
		row, _ := issueRequest(t, c, 200, "GET", prefs, nil, "", "")
		return row
	}
	if row := get(owner); row["timeZone"] != nil || row["accent"] != "blue" {
		t.Fatalf("default must be null (device zone): %v", row)
	}
	if _, present := get(owner)["timeZone"]; !present {
		t.Fatal("timeZone must be sent as null, not omitted")
	}
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{"timeZone": "America/New_York"}, "", ""); row["timeZone"] != "America/New_York" || row["accent"] != "blue" {
		t.Fatalf("patch: %v", row)
	}
	if get(owner)["timeZone"] != "America/New_York" || get(member)["timeZone"] != nil {
		t.Fatal("time zone must be stored per user")
	}
	// Changing the accent alone keeps the zone; changing both in one request writes both.
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{"accent": "teal"}, "", ""); row["timeZone"] != "America/New_York" || row["accent"] != "teal" {
		t.Fatalf("accent-only patch: %v", row)
	}
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{"accent": "red", "timeZone": "Asia/Kolkata"}, "", ""); row["timeZone"] != "Asia/Kolkata" || row["accent"] != "red" {
		t.Fatalf("combined patch: %v", row)
	}
	for _, bad := range []any{"Mars/Olympus_Mons", "", "Local", "../../etc/passwd", "UTC+3", strings.Repeat("A", 65)} {
		if out, _ := issueRequest(t, owner, 422, "PATCH", prefs, map[string]any{"timeZone": bad}, "", ""); out["code"] != "validation_failed" {
			t.Fatalf("%q: %v", bad, out)
		}
	}
	// A refused zone writes nothing, not even a valid accent in the same request.
	issueRequest(t, owner, 422, "PATCH", prefs, map[string]any{"accent": "green", "timeZone": "Nowhere/Land"}, "", "")
	if row := get(owner); row["timeZone"] != "Asia/Kolkata" || row["accent"] != "red" {
		t.Fatalf("refused patch changed preferences: %v", row)
	}
	if row, _ := issueRequest(t, owner, 200, "PATCH", prefs, map[string]any{"timeZone": nil}, "", ""); row["timeZone"] != nil || row["accent"] != "red" {
		t.Fatalf("null must clear the zone: %v", row)
	}
	// The first write for a user without a row (member) sets only the zone and keeps the default accent.
	if row, _ := issueRequest(t, member, 200, "PATCH", prefs, map[string]any{"timeZone": "UTC"}, "", ""); row["timeZone"] != "UTC" || row["accent"] != "blue" {
		t.Fatalf("first write: %v", row)
	}
	token, _ := issueRequest(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if out, _ := issueRequest(t, bearer, 403, "PATCH", prefs, map[string]any{"timeZone": "UTC"}, "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("token: %v", out)
	}
}

func TestCommentAuthorNames(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, writerID, "contributor")
	if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET display_name = 'Robin Writer' WHERE id = $1", writerID); err != nil {
		t.Fatal(err)
	}
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Names"}, "", "names")
	comments := workspace + "/issues/" + issue["id"].(string) + "/comments"
	body := func(text string) fieldObject { return fieldObject{"body": document(paragraph(richText(text)))} }
	created, _ := issueRequest(t, writer, 201, "POST", comments, body("first"), `"1"`, "c1")
	if created["authorName"] != "Robin Writer" {
		t.Fatalf("create: %v", created)
	}
	gone, _ := issueRequest(t, owner, 201, "POST", comments, body("second"), `"1"`, "c2")
	issueRequest(t, owner, 204, "DELETE", comments+"/"+gone["id"].(string), nil, `"1"`, "")
	names := func(want ...any) {
		t.Helper()
		page, _ := issueRequest(t, owner, 200, "GET", comments, nil, "", "")
		raw, _ := json.Marshal(page)
		if strings.Contains(string(raw), "@") {
			t.Fatalf("comment response holds an email address: %s", raw)
		}
		var got []any
		for _, item := range page["items"].([]any) {
			got = append(got, item.(map[string]any)["authorName"])
		}
		if !slices.Equal(got, want) {
			t.Fatalf("author names %v, want %v", got, want)
		}
	}
	names("Robin Writer", nil) // a deleted comment has neither author id nor name
	if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET status = 'disabled' WHERE id = $1", writerID); err != nil {
		t.Fatal(err)
	}
	names("Robin Writer", nil) // a disabled account is still a member
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/members/"+writerID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	names("Former member", nil)
}

func TestAssignableUsers(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	d, owner, workspace, otherWorkspace, ownerID := bootServer(t, httpserver.Deps{Plugins: pluginConfig(recv, "127.0.0.1")})
	contributor, contributorID := registerWorkspaceMember(t, owner, workspace, "contributor@example.test", "member")
	lead, leadID := registerWorkspaceMember(t, owner, workspace, "lead@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	commenter, commenterID := registerWorkspaceMember(t, owner, workspace, "commenter@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, workspace, "outsider@example.test", "member")
	_, disabledID := registerWorkspaceMember(t, owner, workspace, "disabled@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, contributorID, "contributor")
	grantFixture(t, owner, project, leadID, "manager")
	grantFixture(t, owner, project, disabledID, "contributor")
	grantFixture(t, owner, project, viewerID, "viewer")
	grantFixture(t, owner, project, guestID, "viewer")
	grantFixture(t, owner, project, commenterID, "guest-commenter")
	// An agent's service identity is assignable; a plugin's is not (ADR 0053, 0059).
	agent, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Agent"}, "", "")
	agentID := agent["id"].(string)
	grantFixture(t, owner, project, agentID, "contributor")
	plugin, _ := issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": testManifest(recv.URL+"/hook", []string{"issues:read"}, nil),
		"scopes": []string{"issues:read"}, "events": []string{}, "projects": []string{leafID(project)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}, "", "")
	pluginID := plugin["install"].(map[string]any)["serviceIdentityId"].(string)
	if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET status = 'disabled' WHERE id = $1", disabledID); err != nil {
		t.Fatal(err)
	}
	path := project + "/assignable-users"
	list := func(c *client, query string) []string {
		t.Helper()
		var ids []string
		for range 10 {
			page, _ := issueRequest(t, c, 200, "GET", path+query, nil, "", "")
			for _, item := range page["items"].([]any) {
				row := item.(map[string]any)
				if row["displayName"] == "" || len(row) != 2 {
					t.Fatalf("assignable user carries other fields: %v", row)
				}
				ids = append(ids, row["id"].(string))
			}
			cursor, ok := page["nextCursor"].(string)
			if !ok {
				return ids
			}
			query = "?limit=1&cursor=" + cursor
		}
		t.Fatal("paging did not end")
		return nil
	}
	everyone := []string{ownerID, contributorID, leadID, viewerID, agentID}
	slices.Sort(everyone)
	for name, c := range map[string]*client{"owner": owner, "contributor": contributor, "lead": lead} {
		if got := list(c, ""); !slices.Equal(got, everyone) {
			t.Fatalf("%s sees %v, want %v", name, got, everyone)
		}
		if got := list(c, "?limit=1"); !slices.Equal(got, everyone) {
			t.Fatalf("%s pages %v, want %v", name, got, everyone)
		}
	}
	// Below contributor: at most oneself; guests are never assignable.
	if got := list(viewer, ""); !slices.Equal(got, []string{viewerID}) {
		t.Fatalf("viewer sees %v", got)
	}
	for name, c := range map[string]*client{"guest": guest, "guest-commenter": commenter} {
		if got := list(c, ""); len(got) != 0 {
			t.Fatalf("%s sees %v", name, got)
		}
	}
	// The plugin's own token reads the list (its grant is viewer: it sees at most itself,
	// and it is not assignable).
	if got := list(&client{t: t, srv: owner.srv, bearer: plugin["token"].(string)}, ""); len(got) != 0 {
		t.Fatalf("plugin token sees %v", got)
	}
	issueRequest(t, outsider, 404, "GET", path, nil, "", "")
	issueRequest(t, contributor, 404, "GET", otherWorkspace+"/projects/"+leafID(project)+"/assignable-users", nil, "", "")
	issueRequest(t, owner, 404, "GET", otherWorkspace+"/projects/"+leafID(project)+"/assignable-users", nil, "", "")
	// Personal tokens with issues:read may list, as they may read milestones.
	token, _ := issueRequest(t, contributor, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "cli", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if got := list(bearer, ""); !slices.Equal(got, everyone) {
		t.Fatalf("token sees %v", got)
	}
	issueRequest(t, bearer, 404, "GET", otherWorkspace+"/projects/"+leafID(project)+"/assignable-users", nil, "", "")
	writeOnly, _ := issueRequest(t, contributor, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "writer", "scopes": []string{"issues:write"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	if out, _ := issueRequest(t, &client{t: t, srv: owner.srv, bearer: writeOnly["secret"].(string)}, 403, "GET", path, nil, "", ""); out["code"] != "insufficient_scope" {
		t.Fatalf("scope: %v", out)
	}
	// The list matches the assignee rule: listed people can be assigned, others cannot.
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Assign", "assigneeIds": everyone}, "", "a1")
	if got := issue["assigneeIds"].([]any); len(got) != len(everyone) {
		t.Fatalf("assignees %v", got)
	}
	for _, id := range []string{guestID, commenterID, disabledID, pluginID} {
		issueRequest(t, owner, 422, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "No", "assigneeIds": []string{id}}, "", "n-"+id)
	}
}
