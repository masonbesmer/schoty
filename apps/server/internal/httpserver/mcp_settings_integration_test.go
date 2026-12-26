//go:build integration

package httpserver_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"schoty/internal/httpserver"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// settingsToken makes a personal token of c with the scopes and returns its id and a REST client that uses it.
func settingsToken(t *testing.T, c *client, workspace string, scopes ...string) (string, *client) {
	t.Helper()
	out, _ := issueRequest(t, c, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": strings.Join(scopes, " "), "scopes": scopes}, "", "")
	return out["token"].(map[string]any)["id"].(string), &client{t: t, srv: c.srv, bearer: out["secret"].(string)}
}

// callSettings calls a settings operation and returns its body and version.
func callSettings(t *testing.T, cs *mcp.ClientSession, args map[string]any) (map[string]any, float64) {
	t.Helper()
	out, _ := mcpCall(t, cs, "call_settings_operation", args, false)
	body, _ := out["body"].(map[string]any)
	version, _ := out["version"].(float64)
	return body, version
}

func refuseSettings(t *testing.T, cs *mcp.ClientSession, want string, args map[string]any) {
	t.Helper()
	if _, msg := mcpCall(t, cs, "call_settings_operation", args, true); !strings.Contains(msg, want) {
		t.Errorf("%v: %q, want %s", args["operation"], msg, want)
	}
}

// ADR 0201: an agent changes a pipeline over MCP, from the agent profile to the published stages.
func TestMCPSettingsPipeline(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	tokenID, rest := settingsToken(t, owner, workspace, "mcp", "settings")
	cs := mcpConnect(t, owner.srv, rest.bearer)
	if names := mcpToolNames(t, cs); !slices.Equal(names, []string{"call_settings_operation", "find_settings_operations", "set_pipeline"}) {
		t.Fatalf("settings token's tools: %v", names)
	}

	// Finding an operation, then its schema.
	found, _ := mcpCall(t, cs, "find_settings_operations", map[string]any{"search": "agent profile create"}, false)
	if first := found["operations"].([]any)[0].(map[string]any); first["operation"] != "createAgentProfile" || first["method"] != "POST" {
		t.Fatalf("first hit: %v", first)
	}
	detail, _ := mcpCall(t, cs, "find_settings_operations", map[string]any{"operation": "createAgentProfile"}, false)
	if body := detail["detail"].(map[string]any)["body"].(map[string]any); body["properties"].(map[string]any)["capabilities"] == nil {
		t.Fatalf("createAgentProfile: %v", detail)
	}

	bot, _ := callSettings(t, cs, map[string]any{"operation": "createServiceIdentity", "body": map[string]any{"name": "Coder"}})
	profile, version := callSettings(t, cs, map[string]any{"operation": "createAgentProfile", "body": map[string]any{"serviceIdentityId": bot["id"],
		"displayName": "Coder", "avatarColor": "#336699", "capabilities": []string{"planning"}}})
	changed, _ := callSettings(t, cs, map[string]any{"operation": "updateAgentProfile", "pathParams": map[string]string{"agentProfile": profile["id"].(string)},
		"version": version, "body": map[string]any{"capabilities": []string{"planning", "coding"}}})
	if fmt.Sprint(changed["capabilities"]) != "[planning coding]" {
		t.Fatalf("profile: %v", changed)
	}

	// Plan, then code after a person approves the plan.
	plan := map[string]any{"id": "plan", "capability": "planning", "plan": true}
	code := map[string]any{"id": "code", "name": "Write the code", "capability": "coding", "needs": []string{"plan"}, "approval": true, "timeoutSeconds": 7200}
	made, _ := mcpCall(t, cs, "set_pipeline", map[string]any{"projectId": leafID(eng), "name": "Plan and code", "stages": []any{plan, code}}, false)
	if made["published"] != true || made["publishedVersion"] != 1.0 || len(made["problems"].([]any)) != 0 {
		t.Fatalf("set_pipeline: %v", made)
	}
	path := eng + "/pipelines/" + made["pipelineId"].(string)
	stages := func() []any {
		t.Helper()
		return issueBody(t, owner, 200, "GET", path, nil, "", "")["published"].(map[string]any)["stages"].([]any)
	}
	if got := stages(); len(got) != 2 || got[0].(map[string]any)["plan"] != true || got[1].(map[string]any)["approval"] != true ||
		fmt.Sprint(got[1].(map[string]any)["needs"]) != "[plan]" || got[1].(map[string]any)["timeoutSeconds"] != 7200.0 || got[0].(map[string]any)["timeoutSeconds"] != 3600.0 {
		t.Fatalf("published stages: %v", got)
	}

	// A replacement needs the version that was read.
	replace := map[string]any{"projectId": leafID(eng), "pipelineId": made["pipelineId"], "name": "Plan and code", "stages": []any{plan, code}}
	if _, msg := mcpCall(t, cs, "set_pipeline", replace, true); !strings.Contains(msg, "expectedVersion") {
		t.Fatalf("no version: %s", msg)
	}
	replace["expectedVersion"] = 1
	if _, msg := mcpCall(t, cs, "set_pipeline", replace, true); !strings.Contains(msg, "stale_version") {
		t.Fatalf("stale version: %s", msg)
	}
	// Without the approval the plan needs, the draft is kept, the problem named and the published version unchanged.
	code["approval"] = false
	replace["expectedVersion"] = made["version"]
	broken, _ := mcpCall(t, cs, "set_pipeline", replace, false)
	problems := broken["problems"].([]any)
	if broken["published"] != false || len(problems) != 1 || problems[0].(map[string]any)["stageId"] != "code" || !strings.Contains(fmt.Sprint(problems), "approve the plan") {
		t.Fatalf("broken pipeline: %v", broken)
	}
	if got := stages(); got[1].(map[string]any)["approval"] != true {
		t.Fatal("a draft with problems changed the published version")
	}
	refuseSettings(t, cs, "invalid_pipeline", map[string]any{"operation": "publishPipeline", "version": broken["version"],
		"pathParams": map[string]string{"project": leafID(eng), "pipeline": made["pipelineId"].(string)}})
	code["approval"], replace["expectedVersion"] = true, broken["version"]
	if fixed, _ := mcpCall(t, cs, "set_pipeline", replace, false); fixed["published"] != true || fixed["publishedVersion"] != 2.0 {
		t.Fatalf("fixed pipeline: %v", fixed)
	}
	// The generic tool reads and changes the same pipeline.
	if list, _ := callSettings(t, cs, map[string]any{"operation": "listPipelines", "pathParams": map[string]string{"project": leafID(eng)}}); len(list["items"].([]any)) != 1 {
		t.Fatalf("pipelines: %v", list)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action IN ('pipeline.created', 'pipeline.updated', 'pipeline.published') AND details->>'tokenId' = $1`, tokenID); n != 5 {
		t.Fatalf("%d audited pipeline writes with the token, want 5", n)
	}
}

// ADR 0201: who gets the scope, what it never reaches, and that other tokens stay as they were.
func TestSettingsTokenBounds(t *testing.T) {
	t.Parallel()
	d, owner, workspace, workspaceB, ownerID := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	_, rest := settingsToken(t, owner, workspace, "mcp", "settings")
	cs := mcpConnect(t, owner.srv, rest.bearer)

	// Only a person's own token can have it, and making one needs a recent password.
	bot := issueBody(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Bot"}, "", "")
	botTokens := workspace + "/service-identities/" + bot["id"].(string) + "/tokens"
	if out := issueBody(t, owner, 422, "POST", botTokens, fieldObject{"name": "x", "scopes": []string{"mcp", "settings"}}, "", ""); !strings.Contains(fmt.Sprint(out["fieldErrors"]), "not_allowed") {
		t.Errorf("settings scope for a service identity: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out := issueBody(t, owner, 403, "POST", workspace+"/me/api-tokens", fieldObject{"name": "x", "scopes": []string{"settings"}}, "", ""); out["code"] != "recent_auth_required" {
		t.Errorf("settings token without a recent password: %v", out)
	}
	// A session keeps its own check; the token stands on the confirmation it was made with.
	if out := issueBody(t, owner, 403, "POST", workspace+"/issue-types", fieldObject{"key": "risk", "settings": fieldObject{"name": "Risk", "icon": "alert"}}, "", ""); out["code"] != "recent_auth_required" {
		t.Errorf("session without a recent password: %v", out)
	}
	callSettings(t, cs, map[string]any{"operation": "createIssueType", "body": map[string]any{"key": "risk", "settings": map[string]any{"name": "Risk", "icon": "alert"}}})
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}

	// Closed operations, over MCP by name and over REST.
	for _, id := range []string{"createMyAPIToken", "createServiceIdentityToken", "revokeMyAPIToken", "rotateAutomationSecret", "createPublication", "createGitConnection",
		"updateGitConnection", "createModelProvider", "updateModelProvider", "installPlugin", "updatePlugin", "deleteWorkspace", "purgeProject", "exportWorkspace", "listWorkspaceAuditEvents",
		"approveApproval", "createIssue", "changeMyPassword", "beginTotp", "registerPasskey", "listMySessions", "startBackup", "listUsers", "createInvite"} {
		refuseSettings(t, cs, "token_not_allowed", map[string]any{"operation": id})
	}
	refuseSettings(t, cs, "no operation", map[string]any{"operation": "dropEverything"})
	for _, c := range [][2]string{
		{"POST", workspace + "/me/api-tokens"}, {"GET", workspace + "/me/api-tokens"}, {"POST", botTokens}, {"POST", workspace + "/git/connections"},
		{"POST", workspace + "/model-providers"}, {"POST", workspace + "/plugins"}, {"DELETE", workspace}, {"POST", eng + "/purge"}, {"GET", workspace + "/export"},
		{"GET", workspace + "/audit-events"}, {"DELETE", workspace + "/issues/" + leafID(eng)}, {"PUT", "/api/v4/me/password"}, {"POST", "/api/v4/me/totp"}, {"GET", "/api/v4/me/sessions"},
		{"POST", "/api/v4/me/passkeys/options"}, {"POST", "/api/v4/auth/reauthenticate"}, {"GET", "/api/v4/admin/backups"}, {"GET", "/api/v4/admin/users"}, {"POST", "/api/v4/workspaces/import"},
	} {
		if out := issueBody(t, rest, 403, c[0], c[1], nil, `"1"`, ""); out["code"] != "token_not_allowed" {
			t.Errorf("%s %s: %v", c[0], c[1], out["code"])
		}
	}
	// What asks for a password and is not on the list still does, and says where to go.
	_, version := callSettings(t, cs, map[string]any{"operation": "getWorkspace"})
	refuseSettings(t, cs, "Schoty web app. (recent_auth_required, 403)", map[string]any{"operation": "updateWorkspace", "version": version,
		"body": map[string]any{"name": "Default", "publicBoards": "managers"}})
	if renamed, _ := callSettings(t, cs, map[string]any{"operation": "updateWorkspace", "version": version, "body": map[string]any{"name": "Night City"}}); renamed["name"] != "Night City" {
		t.Errorf("renamed: %v", renamed)
	}

	// Another workspace, although the token's person is its owner too; versions; arguments.
	refuseSettings(t, cs, "(not_found, 404)", map[string]any{"operation": "getWorkspace", "pathParams": map[string]string{"workspace": leafID(workspaceB)}})
	issueBody(t, rest, 404, "GET", workspaceB, nil, "", "")
	project := map[string]string{"project": leafID(eng)}
	refuseSettings(t, cs, "Give version", map[string]any{"operation": "updateProject", "pathParams": project, "body": map[string]any{"name": "X"}})
	refuseSettings(t, cs, "stale_version", map[string]any{"operation": "updateProject", "pathParams": project, "version": 99, "body": map[string]any{"name": "X"}})
	refuseSettings(t, cs, "Give pathParams.project", map[string]any{"operation": "getProject"})
	refuseSettings(t, cs, "no path parameter", map[string]any{"operation": "getProject", "pathParams": map[string]string{"project": leafID(eng), "porject": "x"}})
	refuseSettings(t, cs, "nmae: unknown_property", map[string]any{"operation": "createServiceIdentity", "body": map[string]any{"nmae": "X"}})
	refuseSettings(t, cs, "takes no body", map[string]any{"operation": "listProjects", "body": map[string]any{"a": 1}})
	refuseSettings(t, cs, "bad_request", map[string]any{"operation": "getProject", "pathParams": map[string]string{"project": "../../members"}})
	if page, _ := callSettings(t, cs, map[string]any{"operation": "listIssueTypes", "query": map[string]any{"limit": 1}}); len(page["items"].([]any)) != 1 || page["nextCursor"] == nil {
		t.Errorf("a page of one type: %v", page)
	}

	// Tokens without the scope: as before.
	_, reader := settingsToken(t, owner, workspace, "mcp", "issues:read", "issues:write", "agent")
	for _, path := range []string{workspace + "/members", workspace + "/workflows", eng + "/pipelines", workspace + "/agent-profiles"} {
		if out := issueBody(t, reader, 403, "GET", path, nil, "", ""); out["code"] != "token_not_allowed" {
			t.Errorf("GET %s without the scope: %v", path, out["code"])
		}
	}
	issueBody(t, reader, 200, "GET", workspace, nil, "", "")
	readerSession := mcpConnect(t, owner.srv, reader.bearer)
	if names := mcpToolNames(t, readerSession); slices.Contains(names, "call_settings_operation") || slices.Contains(names, "set_pipeline") {
		t.Errorf("tools without the scope: %v", names)
	}
	refuseSettings(t, readerSession, "lacks the settings scope", map[string]any{"operation": "getWorkspace"})
	// Settings alone reaches REST but not /mcp, and no issues.
	_, only := settingsToken(t, owner, workspace, "settings")
	issueBody(t, only, 200, "GET", workspace+"/workflows", nil, "", "")
	issueBody(t, only, 403, "GET", workspace+"/issues", nil, "", "")
	if pb := mcpProblem(t, owner.srv, only.bearer); pb.Code != "insufficient_scope" {
		t.Errorf("settings token without mcp: %v", pb.Code)
	}
}

// ADR 0201: the owner decided that a settings token may write what needs a confirmed password of a session. Each group
// works for an owner, over MCP, and is refused for a member whose role does not allow it.
func TestSettingsTokenConfirmedGroups(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, ownerID := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	grantFixture(t, owner, eng, memberID, "viewer")
	_, otherID := registerWorkspaceMember(t, owner, workspace, "other@example.test", "member")
	tokenID, rest := settingsToken(t, owner, workspace, "mcp", "settings")
	cs := mcpConnect(t, owner.srv, rest.bearer)
	// Two more tokens: one MCP token may write 30 times a minute.
	_, second := settingsToken(t, owner, workspace, "mcp", "settings")
	cs2 := mcpConnect(t, owner.srv, second.bearer)
	_, memberToken := settingsToken(t, member, workspace, "mcp", "settings")
	low := mcpConnect(t, owner.srv, memberToken.bearer)
	eventsBefore := count(t, d, `SELECT count(*) FROM audit_events WHERE actor_user_id = $1`, memberID)
	refused := func(args map[string]any) {
		t.Helper()
		if _, msg := mcpCall(t, low, "call_settings_operation", args, true); !strings.Contains(msg, "403)") || strings.Contains(msg, "recent_auth_required") || strings.Contains(msg, "token_not_allowed") {
			t.Errorf("%v: refused as %q, not for the role", args["operation"], msg)
		}
	}
	projectPath := map[string]string{"project": leafID(eng)}
	projectVersion := func(cs *mcp.ClientSession) float64 {
		t.Helper()
		_, v := callSettings(t, cs, map[string]any{"operation": "getProject", "pathParams": projectPath})
		return v
	}

	// Issue types and custom fields.
	issueType := map[string]any{"operation": "createIssueType", "body": map[string]any{"key": "incident", "settings": map[string]any{"name": "Incident", "icon": "alert"}}}
	refused(issueType)
	callSettings(t, cs, issueType)
	field := map[string]any{"operation": "createFieldDefinition", "body": map[string]any{"name": "Severity", "kind": "integer", "active": true}}
	refused(field)
	made, fieldVersion := callSettings(t, cs, field)
	renamed, _ := callSettings(t, cs, map[string]any{"operation": "updateFieldDefinition", "pathParams": map[string]string{"field": made["id"].(string)}, "version": fieldVersion,
		"body": map[string]any{"definition": map[string]any{"name": "Impact", "kind": "integer", "active": true}}})
	if renamed["definition"].(map[string]any)["name"] != "Impact" {
		t.Errorf("field: %v", renamed)
	}
	bind := map[string]any{"operation": "setProjectIssueType", "pathParams": map[string]string{"project": leafID(eng), "typeId": "incident"}, "version": projectVersion(cs),
		"body": map[string]any{"active": true, "fields": []any{map[string]any{"fieldId": made["id"], "required": false}}}}
	refused(bind)
	callSettings(t, cs, bind)

	// Workflows: draft, preview, publish, and bind to a project's type.
	flow := map[string]any{"operation": "createWorkflow", "body": map[string]any{"name": "Short", "definition": map[string]any{"initialStatus": "todo",
		"statuses":    []any{workflowStatus("todo", "todo"), workflowStatus("done", "done")},
		"transitions": []any{map[string]any{"id": startTransition, "name": "Finish", "from": "todo", "to": "done"}}}}}
	refused(flow)
	created, flowVersion := callSettings(t, cs, flow)
	flowPath := map[string]string{"workflow": created["id"].(string)}
	preview, _ := callSettings(t, cs, map[string]any{"operation": "previewWorkflowPublication", "pathParams": flowPath, "version": flowVersion, "body": map[string]any{"mappings": []any{}}})
	publish := map[string]any{"operation": "publishWorkflow", "pathParams": flowPath, "version": flowVersion, "body": map[string]any{"mappings": []any{}, "previewToken": preview["previewToken"]}}
	refused(publish)
	callSettings(t, cs, publish)
	callSettings(t, cs, map[string]any{"operation": "bindProjectWorkflow", "pathParams": map[string]string{"project": leafID(eng), "typeId": "incident"}, "version": projectVersion(cs),
		"body": map[string]any{"workflowId": created["id"], "version": 1}})

	// Projects.
	newProject := map[string]any{"operation": "createProject", "body": map[string]any{"slug": "ops", "key": "OPS", "name": "Operations"}}
	refused(newProject)
	ops, opsVersion := callSettings(t, cs, newProject)
	opsPath := map[string]string{"project": ops["id"].(string)}
	refused(map[string]any{"operation": "updateProject", "pathParams": projectPath, "version": projectVersion(cs), "body": map[string]any{"name": "Taken over"}})
	_, opsVersion = callSettings(t, cs, map[string]any{"operation": "updateProject", "pathParams": opsPath, "version": opsVersion, "body": map[string]any{"name": "Ops"}})
	_, opsVersion = callSettings(t, cs, map[string]any{"operation": "archiveProject", "pathParams": opsPath, "version": opsVersion})
	_, opsVersion = callSettings(t, cs, map[string]any{"operation": "restoreProject", "pathParams": opsPath, "version": opsVersion})
	refused(map[string]any{"operation": "archiveProject", "pathParams": projectPath, "version": projectVersion(cs)})
	refused(map[string]any{"operation": "deleteProject", "pathParams": projectPath})
	callSettings(t, cs, map[string]any{"operation": "deleteProject", "pathParams": opsPath})
	if gone, _ := callSettings(t, cs, map[string]any{"operation": "listDeletedProjects"}); len(gone["items"].([]any)) != 1 {
		t.Errorf("deleted projects: %v", gone)
	}

	// Project grants.
	grant := map[string]any{"operation": "createProjectGrant", "pathParams": projectPath, "version": projectVersion(cs), "body": map[string]any{"userId": otherID, "role": "contributor"}}
	refused(grant)
	given, _ := callSettings(t, cs2, grant)
	grantPath := map[string]string{"project": leafID(eng), "grant": given["id"].(string)}
	refused(map[string]any{"operation": "updateProjectGrant", "pathParams": grantPath, "version": projectVersion(cs2), "body": map[string]any{"role": "manager"}})
	callSettings(t, cs2, map[string]any{"operation": "updateProjectGrant", "pathParams": grantPath, "version": projectVersion(cs2), "body": map[string]any{"role": "manager"}})
	refused(map[string]any{"operation": "revokeProjectGrant", "pathParams": grantPath, "version": projectVersion(cs2)})
	callSettings(t, cs2, map[string]any{"operation": "revokeProjectGrant", "pathParams": grantPath, "version": projectVersion(cs2)})

	// Members and their roles.
	workspaceVersion := func() float64 {
		t.Helper()
		_, v := callSettings(t, cs2, map[string]any{"operation": "getWorkspace"})
		return v
	}
	refused(map[string]any{"operation": "updateWorkspaceMember", "pathParams": map[string]string{"user": memberID}, "version": workspaceVersion(), "body": map[string]any{"role": "owner"}})
	refused(map[string]any{"operation": "removeWorkspaceMember", "pathParams": map[string]string{"user": otherID}, "version": workspaceVersion()})
	if promoted, _ := callSettings(t, cs2, map[string]any{"operation": "updateWorkspaceMember", "pathParams": map[string]string{"user": otherID}, "version": workspaceVersion(),
		"body": map[string]any{"role": "admin"}}); promoted["role"] != "admin" {
		t.Errorf("promoted: %v", promoted)
	}
	callSettings(t, cs2, map[string]any{"operation": "removeWorkspaceMember", "pathParams": map[string]string{"user": otherID}, "version": workspaceVersion()})
	refuseSettings(t, cs2, "last_owner", map[string]any{"operation": "updateWorkspaceMember", "pathParams": map[string]string{"user": ownerID}, "version": workspaceVersion(),
		"body": map[string]any{"role": "member"}})

	// Invitations: made and renewed without showing the one-time token, which would let its reader join.
	invite := map[string]any{"operation": "createWorkspaceInvite", "body": map[string]any{"email": "new@example.test", "role": "member"}}
	refused(invite)
	invited, _ := callSettings(t, cs2, invite)
	if _, shown := invited["token"]; shown || invited["invite"].(map[string]any)["email"] != "new@example.test" {
		t.Errorf("invitation: %v", invited)
	}
	invitePath := map[string]string{"invite": invited["invite"].(map[string]any)["id"].(string)}
	refused(map[string]any{"operation": "renewWorkspaceInvite", "pathParams": invitePath})
	again, _ := callSettings(t, cs2, map[string]any{"operation": "renewWorkspaceInvite", "pathParams": invitePath})
	if _, shown := again["token"]; shown {
		t.Error("a renewed invitation shows its token")
	}
	id := again["invite"].(map[string]any)["id"].(string)
	if out := issueBody(t, owner, 201, "POST", workspace+"/invites/"+id+"/renew", nil, "", ""); len(out["token"].(string)) != 43 {
		t.Errorf("a session renews and gets the token: %v", out["invite"])
	} else {
		id = out["invite"].(map[string]any)["id"].(string)
	}
	refused(map[string]any{"operation": "revokeWorkspaceInvite", "pathParams": map[string]string{"invite": id}})
	callSettings(t, cs2, map[string]any{"operation": "revokeWorkspaceInvite", "pathParams": map[string]string{"invite": id}})

	// Budgets.
	budget := map[string]any{"operation": "createBudget", "body": map[string]any{"scope": "workspace", "period": "total", "limitTokens": 1000, "currency": "USD"}}
	refused(budget)
	limit, limitVersion := callSettings(t, cs2, budget)
	budgetPath := map[string]string{"budget": limit["id"].(string)}
	refused(map[string]any{"operation": "updateBudget", "pathParams": budgetPath, "version": limitVersion, "body": map[string]any{"limitTokens": 1, "currency": "USD"}})
	_, limitVersion = callSettings(t, cs2, map[string]any{"operation": "updateBudget", "pathParams": budgetPath, "version": limitVersion, "body": map[string]any{"limitTokens": 2000, "currency": "USD"}})
	refused(map[string]any{"operation": "deleteBudget", "pathParams": budgetPath, "version": limitVersion})
	callSettings(t, cs2, map[string]any{"operation": "deleteBudget", "pathParams": budgetPath, "version": limitVersion})

	// Everything the owner's tokens did is audited as theirs; the member changed nothing.
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE actor_user_id = $1`, memberID); n != eventsBefore {
		t.Errorf("the member's refused calls left %d audit events", n-eventsBefore)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE details->>'tokenId' = $1 AND actor_user_id = $2`, tokenID, ownerID); n < 11 {
		t.Errorf("%d audit events with the first token", n)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'workspace.invite_created' AND details ? 'tokenId'`); n != 2 {
		t.Errorf("%d invitations audited with their token, want 2", n)
	}
}
