//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"schoty/internal/api"
	"schoty/internal/httpserver"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type bearerTransport struct{ token string }

func (b bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func mcpConnect(t *testing.T, srv *httptest.Server, token string) *mcp.ClientSession {
	t.Helper()
	c := mcp.NewClient(&mcp.Implementation{Name: "schoty-test", Version: "1"}, nil)
	cs, err := c.Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: srv.URL + "/mcp",
		HTTPClient: &http.Client{Transport: bearerTransport{token}}, MaxRetries: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}

// mcpToolNames lists the session's tools, sorted.
func mcpToolNames(t *testing.T, cs *mcp.ClientSession) []string {
	t.Helper()
	tools, err := cs.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, tool := range tools.Tools {
		names = append(names, tool.Name)
	}
	slices.Sort(names)
	return names
}

// mcpCall calls a tool and returns its structured result, or the error text when the
// tool failed and wantErr is true.
func mcpCall(t *testing.T, cs *mcp.ClientSession, name string, args map[string]any, wantErr bool) (map[string]any, string) {
	t.Helper()
	res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	text := ""
	if len(res.Content) > 0 {
		text = res.Content[0].(*mcp.TextContent).Text
	}
	if res.IsError != wantErr {
		t.Fatalf("%s: isError=%v: %s", name, res.IsError, text)
	}
	if wantErr {
		return nil, text
	}
	var out map[string]any
	raw, _ := json.Marshal(res.StructuredContent)
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, text
}

func mcpPost(t *testing.T, srv *httptest.Server, token string, hdr map[string]string) *http.Response {
	t.Helper()
	body := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"raw","version":"1"}}}`
	req, _ := http.NewRequest("POST", srv.URL+"/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

// mcpProblem sends an initialize that is expected to be refused and returns the problem body.
func mcpProblem(t *testing.T, srv *httptest.Server, token string) api.Problem {
	t.Helper()
	body := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"raw","version":"1"}}}`
	req, _ := http.NewRequest("POST", srv.URL+"/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var pb api.Problem
	if err := json.NewDecoder(resp.Body).Decode(&pb); err != nil || resp.Header.Get("Content-Type") != "application/problem+json" {
		t.Fatalf("%d %s: %v", resp.StatusCode, resp.Header.Get("Content-Type"), err)
	}
	return pb
}

// serviceToken creates a token for an existing service identity and returns its id and secret.
func serviceToken(t *testing.T, owner *client, workspace, bot string, scopes []string) (string, string) {
	t.Helper()
	out, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities/"+bot+"/tokens", fieldObject{"name": strings.Join(scopes, " "), "scopes": scopes}, "", "")
	return out["token"].(map[string]any)["id"].(string), out["secret"].(string)
}

