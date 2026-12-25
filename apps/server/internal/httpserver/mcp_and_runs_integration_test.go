//go:build integration

package httpserver_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// ADR 0174 §10 (P26-002 to P26-006, P26-009): search pages, checks its filters alike with and without
// text, and refusals name the argument.
func TestMCPSearchPagesAndErrors(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, ownerID := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	hidden := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	for i := range 7 {
		body := fieldObject{"projectId": leafID(eng), "title": fmt.Sprintf("Coupon %d", i)}
		if i%2 == 0 {
			body["assigneeIds"] = []string{ownerID}
		}
		issueBody(t, owner, 201, "POST", workspace+"/issues", body, "", fmt.Sprint("i", i))
	}
	token := issueBody(t, member, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "mcp", "scopes": []string{"mcp", "issues:read", "issues:write", "agent"}}, "", "")
	secret := token["secret"].(string)
	cs := mcpConnect(t, owner.srv, secret)
	search := func(args map[string]any) []string {
		t.Helper()
		var keys []string
		for range 10 {
			out, _ := mcpCall(t, cs, "search_issues", args, false)
			for _, i := range out["issues"].([]any) {
				keys = append(keys, i.(map[string]any)["key"].(string))
			}
			next, ok := out["nextCursor"].(string)
			if !ok {
				return keys
			}
			args["cursor"] = next
		}
		t.Fatal("paging did not end")
		return nil
	}
	for name, args := range map[string]map[string]any{
		"filters": {"projectId": leafID(eng), "limit": 2}, "text": {"text": "coupon", "limit": 2},
		"text and filter": {"text": "coupon", "assignee": ownerID, "limit": 1, "projectId": leafID(eng)},
	} {
		want := 7
		if name == "text and filter" {
			want = 4
		}
		keys := search(args)
		if unique := slices.Compact(slices.Sorted(slices.Values(keys))); len(keys) != want || len(unique) != want {
			t.Errorf("%s: %v", name, keys)
		}
	}
	for _, text := range []string{"", "coupon"} {
		for arg, c := range map[string]struct {
			value any
			want  string
		}{
			"status":    {"In review", `status "In review" is not a workflow status id.`},
			"projectId": {leafID(hidden), "projectId is not a project the token's user can read."},
			"cursor":    {"nope", "cursor is not a nextCursor of this search."},
		} {
			args := map[string]any{arg: c.value}
			if text != "" {
				args["text"] = text
			}
			if _, msg := mcpCall(t, cs, "search_issues", args, true); !strings.HasPrefix(msg, c.want) {
				t.Errorf("text %q, bad %s: %s", text, arg, msg)
			}
		}
	}

	made, _ := mcpCall(t, cs, "create_issue", map[string]any{"projectId": leafID(eng), "title": "Assigned twice", "assigneeIds": []string{memberID, memberID}, "idempotencyKey": "twice"}, false)
	if got := made["assigneeIds"].([]any); len(got) != 1 {
		t.Errorf("the same person twice: %v", got)
	}
	issue := made["id"]
	for want, call := range map[string]struct {
		tool string
		args map[string]any
	}{
		"Give issue. (validation_failed, 422)":                                                          {"get_issue", map[string]any{}},
		"priority must be one of none, low, medium, high, urgent. (validation_failed, 422)":             {"update_issue", map[string]any{"issue": issue, "expectedVersion": 1, "priority": "asap"}},
		"title must be at most 500 characters. (validation_failed, 422)":                                {"update_issue", map[string]any{"issue": issue, "expectedVersion": 1, "title": strings.Repeat("x", 501)}},
		"limit must be at most 50. (validation_failed, 422)":                                            {"search_issues", map[string]any{"limit": 51}},
		"its statuses are backlog (Backlog), todo (To do), active (In progress), done (Done), canceled": {"transition_issue", map[string]any{"issue": issue, "expectedVersion": 1, "status": "Nope"}},
	} {
		if _, msg := mcpCall(t, cs, call.tool, call.args, true); !strings.Contains(msg, want) || strings.Contains(msg, "validating") {
			t.Errorf("%s: got %s, want %s", call.tool, msg, want)
		}
	}
	// Null leaves an optional argument out, as the schema says; the same text again changes nothing.
	if out, _ := mcpCall(t, cs, "update_issue", map[string]any{"issue": issue, "expectedVersion": 1, "priority": nil, "title": "Assigned twice"}, false); out["version"] != 1.0 {
		t.Errorf("unchanged update: %v", out)
	}
	if out, _ := mcpCall(t, cs, "transition_issue", map[string]any{"issue": issue, "expectedVersion": 1, "status": "TODO"}, false); out["status"] != "todo" {
		t.Errorf("status id in capitals: %v", out)
	}
	tools, err := cs.ListTools(t.Context(), &mcp.ListToolsParams{})
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools.Tools {
		raw, _ := json.Marshal(tool.OutputSchema)
		if strings.Contains(string(raw), `["null","array"]`) {
			t.Errorf("%s: a list that is never null is declared nullable: %s", tool.Name, raw)
		}
		if tool.Name == "list_agent_runs" || tool.Name == "claim_agent_run" { // P26-008
			t.Errorf("%s offered to a token without an agent profile", tool.Name)
		}
	}
	if _, msg := mcpCall(t, cs, "list_agent_runs", map[string]any{}, true); !strings.HasSuffix(msg, "(agent_profile_required, 403)") {
		t.Errorf("agent tool without a profile: %s", msg)
	}

	// Errors of the HTTP layer are problems too, and keep what the protocol needs.
	send := func(token, session, body string) (*http.Response, map[string]any) {
		req, _ := http.NewRequest("POST", owner.srv.URL+"/mcp", bytes.NewReader([]byte(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if token != "" {
			req.Header.Set("Authorization", "bearer "+token)
		}
		if session != "" {
			req.Header.Set("Mcp-Session-Id", session)
		}
		res, err := owner.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res, out
	}
	for name, c := range map[string]struct {
		token, session, body string
		status               int
		code                 string
	}{
		"no token":        {"", "", "{}", 401, "unauthenticated"},
		"not a message":   {secret, "", "{", 400, "bad_request"},
		"unknown session": {secret, "nope", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, 404, "mcp_session_not_found"},
		"too large":       {secret, "", `{"x":"` + strings.Repeat("x", 2<<20) + `"}`, 413, "body_too_large"},
	} {
		res, out := send(c.token, c.session, c.body)
		if res.StatusCode != c.status || out["code"] != c.code || res.Header.Get("Content-Type") != "application/problem+json" || out["requestId"] == "" {
			t.Errorf("%s: %d %s %v", name, res.StatusCode, res.Header.Get("Content-Type"), out)
		}
		if c.status == 401 && res.Header.Get("WWW-Authenticate") == "" {
			t.Errorf("%s: no WWW-Authenticate", name)
		}
	}
}

// P23-001: what needs attention is complete, counted and listed on its own, however many runs finished since.
// P23-024: an event may name a stage without moving it.
func TestAgentRunGroups(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	sec := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	grantFixture(t, owner, eng, memberID, "viewer")
	profile, agent, _ := agentProfileFixture(t, owner, workspace, "Bot", []string{"planning"}, false, eng, sec)
	run := func(project, pipeline, title string) string {
		issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": title}, "", title)
		return issueBody(t, owner, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")["id"].(string)
	}
	plan := publishedPipeline(t, owner, eng, "Plan", pipelineDef(stage("work", "planning", nil, false, nil, nil)))
	secPlan := publishedPipeline(t, owner, sec, "Plan", pipelineDef(stage("work", "planning", nil, false, nil, nil)))
	failed, stale, active, breached := run(eng, plan, "failed"), run(eng, plan, "stale"), run(eng, plan, "active"), run(eng, plan, "breached")
	secret := run(sec, secPlan, "secret")
	set := func(query string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	set(`UPDATE agent_runs SET state = 'failed' WHERE id = ANY($1)`, []string{failed, secret})
	set(`UPDATE agent_runs SET state = 'succeeded', budget_breached = true WHERE id = $1`, breached)
	claim(t, agent, workspace, stale)
	set(`UPDATE agent_runs SET claimed_at = now() - interval '1 day', heartbeat_at = now() - interval '1 day' WHERE id = $1`, stale)
	var done []string
	for i := range 3 {
		done = append(done, run(eng, plan, fmt.Sprint("done", i)))
	}
	set(`UPDATE agent_runs SET state = 'canceled' WHERE id = ANY($1)`, done)

	runs := workspace + "/agent-runs"
	list := func(c *client, query string) ([]string, map[string]any) {
		t.Helper()
		page := issueBody(t, c, 200, "GET", runs+query, nil, "", "")
		return itemIDs(page), page["groupCounts"].(map[string]any)
	}
	sorted := func(ids ...string) []string { slices.Sort(ids); return ids }
	for group, want := range map[string][]string{"attention": sorted(failed, stale, breached), "active": {active}, "finished": sorted(done...)} {
		got, counts := list(member, "?group="+group+"&limit=50")
		if !slices.Equal(sorted(got...), want) || counts["attention"] != 3.0 || counts["active"] != 1.0 || counts["finished"] != 3.0 {
			t.Errorf("%s: %v, counts %v", group, got, counts)
		}
	}
	// A queued run waits for a person's start approval, so it needs attention too (P23-008).
	set(`UPDATE agent_runs SET state = 'queued' WHERE id = $1`, active)
	if got, counts := list(member, "?group=attention&limit=50"); !slices.Contains(got, active) || counts["attention"] != 4.0 || counts["active"] != 0.0 {
		t.Errorf("queued: %v, counts %v", got, counts)
	}
	set(`UPDATE agent_runs SET state = 'ready' WHERE id = $1`, active)
	// The counts do not follow the page, and nobody hears of a project they cannot read.
	if got, counts := list(member, "?limit=1"); len(got) != 1 || counts["attention"] != 3.0 {
		t.Errorf("first page: %v %v", got, counts)
	}
	if _, counts := list(owner, "?limit=1"); counts["attention"] != 4.0 {
		t.Errorf("owner: %v", counts)
	}
	if _, counts := list(owner, "?projectId="+leafID(sec)); counts["attention"] != 1.0 || counts["finished"] != 0.0 {
		t.Errorf("one project: %v", counts)
	}
	if code, out, _ := owner.do("GET", runs+"?group=bogus", "", nil); code != 422 {
		t.Errorf("unknown group: %d %v", code, out)
	}

	set(`UPDATE agent_runs SET state = 'canceled' WHERE id = $1`, stale) // the agent takes one run at a time
	l := claim(t, agent, workspace, active)
	events := runs + "/" + active + "/events"
	issueBody(t, agent, 200, "POST", events, l.with(fieldObject{"seq": 1, "stageId": "work", "stageState": "running"}), "", "")
	if out := issueBody(t, agent, 200, "POST", events, l.with(fieldObject{"seq": 2, "stageId": "work", "message": "Halfway"}), "", ""); out["stageId"] != "work" || out["stageState"] != nil {
		t.Errorf("message about a stage: %v", out)
	}
	if out := issueBody(t, agent, 422, "POST", events, l.with(fieldObject{"seq": 3, "stageId": "nope", "message": "x"}), "", ""); fieldCode(out) != "stageId:not_found" {
		t.Errorf("unknown stage: %v", out)
	}
	if out := issueBody(t, agent, 422, "POST", events, l.with(fieldObject{"seq": 3, "stageState": "failed"}), "", ""); fieldCode(out) != "stageId:required" {
		t.Errorf("state without a stage: %v", out)
	}
}

// ADR 0173: an archive made before it still imports, without the earlier comment text it carries.
func TestImportIgnoresCommentRevisions(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, ownerID := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	issue := issueBody(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Talk"}, "", "i")
	comment := issueBody(t, owner, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/comments", fieldObject{"body": document(paragraph(richText("Said")))}, `"1"`, "c")
	code, export := rawRequest(t, owner, "GET", workspace+"/export", "", nil)
	if code != 200 {
		t.Fatalf("export: %d", code)
	}
	row, _ := json.Marshal(fieldObject{"kind": "row", "table": "comment_revisions", "row": fieldObject{"workspace_id": leafID(workspace), "issue_id": issue["id"], "comment_id": comment["id"],
		"version": 1, "body": document(paragraph(richText("Unsaid"))), "edited_by": ownerID, "recorded_at": "2026-12-01T00:00:00Z"}})
	lines := bytes.Split(bytes.TrimSpace(export), []byte("\n"))
	var footer struct {
		Kind string         `json:"kind"`
		Rows map[string]int `json:"rows"`
	}
	mustDecode(t, lines[len(lines)-1], &footer)
	footer.Rows["comment_revisions"] = 1
	end, _ := json.Marshal(footer)
	archive := zipOf(t, append(append(slices.Clone(lines[:len(lines)-1]), row), end))
	code, raw := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=older&name=Older", "application/zip", archive)
	if code != 201 {
		t.Fatalf("import: %d %s", code, raw)
	}
	if n := countRows(t, d, `SELECT count(*) FROM comment_revisions`); n != 0 {
		t.Errorf("%d revisions imported", n)
	}
	if n := countRows(t, d, `SELECT count(*) FROM issue_comments WHERE body::text LIKE '%Said%'`); n != 2 {
		t.Errorf("comments: %d", n)
	}
}

// zipOf is an archive whose only entry is export.ndjson with these lines.
func zipOf(t *testing.T, lines [][]byte) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	w, err := z.Create("export.ndjson")
	if err == nil {
		_, err = w.Write(append(bytes.Join(lines, []byte("\n")), '\n'))
	}
	if err != nil || z.Close() != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
