//go:build integration

package httpserver_test

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/git"
	"schoty/internal/httpserver"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// roundTripFunc is an http.RoundTripper made of a function.
type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// orEmpty is the string p points to, or "".
func orEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// drain executes queued and running runs (and due delays) the way the River worker does.
func drain(t *testing.T, d *dbtest.DB, svc *tenancy.Service) {
	t.Helper()
	for range 40 {
		rows, err := d.Owner.Query(t.Context(), `SELECT DISTINCT r.workspace_id, r.id FROM automation_runs r
			LEFT JOIN automation_steps s ON (s.workspace_id, s.run_id) = (r.workspace_id, r.id) AND s.status = 'waiting'
			WHERE r.status IN ('queued', 'running') OR (r.status = 'waiting' AND s.scheduled_at <= now())`)
		if err != nil {
			t.Fatal(err)
		}
		var runs [][2]uuid.UUID
		for rows.Next() {
			var workspace, id uuid.UUID
			if err := rows.Scan(&workspace, &id); err != nil {
				t.Fatal(err)
			}
			runs = append(runs, [2]uuid.UUID{workspace, id})
		}
		rows.Close()
		if len(runs) == 0 {
			return
		}
		for _, r := range runs {
			if err := svc.ExecuteAutomationRun(t.Context(), r[0], r[1], false); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Fatal("runs did not settle")
}

func count(t *testing.T, d *dbtest.DB, query string, args ...any) int {
	t.Helper()
	var n int
	if err := d.Owner.QueryRow(t.Context(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func rule(t *testing.T, c *client, path, name string, def map[string]any) map[string]any {
	t.Helper()
	r, _ := issueRequest(t, c, 201, "POST", path, fieldObject{"name": name, "draft": def}, "", "")
	return r
}

func publish(t *testing.T, c *client, path string, version any) map[string]any {
	t.Helper()
	r, _ := issueRequest(t, c, 200, "POST", path+"/publish", nil, fmt.Sprintf(`"%v"`, version), "")
	r, _ = issueRequest(t, c, 200, "POST", path+"/state", fieldObject{"enabled": true}, fmt.Sprintf(`"%v"`, r["version"]), "")
	return r
}

func definition(trigger map[string]any, nodes []map[string]any, edges ...[3]string) map[string]any {
	es := []map[string]any{}
	for _, e := range edges {
		edge := map[string]any{"from": e[0], "to": e[1]}
		if e[2] != "" {
			edge["when"] = e[2]
		}
		es = append(es, edge)
	}
	return map[string]any{"schemaVersion": 1, "trigger": trigger, "nodes": nodes, "edges": es}
}

// Automation rules, runs, limits, dry run, portability and webhooks (V3-5, B06, B07).
func TestAutomation(t *testing.T) {
	t.Parallel()
	var hookMu sync.Mutex
	var hooks []*http.Request
	var hookBodies [][]byte
	receiver := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		hookMu.Lock()
		hooks, hookBodies = append(hooks, r), append(hookBodies, body)
		hookMu.Unlock()
		w.WriteHeader(204)
	}))
	defer receiver.Close()
	// Webhook URLs name a public host (a loopback address is refused in the draft); the receiver's client sends
	// example.com to the receiver.
	hookURL := "https://example.com"
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: receiver.Client(), WebhookHTTP: receiver.Client()}
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{Git: cfg})
	svc := tenancy.New(d.App)
	svc.EnableGit(*cfg)

	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.com", "member")
	grantFixture(t, owner, eng, managerID, "manager")
	label, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"projectId": leafID(eng), "name": "Escalated"}, "", "")
	rules := eng + "/automations"

	// Only project administrators see and manage rules.
	issueRequest(t, member, 404, "GET", rules, nil, "", "")
	issueRequest(t, member, 404, "POST", rules, fieldObject{"name": "x", "draft": definition(map[string]any{"type": "issue.created"}, nil)}, "", "")
	issueRequest(t, owner, 404, "GET", strings.Replace(rules, workspace, workspaceB, 1), nil, "", "")

	// A draft may be incomplete; publishing needs it valid and its references in the project.
	bad := rule(t, manager, rules, "Broken", definition(map[string]any{"type": "issue.created"},
		[]map[string]any{{"id": "a", "type": "action", "action": map[string]any{"type": "issue.update", "addLabelIds": []string{uuid.NewString()}}}},
		[3]string{"trigger", "a", ""}))
	if probs := bad["draftProblems"].([]any); len(probs) != 1 || !strings.Contains(fmt.Sprint(probs), "label:") {
		t.Fatalf("draft problems: %v", bad["draftProblems"])
	}
	issueRequest(t, manager, 422, "POST", rules+"/"+bad["id"].(string)+"/publish", nil, `"1"`, "")
	issueRequest(t, manager, 409, "POST", rules+"/"+bad["id"].(string)+"/state", fieldObject{"enabled": true}, `"1"`, "")

	// Escalation: urgent issues get a label and a comment; others a different comment.
	esc := rule(t, manager, rules, "Escalate", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "urgent", "type": "condition", "condition": map[string]any{"field": "priority", "op": "in", "values": []string{"urgent"}}},
		{"id": "label", "type": "action", "action": map[string]any{"type": "issue.update", "addLabelIds": []any{label["id"]}}},
		{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "Escalated by automation"}},
		{"id": "calm", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "Not urgent"}},
	}, [3]string{"trigger", "urgent", ""}, [3]string{"urgent", "label", "true"}, [3]string{"label", "note", ""}, [3]string{"urgent", "calm", "false"}))
	escPath := rules + "/" + esc["id"].(string)
	published := publish(t, manager, escPath, esc["version"])
	if published["enabled"] != true || published["ownerId"] != managerID || published["publishedVersion"] != 1.0 {
		t.Fatalf("published: %v", published)
	}
	urgent, _ := issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Outage", "priority": "urgent"}, "", "u1")
	calm, _ := issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Typo"}, "", "c1")
	_, _ = issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(ops), "title": "Other project", "priority": "urgent"}, "", "o1")
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1`, esc["id"]); n != 2 {
		t.Fatalf("runs started: %d (one per issue created in the project)", n)
	}
	drain(t, d, svc)
	drain(t, d, svc) // executing again changes nothing
	got, _ := issueRequest(t, member, 200, "GET", workspace+"/issues/"+urgent["id"].(string), nil, "", "")
	if labels := got["labelIds"].([]any); len(labels) != 1 || labels[0] != label["id"] {
		t.Fatalf("urgent issue labels: %v", got["labelIds"])
	}
	comments, _ := issueRequest(t, member, 200, "GET", workspace+"/issues/"+urgent["id"].(string)+"/comments", nil, "", "")
	if items := comments["items"].([]any); len(items) != 1 || items[0].(map[string]any)["authorId"] != managerID {
		t.Fatalf("urgent issue comments (once, by the rule owner): %v", comments)
	}
	if n := count(t, d, `SELECT count(*) FROM issue_comments WHERE issue_id = $1`, calm["id"]); n != 1 {
		t.Fatalf("calm issue comments: %d", n)
	}
	runs, _ := issueRequest(t, manager, 200, "GET", escPath+"/runs", nil, "", "")
	if items := runs["items"].([]any); len(items) != 2 || items[0].(map[string]any)["status"] != "succeeded" || len(items[0].(map[string]any)["steps"].([]any)) < 2 {
		t.Fatalf("runs: %v", runs)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE request_id LIKE 'automation-%' AND actor_user_id = $1`, managerID); n == 0 {
		t.Fatal("automation changes are audited as the owner")
	}

	// Dry run against an issue: nothing is written.
	before := count(t, d, `SELECT version FROM issues WHERE id = $1`, calm["id"])
	dry, _ := issueRequest(t, manager, 200, "POST", escPath+"/dry-run", fieldObject{"issueId": calm["id"]}, "", "")
	if steps := dry["steps"].([]any); len(steps) != 2 || steps[0].(map[string]any)["outcome"] != "false" || steps[1].(map[string]any)["nodeId"] != "calm" {
		t.Fatalf("dry run: %v", dry)
	}
	if after := count(t, d, `SELECT version FROM issues WHERE id = $1`, calm["id"]); after != before || count(t, d, `SELECT count(*) FROM issue_comments WHERE issue_id = $1`, calm["id"]) != 1 {
		t.Fatal("dry run wrote")
	}

	// Export and import into another project: missing references are reported.
	exported, _ := issueRequest(t, manager, 200, "GET", escPath+"/export", nil, "", "")
	imported, _ := issueRequest(t, owner, 201, "POST", ops+"/automations/import", fieldObject{"format": exported["format"], "name": "Copied", "definition": exported["definition"]}, "", "")
	if missing := imported["missing"].([]any); len(missing) != 1 || missing[0] != "label:"+label["id"].(string) || imported["rule"].(map[string]any)["enabled"] != false {
		t.Fatalf("import: %v", imported)
	}
	again, _ := json.Marshal(imported["rule"].(map[string]any)["draft"])
	original, _ := json.Marshal(exported["definition"])
	if string(again) != string(original) {
		t.Fatalf("import changed the definition:\n%s\n%s", again, original)
	}
	for _, want := range []string{"Copied (copy)", "Copied (copy 2)"} { // beside a rule of its name, an import is a copy (P19-009)
		again, _ := issueRequest(t, owner, 201, "POST", ops+"/automations/import", fieldObject{"format": exported["format"], "name": "Copied", "definition": exported["definition"]}, "", "")
		if got := again["rule"].(map[string]any)["name"]; got != want {
			t.Fatalf("imported again as %v, want %v", got, want)
		}
	}
	issueRequest(t, owner, 422, "POST", ops+"/automations/import", fieldObject{"format": "schoty-automation/1", "name": "Bad",
		"definition": definition(map[string]any{"type": "issue.created"}, []map[string]any{{"id": "x", "type": "delay", "delaySeconds": 0}}, [3]string{"trigger", "x", ""})}, "", "")

	// Recursion: a rule that updates the issue it is triggered by stops at depth 8.
	loop := rule(t, manager, rules, "Loop", definition(map[string]any{"type": "issue.updated"},
		[]map[string]any{{"id": "bump", "type": "action", "action": map[string]any{"type": "issue.update", "dueInDays": 3}}}, [3]string{"trigger", "bump", ""}))
	loopPath := rules + "/" + loop["id"].(string)
	publish(t, manager, loopPath, loop["version"])
	current, _ := issueRequest(t, member, 200, "GET", workspace+"/issues/"+calm["id"].(string), nil, "", "")
	issueRequest(t, member, 200, "PATCH", workspace+"/issues/"+calm["id"].(string), fieldObject{"title": "Typo fixed"}, fmt.Sprintf(`"%v"`, current["version"]), "")
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1`, loop["id"]); n != 9 {
		t.Fatalf("loop runs: %d, want 9 (depth 0..8)", n)
	}
	loopRule, _ := issueRequest(t, manager, 200, "GET", loopPath, nil, "", "")
	if loopRule["skippedRuns"] != 1.0 || loopRule["lastSkipReason"] != "depth_limit" {
		t.Fatalf("loop rule: %v", loopRule)
	}
	issueRequest(t, manager, 200, "POST", loopPath+"/state", fieldObject{"enabled": false}, fmt.Sprintf(`"%v"`, loopRule["version"]), "")

	// Delay: the run waits, then continues after the scheduled time.
	delayed := rule(t, manager, rules, "Later", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "wait", "type": "delay", "delaySeconds": 3600},
		{"id": "ping", "type": "action", "action": map[string]any{"type": "notify", "recipients": []string{"creator"}, "text": "One hour later"}},
	}, [3]string{"trigger", "wait", ""}, [3]string{"wait", "ping", ""}))
	publish(t, manager, rules+"/"+delayed["id"].(string), delayed["version"])
	late, _ := issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Later"}, "", "l1")
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1 AND status = 'waiting'`, delayed["id"]); n != 1 {
		t.Fatalf("waiting runs: %d", n)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE automation_steps SET scheduled_at = now() - interval '1 second' WHERE status = 'waiting'`); err != nil {
		t.Fatal(err)
	}
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'automation' AND issue_id = $1 AND recipient_id = $2 AND message = 'One hour later'`,
		late["id"], memberID); n != 1 {
		t.Fatalf("delayed notification: %d", n)
	}

	// Schedule: one run per occurrence across repeated ticks; it creates an issue.
	sched := rule(t, manager, rules, "Weekly", definition(map[string]any{"type": "schedule", "schedule": map[string]any{
		"frequency": "daily", "startDate": "2026-01-01", "time": "09:00", "timeZone": "Europe/Berlin"}},
		[]map[string]any{{"id": "make", "type": "action", "action": map[string]any{"type": "issue.create", "text": "Daily check"}}}, [3]string{"trigger", "make", ""}))
	schedPath := rules + "/" + sched["id"].(string)
	if p := publish(t, manager, schedPath, sched["version"]); p["nextRunAt"] == nil {
		t.Fatalf("schedule: %v", p)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE automation_rules SET next_run_at = now() - interval '1 minute' WHERE id = $1`, sched["id"]); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		go func() { defer wg.Done(); _ = svc.RunDueAutomations(t.Context(), time.Now()) }()
	}
	wg.Wait()
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1`, sched["id"]); n != 1 {
		t.Fatalf("scheduled runs: %d", n)
	}
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM issues WHERE title = 'Daily check'`); n != 1 {
		t.Fatalf("scheduled issue: %d", n)
	}

	// Inbound webhook trigger with outbound webhook action.
	hook := rule(t, manager, rules, "Hook", definition(map[string]any{"type": "webhook"}, []map[string]any{
		{"id": "out", "type": "action", "action": map[string]any{"type": "webhook", "url": hookURL + "/hook"}},
		{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "From the webhook"}},
	}, [3]string{"trigger", "out", ""}, [3]string{"out", "note", ""}))
	hookPath := rules + "/" + hook["id"].(string)
	hookRule := publish(t, manager, hookPath, hook["version"])
	path := hookRule["webhookPath"].(string)
	secretOut, _ := issueRequest(t, manager, 200, "POST", hookPath+"/webhook-secret", nil, "", "")
	secret := secretOut["secret"].(string)
	sign := func(key, direction, ts, delivery string, body []byte) string {
		mac := hmac.New(sha256.New, []byte(key))
		mac.Write([]byte(direction + "." + ts + "." + delivery + "."))
		mac.Write(body)
		return "sha256=" + hex.EncodeToString(mac.Sum(nil))
	}
	deliverTo := func(path, body, delivery, key string, at time.Time) int {
		ts := fmt.Sprint(at.Unix())
		req, _ := http.NewRequest("POST", owner.srv.URL+path, strings.NewReader(body))
		req.Header.Set("X-Schoty-Timestamp", ts)
		req.Header.Set("X-Schoty-Signature", sign(key, "inbound", ts, delivery, []byte(body)))
		req.Header.Set("X-Schoty-Delivery", delivery)
		res, err := owner.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	deliverAt := func(body, delivery, key string, at time.Time) int { return deliverTo(path, body, delivery, key, at) }
	deliver := func(body, delivery, key string) int { return deliverAt(body, delivery, key, time.Now()) }
	body := `{"issueKey":"` + urgent["key"].(string) + `"}`
	if code := deliver(body, "delivery-0001", "wrong"); code != 401 {
		t.Fatalf("bad signature: %d", code)
	}
	if code := deliverAt(body, "delivery-0000", secret, time.Now().Add(-10*time.Minute)); code != 401 {
		t.Fatalf("stale timestamp: %d", code)
	}
	if code := deliver(body, "delivery-0001", secret); code != 202 {
		t.Fatalf("delivery: %d", code)
	}
	deliver(body, "delivery-0001", secret)
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1`, hook["id"]); n != 1 {
		t.Fatalf("replayed delivery started another run: %d", n)
	}
	drain(t, d, svc)
	hookMu.Lock()
	if len(hooks) != 1 || hooks[0].Header.Get("X-Schoty-Signature") == "" || !strings.Contains(string(hookBodies[0]), urgent["key"].(string)) ||
		strings.Contains(string(hookBodies[0]), "Outage") {
		t.Fatalf("outbound webhook: %d %s", len(hooks), hookBodies)
	}
	h0 := hooks[0].Header
	if h0.Get("X-Schoty-Signature") != sign(secret, "outbound", h0.Get("X-Schoty-Timestamp"), h0.Get("X-Schoty-Delivery"), hookBodies[0]) {
		t.Fatal("outbound signature does not verify")
	}
	// An outbound delivery replayed to the inbound endpoint does not verify.
	replay, _ := http.NewRequest("POST", owner.srv.URL+path, strings.NewReader(string(hookBodies[0])))
	for _, k := range []string{"X-Schoty-Signature", "X-Schoty-Timestamp", "X-Schoty-Delivery"} {
		replay.Header.Set(k, h0.Get(k))
	}
	if res, err := owner.srv.Client().Do(replay); err != nil || res.StatusCode != 401 {
		t.Fatalf("outbound delivery accepted inbound: %v %v", res, err)
	}
	hookMu.Unlock()
	if n := count(t, d, `SELECT count(*) FROM issue_comments WHERE issue_id = $1`, urgent["id"]); n != 2 {
		t.Fatalf("webhook comment: %d", n)
	}
	// An issue key from another project is not resolved: the comment step fails, then retry and cancel.
	deliver(`{"issueKey":"OPS-1"}`, "delivery-0002", secret)
	drain(t, d, svc)
	failed, _ := issueRequest(t, manager, 200, "GET", hookPath+"/runs", nil, "", "")
	first := failed["items"].([]any)[0].(map[string]any)
	if first["status"] != "failed" || first["issueId"] != nil {
		t.Fatalf("run without issue: %v", first)
	}
	runPath := hookPath + "/runs/" + first["id"].(string)
	issueRequest(t, manager, 200, "POST", runPath+"/retry", nil, "", "")
	issueRequest(t, manager, 200, "POST", runPath+"/cancel", nil, "", "")
	issueRequest(t, manager, 409, "POST", runPath+"/cancel", nil, "", "")

	// Outbound webhooks to private addresses are refused by the SSRF policy: the step fails on the first attempt,
	// with the reason in the run history (A10-4).
	guarded := tenancy.New(d.App)
	// Git connections may allow the receiver's private host; automation webhooks still may not. The webhook client
	// is the production one, with example.com resolving to the receiver's loopback address.
	policy := git.HTTPClient(nil)
	resolve := policy.Transport.(*http.Transport).DialContext
	policy.Transport.(*http.Transport).DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr == "example.com:443" {
			addr = receiver.Listener.Addr().String()
		}
		return resolve(ctx, network, addr)
	}
	guarded.EnableGit(tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: receiver.Client(), WebhookHTTP: policy})
	deliver(body, "delivery-0003", secret)
	var run uuid.UUID
	if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM automation_runs WHERE rule_id = $1 AND status = 'queued'`, hook["id"]).Scan(&run); err != nil {
		t.Fatal(err)
	}
	workspaceID := uuid.MustParse(strings.TrimPrefix(workspace, "/api/v4/workspaces/"))
	if err := guarded.ExecuteAutomationRun(t.Context(), workspaceID, run, false); err != nil {
		t.Fatal(err)
	}
	var status, message, stepError string
	if err := d.Owner.QueryRow(t.Context(), `SELECT r.status, r.error, s.error FROM automation_runs r JOIN automation_steps s ON (s.workspace_id, s.run_id) = (r.workspace_id, r.id)
		WHERE r.id = $1 AND s.node_id = 'out' AND s.status = 'failed'`, run).Scan(&status, &message, &stepError); err != nil ||
		status != "failed" || !strings.Contains(message, "Step out failed: webhook failed: the destination is a private") || !strings.Contains(stepError, "rules may not call") {
		t.Fatalf("private webhook: %s %q %q %v", status, message, stepError, err)
	}

	// A destination that cannot be reached is retried; meanwhile the run history shows the attempt and its error
	// (QA A10-7). A later attempt that gets through finishes the step and the run; the last attempt fails them.
	unreachable := tenancy.New(d.App)
	down := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, errors.New("dial tcp: no such host") })}
	unreachable.EnableGit(tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: receiver.Client(), WebhookHTTP: down})
	webhookStep := func(run uuid.UUID) (string, string, string, int) {
		t.Helper()
		var status, step string
		var message, stepError *string
		var attempts int
		if err := d.Owner.QueryRow(t.Context(), `SELECT r.status, r.error, s.status, s.error, s.attempts FROM automation_runs r
			JOIN automation_steps s ON (s.workspace_id, s.run_id) = (r.workspace_id, r.id) WHERE r.id = $1 AND s.node_id = 'out'`, run).Scan(&status, &message, &step, &stepError, &attempts); err != nil {
			t.Fatal(err)
		}
		return status + "/" + step, orEmpty(message), orEmpty(stepError), attempts
	}
	for i, final := range []bool{false, true} {
		deliver(body, fmt.Sprint("delivery-1000", i), secret)
		if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM automation_runs WHERE rule_id = $1 AND status = 'queued'`, hook["id"]).Scan(&run); err != nil {
			t.Fatal(err)
		}
		for attempt := 1; attempt <= 2; attempt++ {
			if err := unreachable.ExecuteAutomationRun(t.Context(), workspaceID, run, false); err == nil {
				t.Fatal("an unreachable webhook was not retried")
			}
			if state, message, stepError, n := webhookStep(run); state != "running/waiting" || n != attempt ||
				message != fmt.Sprintf("Step out, attempt %d of 5: webhook failed: the destination could not be reached; retrying.", attempt) ||
				stepError != "webhook failed: the destination could not be reached." {
				t.Fatalf("retrying webhook, attempt %d: %s %q %q %d", attempt, state, message, stepError, n)
			}
		}
		if final {
			if err := unreachable.ExecuteAutomationRun(t.Context(), workspaceID, run, true); err != nil {
				t.Fatal(err)
			}
			if state, message, _, n := webhookStep(run); state != "failed/failed" || n != 3 || message != "Step out failed: webhook failed: the destination could not be reached." {
				t.Fatalf("webhook's last attempt: %s %q %d", state, message, n)
			}
			continue
		}
		if err := svc.ExecuteAutomationRun(t.Context(), workspaceID, run, false); err != nil {
			t.Fatal(err)
		}
		if state, message, stepError, n := webhookStep(run); state != "succeeded/succeeded" || message != "" || stepError != "" || n != 3 {
			t.Fatalf("webhook delivered on a later attempt: %s %q %q %d", state, message, stepError, n)
		}
	}

	// A webhook beside a delay (QA A10-1, ADR 0131): the delay's own job neither sends the webhook nor counts its
	// attempts; the job that claimed it retries it, with the same delivery id although the issue changed meanwhile.
	var sentMu sync.Mutex
	var sent []string
	answer := 0 // the status the destination answers; 0: it cannot be reached
	flaky := tenancy.New(d.App)
	flaky.EnableGit(tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: receiver.Client(), WebhookHTTP: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		sentMu.Lock()
		defer sentMu.Unlock()
		sent = append(sent, r.Header.Get("X-Schoty-Delivery"))
		if answer == 0 {
			return nil, errors.New("dial tcp: no such host")
		}
		return &http.Response{StatusCode: answer, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})}})
	dual := rule(t, manager, rules, "Dual", definition(map[string]any{"type": "webhook"}, []map[string]any{
		{"id": "wait", "type": "delay", "delaySeconds": 60},
		{"id": "after", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "After the delay"}},
		{"id": "out", "type": "action", "action": map[string]any{"type": "webhook", "url": hookURL + "/dual"}},
	}, [3]string{"trigger", "wait", ""}, [3]string{"wait", "after", ""}, [3]string{"trigger", "out", ""}))
	dualPath := rules + "/" + dual["id"].(string)
	dualRule := publish(t, manager, dualPath, dual["version"])
	dualSecret, _ := issueRequest(t, manager, 200, "POST", dualPath+"/webhook-secret", nil, "", "")
	startDual := func(delivery string) (uuid.UUID, int64) {
		t.Helper()
		if code := deliverTo(dualRule["webhookPath"].(string), body, delivery, dualSecret["secret"].(string), time.Now()); code != 202 {
			t.Fatalf("dual delivery: %d", code)
		}
		var run uuid.UUID
		var job int64
		if err := d.Owner.QueryRow(t.Context(), `SELECT r.id, j.id FROM automation_runs r JOIN river_job j ON j.args->>'run' = r.id::text
			WHERE r.rule_id = $1 AND r.status = 'queued'`, dual["id"]).Scan(&run, &job); err != nil {
			t.Fatal(err)
		}
		return run, job
	}
	steps := func(run uuid.UUID) string {
		t.Helper()
		var out string
		if err := d.Owner.QueryRow(t.Context(), `SELECT r.status || ' ' || string_agg(s.node_id || ':' || s.status || ':' || s.attempts, ',' ORDER BY s.node_id)
			FROM automation_runs r JOIN automation_steps s ON (s.workspace_id, s.run_id) = (r.workspace_id, r.id) WHERE r.id = $1 GROUP BY r.status`, run).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	dualRun, dualJob := startDual("delivery-2000")
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), dualJob), workspaceID, dualRun, false); err == nil {
		t.Fatal("an unreachable webhook was not retried")
	}
	var delayJob int64
	if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM river_job WHERE args->>'run' = $1 AND id <> $2`, dualRun.String(), dualJob).Scan(&delayJob); err != nil {
		t.Fatalf("the delay's job: %v", err)
	}
	current, _ = issueRequest(t, member, 200, "GET", workspace+"/issues/"+urgent["id"].(string), nil, "", "")
	issueRequest(t, member, 200, "PATCH", workspace+"/issues/"+urgent["id"].(string), fieldObject{"priority": "low"}, fmt.Sprintf(`"%v"`, current["version"]), "")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE automation_steps SET scheduled_at = now() - interval '1 second' WHERE run_id = $1 AND node_id = 'wait'`, dualRun); err != nil {
		t.Fatal(err)
	}
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), delayJob), workspaceID, dualRun, false); err != nil {
		t.Fatalf("the delay's job: %v", err)
	}
	if got := steps(dualRun); len(sent) != 1 || got != "running after:succeeded:1,out:waiting:1,wait:succeeded:1" {
		t.Fatalf("the delay's job sent the webhook or counted its attempt: %d sends, %s", len(sent), got)
	}
	answer = 204
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), dualJob), workspaceID, dualRun, false); err != nil {
		t.Fatal(err)
	}
	if got := steps(dualRun); len(sent) != 2 || sent[0] != sent[1] || got != "succeeded after:succeeded:1,out:succeeded:2,wait:succeeded:1" {
		t.Fatalf("webhook retried by its job: %v, %s", sent, got)
	}

	// A destination that answers 4xx (other than 429) is not retried (QA A10-3); the waiting delay beside it is
	// closed with the run (QA A10-2).
	answer = 404
	refusedRun, refusedJob := startDual("delivery-2001")
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), refusedJob), workspaceID, refusedRun, false); err != nil {
		t.Fatal(err)
	}
	if got, _, stepError, _ := webhookStep(refusedRun); got != "failed/failed" || steps(refusedRun) != "failed out:failed:1,wait:canceled:1" ||
		stepError != "webhook failed: the destination answered HTTP 404, which is not retried (only 429 and 5xx answers are)." {
		t.Fatalf("webhook answered 404: %s %s %q", got, steps(refusedRun), stepError)
	}
	answer = 429
	limitedRun, limitedJob := startDual("delivery-2002")
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), limitedJob), workspaceID, limitedRun, false); err == nil {
		t.Fatal("a webhook answered 429 was not retried")
	}

	// Canceling a run, or disabling its rule, while its webhook is retried closes the waiting steps (QA A10-2).
	canceled, _ := issueRequest(t, manager, 200, "POST", dualPath+"/runs/"+limitedRun.String()+"/cancel", nil, "", "")
	for _, s := range canceled["steps"].([]any) {
		if step := s.(map[string]any); step["status"] != "canceled" || step["nodeId"] == "out" && step["error"] != "webhook failed: the destination answered HTTP 429." {
			t.Fatalf("canceled run's steps: %v", canceled["steps"])
		}
	}
	answer = 0
	disabledRun, disabledJob := startDual("delivery-2003")
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), disabledJob), workspaceID, disabledRun, false); err == nil {
		t.Fatal("an unreachable webhook was not retried")
	}
	dualNow, _ := issueRequest(t, manager, 200, "GET", dualPath, nil, "", "")
	issueRequest(t, manager, 200, "POST", dualPath+"/state", fieldObject{"enabled": false}, fmt.Sprintf(`"%v"`, dualNow["version"]), "")
	if err := flaky.ExecuteAutomationRun(tenancy.WithAutomationJob(t.Context(), disabledJob), workspaceID, disabledRun, false); err != nil {
		t.Fatal(err)
	}
	if got := steps(disabledRun); got != "canceled out:canceled:1,wait:canceled:1" {
		t.Fatalf("run of a disabled rule: %s", got)
	}

	// Literal private, loopback and this server's own addresses are refused before publication.
	local := rule(t, manager, rules, "Local", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "out", "type": "action", "action": map[string]any{"type": "webhook", "url": "https://192.168.1.1/hook"}}}, [3]string{"trigger", "out", ""}))
	if probs := fmt.Sprint(local["draftProblems"]); !strings.Contains(probs, "private, loopback or reserved") {
		t.Fatalf("private webhook draft: %v", local["draftProblems"])
	}
	self := rule(t, manager, rules, "Self", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "out", "type": "action", "action": map[string]any{"type": "webhook", "url": origin + "/api/v4/x"}}}, [3]string{"trigger", "out", ""}))
	if p, _ := issueRequest(t, manager, 422, "POST", rules+"/"+self["id"].(string)+"/publish", nil, `"1"`, ""); !strings.Contains(fmt.Sprint(p), "this server") {
		t.Fatalf("self webhook publish: %v", p)
	}

	// The owner losing project administration disables the rule.
	issueRequest(t, member, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Before revoke", "priority": "urgent"}, "", "r1")
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/members/"+managerID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	drain(t, d, svc)
	disabled, _ := issueRequest(t, owner, 200, "GET", escPath, nil, "", "")
	if disabled["enabled"] != false || disabled["disabledReason"] != "owner_lost_access" {
		t.Fatalf("rule after the owner lost access: %v", disabled)
	}
	_ = manager
}