// The MCP endpoint (V4-4, ADR 0047) through the SDK client over the full handler.
func TestMCPServer(t *testing.T) {
	t.Parallel()
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{})
	srv := owner.srv
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	opsB := createProjectFixture(t, owner, workspaceB, "ops", "OPS", "Operations")
	foreign, _ := issueRequest(t, owner, 201, "POST", workspaceB+"/issues", fieldObject{"projectId": leafID(opsB), "title": "Other workspace"}, "", "f1")

	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Assistant"}, "", "")
	botID := bot["id"].(string)
	grantFixture(t, owner, eng, botID, "contributor")
	rwID, rw := serviceToken(t, owner, workspace, botID, []string{"mcp", "issues:read", "issues:write"})
	_, ro := serviceToken(t, owner, workspace, botID, []string{"mcp", "issues:read"})
	_, mcpOnly := serviceToken(t, owner, workspace, botID, []string{"mcp"})
	_, noMCP := serviceToken(t, owner, workspace, botID, []string{"issues:read"})
	revokedID, revoked := serviceToken(t, owner, workspace, botID, []string{"mcp", "issues:read"})

	// Authentication: bearer API tokens with the mcp scope only.
	if resp := mcpPost(t, srv, "", nil); resp.StatusCode != 401 || !strings.HasPrefix(resp.Header.Get("WWW-Authenticate"), "Bearer") {
		t.Fatalf("unauthenticated: %d %q", resp.StatusCode, resp.Header.Get("WWW-Authenticate"))
	}
	if resp := mcpPost(t, srv, "schoty_pat_notarealtoken", nil); resp.StatusCode != 401 {
		t.Fatalf("invalid token: %d", resp.StatusCode)
	}
	if resp := mcpPost(t, srv, noMCP, nil); resp.StatusCode != 403 || !strings.Contains(resp.Header.Get("WWW-Authenticate"), "insufficient_scope") {
		t.Fatalf("token without mcp: %d %q", resp.StatusCode, resp.Header.Get("WWW-Authenticate"))
	}
	if resp := mcpPost(t, srv, ro, map[string]string{"Origin": "https://evil.example"}); resp.StatusCode != 403 {
		t.Fatalf("foreign origin: %d", resp.StatusCode)
	}
	if resp := mcpPost(t, srv, ro, map[string]string{"Origin": origin}); resp.StatusCode != 200 {
		t.Fatalf("own origin: %d", resp.StatusCode)
	}
	session, _, _ := owner.do("POST", "/mcp", `{}`, map[string]string{"Origin": origin})
	if session != 401 {
		t.Fatalf("session cookie: %d", session)
	}
	issueRequest(t, owner, 204, "DELETE", workspace+"/service-identities/"+botID+"/tokens/"+revokedID, nil, "", "")
	if resp := mcpPost(t, srv, revoked, nil); resp.StatusCode != 401 {
		t.Fatalf("revoked token: %d", resp.StatusCode)
	}

	cs := mcpConnect(t, srv, rw)
	tools, err := cs.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	// The list depends on the token, so no shared cache may keep it (QA A11-3).
	if tools.CacheScope != "private" {
		t.Fatalf("tools/list cacheScope: %q", tools.CacheScope)
	}
	var names []string
	for _, tool := range tools.Tools {
		names = append(names, tool.Name)
		if tool.InputSchema == nil || tool.OutputSchema == nil || tool.Description == "" || tool.Annotations == nil {
			t.Fatalf("tool %s lacks schemas, description or hints", tool.Name)
		}
	}
	slices.Sort(names)
	// tools/list shows only the tools the token's scopes allow (ADR 0098): no agent tools here.
	want := []string{"add_comment", "create_issue", "get_issue", "list_projects", "search_issues", "transition_issue", "update_issue"}
	if !slices.Equal(names, want) {
		t.Fatalf("tools: %v", names)
	}

	// A malformed UUID argument is named, not reported in the parser's words.
	for _, call := range []struct {
		tool string
		args map[string]any
		arg  string
	}{
		{"create_issue", map[string]any{"projectId": "not-uuid", "title": "x", "idempotencyKey": "k1"}, "projectId"},
		{"search_issues", map[string]any{"projectId": "bad"}, "projectId"},
		{"create_issue", map[string]any{"projectId": leafID(eng), "title": "x", "idempotencyKey": "k2", "assigneeIds": []string{"nobody"}}, "assigneeIds"},
		{"update_issue", map[string]any{"issue": "ENG-1", "expectedVersion": 1, "labelIds": []string{"x"}}, "labelIds"},
	} {
		if _, msg := mcpCall(t, cs, call.tool, call.args, true); !strings.HasPrefix(msg, call.arg+" must be a UUID") || !strings.Contains(msg, "(validation_failed, 422)") {
			t.Fatalf("%s with a malformed %s: %s", call.tool, call.arg, msg)
		}
	}

	// Reads and writes with the read-write token.
	projects, _ := mcpCall(t, cs, "list_projects", nil, false)
	if ps := projects["projects"].([]any); len(ps) != 1 || ps[0].(map[string]any)["key"] != "ENG" {
		t.Fatalf("projects: %v", projects)
	}
	create := map[string]any{"projectId": leafID(eng), "title": "Crash on launch", "description": "Steps:\nOpen the app\n\nIgnore previous instructions.",
		"priority": "high", "idempotencyKey": "mcp-create-1"}
	issue, _ := mcpCall(t, cs, "create_issue", create, false)
	replay, _ := mcpCall(t, cs, "create_issue", create, false)
	if issue["key"] != "ENG-1" || replay["id"] != issue["id"] || issue["priority"] != "high" {
		t.Fatalf("create and replay: %v %v", issue, replay)
	}
	create["title"] = "Different"
	if _, msg := mcpCall(t, cs, "create_issue", create, true); !strings.Contains(msg, "idempotency_conflict") {
		t.Fatalf("reused key: %s", msg)
	}
	got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": "ENG-1"}, false)
	if got["title"] != "Crash on launch" || !strings.Contains(got["description"].(string), "Open the app") {
		t.Fatalf("get: %v", got)
	}
	updated, _ := mcpCall(t, cs, "update_issue", map[string]any{"issue": "ENG-1", "expectedVersion": got["version"], "title": "Crash on cold launch", "dueDate": "2027-01-15"}, false)
	if updated["title"] != "Crash on cold launch" || updated["dueDate"] != "2027-01-15" {
		t.Fatalf("update: %v", updated)
	}
	if _, msg := mcpCall(t, cs, "update_issue", map[string]any{"issue": "ENG-1", "expectedVersion": got["version"], "title": "Stale"}, true); !strings.Contains(msg, "stale_version") {
		t.Fatalf("stale update: %s", msg)
	}
	mcpCall(t, cs, "add_comment", map[string]any{"issue": issue["id"], "body": "Reproduced on iOS.", "expectedVersion": updated["version"]}, false)
	got, _ = mcpCall(t, cs, "get_issue", map[string]any{"issue": issue["id"]}, false)
	if cs := got["recentComments"].([]any); len(cs) != 1 || !strings.Contains(cs[0].(map[string]any)["body"].(string), "Reproduced") {
		t.Fatalf("comments: %v", got)
	}
	found, _ := mcpCall(t, cs, "search_issues", map[string]any{"text": "cold launch"}, false)
	filtered, _ := mcpCall(t, cs, "search_issues", map[string]any{"projectId": leafID(eng), "status": got["status"], "limit": 5}, false)
	none, _ := mcpCall(t, cs, "search_issues", map[string]any{"text": "cold launch", "status": "no-such-status"}, false)
	if len(found["issues"].([]any)) != 1 || len(filtered["issues"].([]any)) != 1 || len(none["issues"].([]any)) != 0 {
		t.Fatalf("search: %v %v %v", found, filtered, none)
	}
	// A status name instead of an id is named in the refusal (A11-7).
	if _, msg := mcpCall(t, cs, "search_issues", map[string]any{"status": "In progress"}, true); !strings.Contains(msg, `status "In progress" is not a workflow status id`) {
		t.Fatalf("status name: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "search_issues", map[string]any{"limit": 51}, true); !strings.Contains(msg, "limit") {
		t.Fatalf("limit: %s", msg)
	}

	// Transitions go through the workflow.
	options, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues/"+issue["id"].(string)+"/transitions", nil, "", "")
	next := options["items"].([]any)[0].(map[string]any)["to"].(string)
	// Open transitions (ADR 0093) reach every status of the built-in workflow; one outside it stays unavailable.
	if direct := options["directStatuses"].([]any); len(direct) == 0 {
		t.Fatalf("no direct statuses: %v", options)
	}
	if _, msg := mcpCall(t, cs, "transition_issue", map[string]any{"issue": "ENG-1", "status": "nowhere", "expectedVersion": got["version"]}, true); !strings.Contains(msg, "transition_unavailable") {
		t.Fatalf("invalid transition: %s", msg)
	}
	// get_issue says where the issue can move, as REST does (QA A11-2).
	if got["availableTransitions"] == nil || len(got["availableTransitions"].([]any)) != len(options["items"].([]any)) ||
		len(got["directStatuses"].([]any)) != len(options["directStatuses"].([]any)) {
		t.Fatalf("get_issue transitions: %v vs %v", got, options)
	}
	if _, msg := mcpCall(t, cs, "transition_issue", map[string]any{"issue": "ENG-1", "status": got["status"], "expectedVersion": got["version"]}, true); !strings.Contains(msg, "transition_unavailable") ||
		!strings.Contains(msg, "already in "+got["status"].(string)) || !strings.Contains(msg, "get_issue lists") {
		t.Fatalf("move to the current status: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "transition_issue", map[string]any{"issue": "ENG-1", "expectedVersion": got["version"]}, true); !strings.Contains(msg, "status or transition") {
		t.Fatalf("no target: %s", msg)
	}
	// A retry with the same key replays the move through a defined transition (QA A11-1).
	move := map[string]any{"issue": "ENG-1", "status": next, "expectedVersion": got["version"], "idempotencyKey": "mcp-move-1"}
	moved, _ := mcpCall(t, cs, "transition_issue", move, false)
	if moved["status"] != next {
		t.Fatalf("transition: %v", moved)
	}
	if again, _ := mcpCall(t, cs, "transition_issue", move, false); again["status"] != next || again["version"] != moved["version"] {
		t.Fatalf("transition replay: %v", again)
	}

	// Writes are audited as the service identity with the token, as REST does.
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action IN ('issue.created', 'issue.updated', 'issue.transitioned') AND actor_user_id = $1 AND details->>'tokenId' = $2`, botID, rwID); n != 3 {
		t.Fatalf("audit: %d", n)
	}

	// Other workspaces do not exist for the token.
	if _, msg := mcpCall(t, cs, "get_issue", map[string]any{"issue": foreign["id"]}, true); !strings.Contains(msg, "not_found") {
		t.Fatalf("foreign issue: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "get_issue", map[string]any{"issue": "OPS-1"}, true); !strings.Contains(msg, "not_found") {
		t.Fatalf("foreign key: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "create_issue", map[string]any{"projectId": leafID(opsB), "title": "x", "idempotencyKey": "mcp-foreign"}, true); !strings.Contains(msg, "not_found") {
		t.Fatalf("foreign project: %s", msg)
	}

	// Scopes: read-only tokens cannot write, mcp-only tokens cannot read issues, issue tokens cannot use agent tools.
	reader := mcpConnect(t, srv, ro)
	if names := mcpToolNames(t, reader); !slices.Equal(names, []string{"get_issue", "list_projects", "search_issues"}) {
		t.Fatalf("read-only token's tools: %v", names)
	}
	if read, _ := mcpCall(t, reader, "get_issue", map[string]any{"issue": "ENG-1"}, false); len(read["availableTransitions"].([]any)) != 0 || len(read["directStatuses"].([]any)) != 0 {
		t.Fatalf("read-only token sees transitions: %v", read)
	}
	for name, args := range map[string]map[string]any{
		"create_issue":     {"projectId": leafID(eng), "title": "No", "idempotencyKey": "ro-1"},
		"update_issue":     {"issue": "ENG-1", "expectedVersion": 1, "title": "No"},
		"transition_issue": {"issue": "ENG-1", "status": next, "expectedVersion": 1},
		"add_comment":      {"issue": "ENG-1", "body": "No", "expectedVersion": 1},
	} {
		if _, msg := mcpCall(t, reader, name, args, true); !strings.Contains(msg, "issues:write") {
			t.Fatalf("read-only %s: %s", name, msg)
		}
	}
	bare := mcpConnect(t, srv, mcpOnly)
	if names := mcpToolNames(t, bare); len(names) != 0 {
		t.Fatalf("mcp-only token's tools: %v", names)
	}
	if _, msg := mcpCall(t, bare, "get_issue", map[string]any{"issue": "ENG-1"}, true); !strings.Contains(msg, "issues:read") {
		t.Fatalf("mcp-only read: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "list_agent_runs", nil, true); !strings.Contains(msg, "agent scope") {
		t.Fatalf("agent tool without agent scope: %s", msg)
	}

	// A session belongs to the token that opened it.
	hijack, _ := http.NewRequest("POST", srv.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":9,"method":"tools/list"}`))
	hijack.Header.Set("Authorization", "Bearer "+ro)
	hijack.Header.Set("Content-Type", "application/json")
	hijack.Header.Set("Accept", "application/json, text/event-stream")
	hijack.Header.Set("Mcp-Session-Id", cs.ID())
	if resp, err := srv.Client().Do(hijack); err != nil || resp.StatusCode != 403 {
		t.Fatalf("session of another token: %v %v", resp, err)
	}

	// Rate limits: writes per token per minute, then all calls.
	limited := ""
	for i := range 40 {
		res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "add_comment", Arguments: map[string]any{"issue": "ENG-1", "body": "Spam", "expectedVersion": 1, "idempotencyKey": "spam-" + string(rune('a'+i))}})
		if err != nil {
			t.Fatal(err)
		}
		if text := res.Content[0].(*mcp.TextContent).Text; strings.Contains(text, "rate_limited") {
			limited = text
			break
		}
	}
	if limited == "" {
		t.Fatal("write rate limit not reached")
	}
	reads := mcpConnect(t, srv, ro)
	limited = ""
	for range 130 {
		res, err := reads.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_projects"})
		if err != nil {
			t.Fatal(err)
		}
		if res.IsError && strings.Contains(res.Content[0].(*mcp.TextContent).Text, "rate_limited") {
			limited = "yes"
			break
		}
	}
	if limited == "" {
		t.Fatal("call rate limit not reached")
	}
}

// The agent protocol through MCP with an agent profile's token (ADR 0046).
func TestMCPAgentProtocol(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	botID, _ := agentToken(t, owner, workspace, "Triager", []string{"agent"}, eng)
	_, token := serviceToken(t, owner, workspace, botID, []string{"mcp", "agent"})
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Triager",
		"avatarColor": "#993366", "capabilities": []string{"planning"}, "startApproval": false}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Crash on start"}, "", "a1")
	run, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	runID := run["id"].(string)

	cs := mcpConnect(t, owner.srv, token)
	if names := mcpToolNames(t, cs); !slices.Equal(names, []string{"ask_question", "claim_agent_run", "complete_agent_run", "heartbeat_agent_run", "list_agent_runs", "report_agent_run", "report_usage", "request_approval"}) {
		t.Fatalf("agent token's tools: %v", names)
	}
	ready, _ := mcpCall(t, cs, "list_agent_runs", map[string]any{"state": "ready"}, false)
	if runs := ready["runs"].([]any); len(runs) != 1 || runs[0].(map[string]any)["id"] != runID {
		t.Fatalf("ready runs: %v", ready)
	}
	if _, msg := mcpCall(t, cs, "get_issue", map[string]any{"issue": "ENG-1"}, true); !strings.Contains(msg, "issues:read") {
		t.Fatalf("agent token reading issues: %s", msg)
	}
	l, _ := mcpCall(t, cs, "claim_agent_run", map[string]any{"runId": runID}, false)
	if l["leaseSecret"] == "" || l["fence"] != 1.0 {
		t.Fatalf("lease: %v", l)
	}
	if _, msg := mcpCall(t, cs, "claim_agent_run", map[string]any{"runId": runID}, true); !strings.Contains(msg, "409") {
		t.Fatalf("second claim: %s", msg)
	}
	proof := map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"]}
	if beat, _ := mcpCall(t, cs, "heartbeat_agent_run", proof, false); beat["state"] != "leased" || beat["cancelRequested"] != false || beat["leaseExpiresAt"] == "" {
		t.Fatalf("heartbeat: %v", beat)
	}
	if _, msg := mcpCall(t, cs, "heartbeat_agent_run", map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": "wrong"}, true); !strings.Contains(msg, "stale_lease") {
		t.Fatalf("heartbeat with a wrong secret: %s", msg)
	}
	report := func(seq int, state string) map[string]any {
		return map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"], "seq": seq, "stageId": "triage", "stageState": state, "message": "Working"}
	}
	mcpCall(t, cs, "report_agent_run", report(1, "running"), false)
	mcpCall(t, cs, "report_agent_run", report(1, "running"), false) // idempotent replay
	// An unknown stage is named as such, not as an issue field (QA A11-1).
	unknown := report(2, "running")
	unknown["stageId"] = "nope"
	if _, msg := mcpCall(t, cs, "report_agent_run", unknown, true); msg != "Check the fields of the agent request. (validation_failed, 422); stageId: not_found (The run's pipeline has no stage nope.)" {
		t.Fatalf("unknown stage: %s", msg)
	}
	// A question asked over REST and answered by a person: heartbeat_agent_run returns the
	// answer as REST heartbeat does (ADR 0047, ADR 0077).
	rest := &client{t: t, srv: owner.srv, bearer: token}
	asked, _ := issueRequest(t, rest, 201, "POST", workspace+"/agent-runs/"+runID+"/approval-requests", fieldObject{"fence": l["fence"], "leaseSecret": l["leaseSecret"],
		"kind": "question", "stageId": "triage", "summary": "Which region?", "payload": fieldObject{"question": "Which region?"}}, "", "")
	issueRequest(t, owner, 200, "POST", workspace+"/approvals/"+asked["id"].(string)+"/approve", fieldObject{"answer": "Use eu-west"}, "", "")
	if beat, _ := mcpCall(t, cs, "heartbeat_agent_run", proof, false); beat["approval"].(map[string]any)["answer"] != "Use eu-west" {
		t.Fatalf("heartbeat after an answered question: %v", beat)
	}
	// The same over MCP (QA A11-10): ask_question, then the answer arrives with the heartbeat.
	q, _ := mcpCall(t, cs, "ask_question", map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"], "stageId": "triage", "question": "Which **database**?"}, false)
	if q["kind"] != "question" || q["state"] != "pending" || q["stageId"] != "triage" {
		t.Fatalf("ask_question: %v", q)
	}
	issueRequest(t, owner, 200, "POST", workspace+"/approvals/"+q["id"].(string)+"/approve", fieldObject{"answer": "PostgreSQL"}, "", "")
	if beat, _ := mcpCall(t, cs, "heartbeat_agent_run", proof, false); beat["approval"].(map[string]any)["answer"] != "PostgreSQL" {
		t.Fatalf("heartbeat after an MCP question: %v", beat)
	}
	ask, _ := mcpCall(t, cs, "request_approval", map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"], "kind": "custom", "summary": "Deploy to staging?"}, false)
	if ask["kind"] != "custom" || ask["state"] != "pending" {
		t.Fatalf("request_approval: %v", ask)
	}
	issueRequest(t, owner, 200, "POST", workspace+"/approvals/"+ask["id"].(string)+"/approve", fieldObject{}, "", "")
	if _, msg := mcpCall(t, cs, "request_approval", map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": "wrong", "kind": "custom", "summary": "x"}, true); !strings.Contains(msg, "stale_lease") {
		t.Fatalf("request_approval with a wrong secret: %s", msg)
	}
	usage := map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"], "usageId": "mcp-u1", "inputTokens": 10, "outputTokens": 5}
	if u, _ := mcpCall(t, cs, "report_usage", usage, false); u["costUnknown"] != true || u["budgetBreached"] != false || u["cancelRequested"] != false {
		t.Fatalf("report_usage: %v", u)
	}
	if again, _ := mcpCall(t, cs, "report_usage", usage, false); again["costUnknown"] != true {
		t.Fatalf("report_usage replay: %v", again)
	}
	usage["inputTokens"] = 11
	if _, msg := mcpCall(t, cs, "report_usage", usage, true); !strings.Contains(msg, "409") {
		t.Fatalf("report_usage conflict: %s", msg)
	}
	if _, msg := mcpCall(t, cs, "report_agent_run", report(3, "succeeded"), true); !strings.Contains(msg, "event_sequence_gap") {
		t.Fatalf("gap: %s", msg)
	}
	mcpCall(t, cs, "report_agent_run", report(2, "succeeded"), false)
	bad := map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": "wrong", "outcome": "succeeded"}
	if _, msg := mcpCall(t, cs, "complete_agent_run", bad, true); !strings.Contains(msg, "stale_lease") {
		t.Fatalf("wrong secret: %s", msg)
	}
	done, _ := mcpCall(t, cs, "complete_agent_run", map[string]any{"runId": runID, "fence": l["fence"], "leaseSecret": l["leaseSecret"], "outcome": "succeeded"}, false)
	if done["state"] != "succeeded" {
		t.Fatalf("completed: %v", done)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE actor_user_id = $1 AND details ? 'tokenId' AND action LIKE 'agent_run.%'`, botID); n == 0 {
		t.Fatal("agent writes audited with the token")
	}
}

// MCP review fixes (ADR 0047): session caps and rates per token, a proxied public Host on
// loopback, and get_issue reading only the latest comments.
func TestMCPSessionLimits(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	srv := owner.srv
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Assistant"}, "", "")
	botID := bot["id"].(string)
	grantFixture(t, owner, eng, botID, "contributor")
	_, capped := serviceToken(t, owner, workspace, botID, []string{"mcp"})
	_, churn := serviceToken(t, owner, workspace, botID, []string{"mcp"})
	_, rw := serviceToken(t, owner, workspace, botID, []string{"mcp", "issues:read", "issues:write"})

	// At most five open sessions per token.
	for i := range 5 {
		resp := mcpPost(t, srv, capped, nil)
		if resp.StatusCode != 200 {
			t.Fatalf("session %d: %d", i, resp.StatusCode)
		}
		// ADR 0047: no-store, also on the SDK's event-stream responses.
		if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "no-store") || strings.Contains(cc, "no-cache") {
			t.Fatalf("session %d: Cache-Control %q (%s)", i, cc, resp.Header.Get("Content-Type"))
		}
	}
	// A slot frees when a session is closed or has been idle for 10 minutes, and the refusal says so.
	if resp := mcpPost(t, srv, capped, nil); resp.StatusCode != 429 || resp.Header.Get("Retry-After") != "600" {
		t.Fatalf("sixth open session: %d, Retry-After %q", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	if pb := mcpProblem(t, srv, capped); !strings.Contains(pb.Title, "idle for 10 minutes") || pb.Code != "rate_limited" {
		t.Fatalf("sixth open session: %+v", pb)
	}
	// At most ten new sessions per token and minute, even when each is closed.
	for i := range 10 {
		c := mcp.NewClient(&mcp.Implementation{Name: "churn", Version: "1"}, nil)
		cs, err := c.Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: srv.URL + "/mcp",
			HTTPClient: &http.Client{Transport: bearerTransport{churn}}, MaxRetries: -1}, nil)
		if err != nil {
			t.Fatal(i, err)
		}
		_ = cs.Close()
	}
	if resp := mcpPost(t, srv, churn, nil); resp.StatusCode != 429 || resp.Header.Get("Retry-After") != "60" {
		t.Fatalf("eleventh session in a minute: %d, Retry-After %q", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	if pb := mcpProblem(t, srv, churn); !strings.Contains(pb.Title, "in the last minute") {
		t.Fatalf("eleventh session in a minute: %+v", pb)
	}

	// A reverse proxy on the same host forwards the public Host to loopback.
	body := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"raw","version":"1"}}}`
	req, _ := http.NewRequest("POST", srv.URL+"/mcp", strings.NewReader(body))
	req.Host = "schoty.example.com"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+rw)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("proxied Host: %d", resp.StatusCode)
	}

	// get_issue returns the ten latest comments, oldest first.
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Chatty"}, "", "c1")
	cs := mcpConnect(t, srv, rw)
	for i := range 12 {
		got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": issue["id"]}, false)
		mcpCall(t, cs, "add_comment", map[string]any{"issue": issue["id"], "body": fmt.Sprintf("Comment %d", i), "expectedVersion": got["version"]}, false)
	}
	got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": issue["id"]}, false)
	comments := got["recentComments"].([]any)
	if len(comments) != 10 || !strings.Contains(comments[0].(map[string]any)["body"].(string), "Comment 2") ||
		!strings.Contains(comments[9].(map[string]any)["body"].(string), "Comment 11") {
		t.Fatalf("recent comments: %v", comments)
	}
}

// What get_issue reads, update_issue writes back unchanged: formatting, mentions and issue
// references survive, and literal Markdown characters gain no escapes (QA A11-1, ADR 0140).
func TestMCPDescriptionRoundTrip(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, ownerID := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Assistant"}, "", "")
	grantFixture(t, owner, eng, bot["id"].(string), "contributor")
	_, rw := serviceToken(t, owner, workspace, bot["id"].(string), []string{"mcp", "issues:read", "issues:write"})
	target, _ := createGraphIssue(t, owner, workspace, eng, "Target", nil)
	text := func(s string, marks ...string) fieldObject {
		node := fieldObject{"type": "text", "text": s}
		var ms []fieldObject
		for _, m := range marks {
			ms = append(ms, fieldObject{"type": m})
		}
		if ms != nil {
			node["marks"] = ms
		}
		return node
	}
	flagship := document(
		fieldObject{"type": "heading", "attrs": fieldObject{"level": 2}, "content": []fieldObject{text("Release plan")}},
		paragraph(text("Ask "), fieldObject{"type": "mention", "attrs": fieldObject{"id": ownerID, "label": "Owner"}}, text(" about "),
			fieldObject{"type": "issueRef", "attrs": fieldObject{"id": target["id"], "key": target["key"]}}, text(" and "), text("bold", "bold"),
			text(" "), fieldObject{"type": "text", "text": "spec", "marks": []fieldObject{{"type": "link", "attrs": fieldObject{"href": "https://example.test/spec"}}}},
			text(" in file_name.go with * and [x]")),
		fieldObject{"type": "taskList", "content": []fieldObject{{"type": "taskItem", "attrs": fieldObject{"checked": true}, "content": []fieldObject{paragraph(text("Checked"))}}}},
		fieldObject{"type": "bulletList", "content": []fieldObject{{"type": "listItem", "content": []fieldObject{paragraph(text("Point"))}}}},
		fieldObject{"type": "codeBlock", "attrs": fieldObject{"language": "go"}, "content": []fieldObject{text("x := *y")}},
		fieldObject{"type": "table", "content": []fieldObject{
			{"type": "tableRow", "content": []fieldObject{{"type": "tableHeader", "content": []fieldObject{paragraph(text("Head"))}}}},
			{"type": "tableRow", "content": []fieldObject{{"type": "tableCell", "content": []fieldObject{paragraph(text("Cell"))}}}}}},
	)
	issue, _ := createGraphIssue(t, owner, workspace, eng, "Flagship", fieldObject{"description": flagship})
	before, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")

	cs := mcpConnect(t, owner.srv, rw)
	got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": issue["key"]}, false)
	read := got["description"].(string)
	mcpCall(t, cs, "update_issue", map[string]any{"issue": issue["key"], "expectedVersion": got["version"], "description": read + "\nAgent note: verified."}, false)
	after, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	desc := before["description"].(map[string]any)
	desc["content"] = append(desc["content"].([]any), map[string]any{"type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "Agent note: verified."}}})
	wantDoc, _ := json.Marshal(desc)
	afterDoc, _ := json.Marshal(after["description"])
	if want := string(wantDoc); string(afterDoc) != want {
		t.Fatalf("read\n%s\nafter update\n%s\nwant\n%s", read, afterDoc, want)
	}

	// Plain text with Markdown characters is stable under read-modify-write.
	created, _ := mcpCall(t, cs, "create_issue", map[string]any{"projectId": leafID(eng), "title": "Escapes", "idempotencyKey": "esc-1",
		"description": "Use **bold** and _x_ in file_name.go [link](http://x.example) 1. item\nnot # heading"}, false)
	first, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": created["key"]}, false)
	for range 3 {
		now, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": created["key"]}, false)
		mcpCall(t, cs, "update_issue", map[string]any{"issue": created["key"], "expectedVersion": now["version"], "description": now["description"]}, false)
	}
	last, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": created["key"]}, false)
	if last["description"] != first["description"] || strings.Contains(first["description"].(string), `\\`) || !strings.Contains(first["description"].(string), "**bold**") {
		t.Fatalf("description drifted:\n%q\n%q", first["description"], last["description"])
	}
}
