//go:build integration

package httpserver_test

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/outbox"
	"schoty/internal/plugin"
	"schoty/internal/tenancy"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
)

// receiver is a fake plugin endpoint over TLS that records webhooks and answers with
// queued statuses (then 200). A 302 points elsewhere on the same server.
type receiver struct {
	*httptest.Server
	mu      sync.Mutex
	got     []hit
	answers []int
	// inFlight and maxInFlight count concurrent requests; each takes 30 ms.
	inFlight, maxInFlight int
}

type hit struct {
	path   string
	header http.Header
	body   []byte
}

func startReceiver(t *testing.T) *receiver {
	r := &receiver{}
	r.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(req.Body)
		r.mu.Lock()
		r.inFlight++
		r.maxInFlight = max(r.maxInFlight, r.inFlight)
		r.mu.Unlock()
		time.Sleep(30 * time.Millisecond)
		r.mu.Lock()
		r.inFlight--
		r.got = append(r.got, hit{path: req.URL.Path, header: req.Header.Clone(), body: body})
		status := 200
		if len(r.answers) > 0 {
			status, r.answers = r.answers[0], r.answers[1:]
		}
		r.mu.Unlock()
		if status == http.StatusFound {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(status)
	}))
	t.Cleanup(r.Close)
	return r
}

func (r *receiver) take() []hit {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.got
	r.got = nil
	return out
}

func (r *receiver) answer(statuses ...int) {
	r.mu.Lock()
	r.answers = statuses
	r.mu.Unlock()
}

var pluginMasterKey = bytes.Repeat([]byte{7}, 32)

// pluginConfig trusts the receiver's certificate as an operator's private CA would be
// configured (verification stays on) and allowlists the given private hosts.
func pluginConfig(r *receiver, private ...string) *tenancy.PluginConfig {
	roots := x509.NewCertPool()
	roots.AddCert(r.Certificate())
	return &tenancy.PluginConfig{MasterKey: pluginMasterKey, HTTP: plugin.HTTPClient(private, roots), PrivateHosts: private, RetryBase: 10 * time.Millisecond}
}

// deliverWebhooks runs the webhook worker until no webhook job is left (retries included).
func deliverWebhooks(t *testing.T, d *dbtest.DB, cfg *tenancy.PluginConfig) {
	t.Helper()
	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), func(rc *river.Config) {
		jobs := tenancy.New(d.App)
		jobs.EnablePlugins(*cfg)
		jobs.RegisterPlugins(rc)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = queue.Stop(t.Context()) }()
	deadline := time.Now().Add(30 * time.Second)
	for count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_plugin_webhook' AND state NOT IN ('completed', 'cancelled', 'discarded')`) > 0 {
		if time.Now().After(deadline) {
			t.Fatal("webhook jobs did not finish")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func testManifest(endpoint string, scopes, events []string) fieldObject {
	origin := endpoint[:strings.Index(endpoint[len("https://"):], "/")+len("https://")]
	return fieldObject{"manifestVersion": 1, "id": "dev.schoty.test", "name": "Test plugin", "publisher": "Schoty tests", "version": "1.0.0",
		"description": "Records webhooks.", "apiVersion": 4, "endpoint": endpoint, "scopes": scopes, "events": events,
		"configSchema": fieldObject{"type": "object", "properties": fieldObject{
			"greeting": fieldObject{"type": "string", "title": "Greeting", "maxLength": 50}}, "required": []string{"greeting"}},
		"links": []fieldObject{{"label": "Open", "url": origin + "/o/{workspace}/p/{project}/i/{issue}"}}}
}

// verifyWebhook checks headers and signature and returns the decoded body.
func verifyWebhook(t *testing.T, h hit, secret string) map[string]any {
	t.Helper()
	id, ts, sig := h.header.Get("Schoty-Webhook-Id"), h.header.Get("Schoty-Webhook-Timestamp"), h.header.Get("Schoty-Webhook-Signature")
	if id == "" || ts == "" || sig != plugin.Signature(secret, id, ts, h.body) || h.header.Get("Content-Type") != "application/json" {
		t.Fatalf("webhook headers %v", h.header)
	}
	var body map[string]any
	if err := json.Unmarshal(h.body, &body); err != nil {
		t.Fatal(err)
	}
	if keys := slices.Sorted(maps.Keys(body)); !slices.Equal(keys, []string{"comment", "id", "issue", "occurredAt", "project", "type", "workspace"}) || body["id"] != id {
		t.Fatalf("webhook body %s", h.body)
	}
	return body
}

func deliveryRow(t *testing.T, d *dbtest.DB, id string) (status string, attempts int, code *int) {
	t.Helper()
	if err := d.Owner.QueryRow(t.Context(), `SELECT status, attempts, response_code FROM plugin_deliveries WHERE id = $1`, id).Scan(&status, &attempts, &code); err != nil {
		t.Fatal(err)
	}
	return status, attempts, code
}

func lastDelivery(t *testing.T, d *dbtest.DB) string {
	t.Helper()
	var id string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM plugin_deliveries ORDER BY id DESC LIMIT 1`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// Plugins (V6-2, E03/E04): review and install, the install's scoped and project-limited
// identity, signed IDs-only webhooks with retry and dedup, SSRF policy, disable and
// uninstall, links, isolation and audit.
func TestPlugins(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "127.0.0.1")
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{Plugins: cfg})
	admin, adminID := registerWorkspaceMember(t, owner, workspace, "admin@example.test", "admin")
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, workspaceB, "outsider@example.test", "admin")
	granted := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	other := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	// Workspace-visible: every member reads it, the plugin must not.
	workspaceRequest(t, owner, 200, "PATCH", other, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, other)))
	plugins := workspace + "/plugins"
	manifest := testManifest(recv.URL+"/hook", []string{"issues:read"}, []string{"issue.created", "issue.deleted", "comment.created"})

	// Review: admins only, nothing stored, invalid manifests and private endpoints refused.
	issueRequest(t, member, 403, "POST", plugins+"/review", fieldObject{"manifest": manifest}, "", "")
	issueRequest(t, outsider, 404, "POST", plugins+"/review", fieldObject{"manifest": manifest}, "", "")
	review, _ := issueRequest(t, admin, 200, "POST", plugins+"/review", fieldObject{"manifest": manifest}, "", "")
	if review["endpointHost"] != strings.TrimPrefix(recv.URL, "https://") || len(review["projects"].([]any)) != 3 ||
		review["manifest"].(map[string]any)["publisher"] != "Schoty tests" {
		t.Fatalf("review %v", review)
	}
	bad := maps.Clone(manifest)
	bad["endpoint"] = "http://127.0.0.1/hook"
	if out, _ := issueRequest(t, owner, 422, "POST", plugins+"/review", fieldObject{"manifest": bad}, "", ""); out["code"] != "invalid_manifest" ||
		out["fieldErrors"].([]any)[0].(map[string]any)["field"] != "endpoint" {
		t.Fatalf("http endpoint: %v", out)
	}
	// Placeholders only after the origin; hosts returned in IDNA ASCII form (review fixes F2, F4).
	bad = testManifest("https://workspace.example.com/hook", []string{"issues:read"}, nil)
	bad["links"] = []fieldObject{{"label": "Open", "url": "https://{workspace}.example.com/x"}}
	if out, _ := issueRequest(t, owner, 422, "POST", plugins+"/review", fieldObject{"manifest": bad}, "", ""); out["fieldErrors"].([]any)[0].(map[string]any)["field"] != "links[0].url" {
		t.Fatalf("placeholder in host: %v", out)
	}
	bad = testManifest("https://Bücher.example/hook", []string{"issues:read"}, nil)
	bad["name"] = "Hello\u202egnp.exe"
	issueRequest(t, owner, 422, "POST", plugins+"/review", fieldObject{"manifest": bad}, "", "")
	bad["name"] = "Hello"
	if out, _ := issueRequest(t, owner, 200, "POST", plugins+"/review", fieldObject{"manifest": bad}, "", ""); out["endpointHost"] != "xn--bcher-kva.example" ||
		out["manifest"].(map[string]any)["links"].([]any)[0].(map[string]any)["url"] != "https://xn--bcher-kva.example/o/{workspace}/p/{project}/i/{issue}" {
		t.Fatalf("IDN review: %v", out)
	}
	bad = testManifest("https://10.1.2.3/hook", []string{"issues:read"}, nil)
	if out, _ := issueRequest(t, owner, 422, "POST", plugins+"/review", fieldObject{"manifest": bad}, "", ""); out["code"] != "endpoint_not_allowed" {
		t.Fatalf("private endpoint: %v", out)
	}
	if count(t, d, `SELECT count(*) FROM plugin_installs`) != 0 || count(t, d, `SELECT count(*) FROM users WHERE kind = 'service'`) != 0 {
		t.Fatal("review stored something")
	}

	// An unknown member is named by its path, one that differs only in letter case too.
	for path, change := range map[string]func(fieldObject){
		"homepage": func(m fieldObject) { m["homepage"] = "https://example.test" },
		"Name":     func(m fieldObject) { m["Name"] = m["name"]; delete(m, "name") },
		"configSchema.properties.greeting.pattern": func(m fieldObject) {
			m["configSchema"] = fieldObject{"type": "object", "properties": fieldObject{"greeting": fieldObject{"type": "string", "title": "Greeting", "pattern": "a"}}}
		},
		"links[0].icon": func(m fieldObject) {
			m["links"] = []fieldObject{{"label": "Open", "url": recv.URL + "/", "icon": "x"}}
		},
	} {
		odd := testManifest(recv.URL+"/hook", []string{"issues:read"}, []string{"issue.created"})
		change(odd)
		out, _ := issueRequest(t, owner, 422, "POST", plugins+"/review", fieldObject{"manifest": odd}, "", "")
		if first := out["fieldErrors"].([]any)[0].(map[string]any); first["field"] != path || first["code"] != "unknown_field" {
			t.Fatalf("%s: %v", path, out)
		}
	}

	// Install: exactly the reviewed scopes and events, admins with recent authentication.
	install := fieldObject{"manifest": manifest, "scopes": []string{"issues:read"}, "events": []string{"comment.created", "issue.deleted", "issue.created"},
		"projects": []string{leafID(granted)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}
	mismatch := maps.Clone(install)
	mismatch["scopes"] = []string{"issues:read", "issues:write"}
	if out, _ := issueRequest(t, owner, 422, "POST", plugins, mismatch, "", ""); out["code"] != "review_mismatch" {
		t.Fatalf("scopes: %v", out)
	}
	mismatch = maps.Clone(install)
	mismatch["events"] = []string{"issue.created"}
	issueRequest(t, owner, 422, "POST", plugins, mismatch, "", "")
	mismatch = maps.Clone(install)
	mismatch["config"] = fieldObject{"greeting": "hi", "color": "red"}
	if out, _ := issueRequest(t, owner, 422, "POST", plugins, mismatch, "", ""); out["code"] != "invalid_config" {
		t.Fatalf("config: %v", out)
	}
	mismatch = maps.Clone(install)
	mismatch["projects"] = []string{leafID(granted), leafID(granted)}
	issueRequest(t, owner, 422, "POST", plugins, mismatch, "", "")
	issueRequest(t, member, 403, "POST", plugins, install, "", "")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	if out, _ := issueRequest(t, admin, 403, "POST", plugins, install, "", ""); out["code"] != "recent_auth_required" {
		t.Fatalf("stale auth: %v", out)
	}
	created, res := issueRequest(t, owner, 201, "POST", plugins, install, "", "")
	token, secret := created["token"].(string), created["webhookSecret"].(string)
	inst := created["install"].(map[string]any)
	installPath := plugins + "/" + inst["id"].(string)
	if !strings.HasPrefix(token, "schoty_pat_") || !strings.HasPrefix(secret, "schoty_whs_") || res.Header.Get("ETag") != `"1"` || inst["grant"] != "viewer" ||
		len(inst["projects"].([]any)) != 1 || inst["enabled"] != true || strings.Contains(fmtJSON(inst), secret) || strings.Contains(fmtJSON(inst), token) {
		t.Fatalf("install %v", created)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", plugins, install, "", ""); out["code"] != "plugin_installed" {
		t.Fatalf("duplicate: %v", out)
	}
	got, _ := issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	if strings.Contains(fmtJSON(got), secret) || got["config"].(map[string]any)["greeting"] != "hi" {
		t.Fatalf("get %v", got)
	}
	if list, _ := issueRequest(t, owner, 200, "GET", plugins, nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("list %v", list)
	}
	issueRequest(t, member, 403, "GET", plugins, nil, "", "")
	issueRequest(t, outsider, 404, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 404, "GET", workspaceB+"/plugins/"+inst["id"].(string), nil, "", "")

	// The token: its scopes only, its granted projects only (not workspace-visible ones).
	bot := &client{t: t, srv: owner.srv, bearer: token}
	self, _ := issueRequest(t, bot, 200, "GET", plugins+"/self", nil, "", "")
	if self["installId"] != inst["id"] || self["config"].(map[string]any)["greeting"] != "hi" || len(self["projects"].([]any)) != 1 {
		t.Fatalf("self %v", self)
	}
	if out, _ := issueRequest(t, owner, 403, "GET", plugins+"/self", nil, "", ""); out["code"] != "plugin_token_required" {
		t.Fatalf("self as person: %v", out)
	}
	if ids := projectIDs(t, bot, workspace); !slices.Equal(ids, []string{leafID(granted)}) {
		t.Fatalf("token projects %v", ids)
	}
	// User search offers the identity only where it has a grant, not for the
	// workspace-visible project the member reads (V6-7 F8).
	findPlugin := func(c *client) int {
		page, _ := issueRequest(t, c, 200, "GET", workspace+"/search?q=Test+plugin&kind=user", nil, "", "")
		n := 0
		for _, item := range page["items"].([]any) {
			if item.(map[string]any)["id"] == inst["serviceIdentityId"] {
				n++
			}
		}
		return n
	}
	if findPlugin(member) != 0 || findPlugin(owner) != 1 {
		t.Fatalf("plugin identity in user search: member %d, owner %d", findPlugin(member), findPlugin(owner))
	}
	_, grantedIssuePath := createGraphIssue(t, owner, workspace, granted, "Granted-issue", nil)
	otherIssue, otherIssuePath := createGraphIssue(t, owner, workspace, other, "Other-issue", nil)
	issueRequest(t, member, 200, "GET", otherIssuePath, nil, "", "")
	issueRequest(t, bot, 404, "GET", otherIssuePath, nil, "", "")
	issueRequest(t, bot, 404, "GET", other, nil, "", "")
	issueRequest(t, bot, 200, "GET", grantedIssuePath, nil, "", "")
	if out, _ := issueRequest(t, bot, 403, "POST", workspace+"/issues", fieldObject{"projectId": leafID(granted), "title": "x"}, "", "k"); out["code"] != "insufficient_scope" {
		t.Fatalf("missing scope: %v", out)
	}
	for _, path := range []string{plugins, installPath, installPath + "/deliveries"} {
		if out, _ := issueRequest(t, bot, 403, "GET", path, nil, "", ""); out["code"] != "token_not_allowed" {
			t.Fatalf("token managing plugins %s: %v", path, out)
		}
	}
	issueRequest(t, bot, 404, "GET", workspaceB+"/plugins/self", nil, "", "")
	// The identity's grants and state belong to the install.
	identity := inst["serviceIdentityId"].(string)
	// Settings can tell the plugin's identity and grant apart from people's (A03-3, A10-6).
	listed, _ := issueRequest(t, owner, 200, "GET", workspace+"/service-identities", nil, "", "")
	for _, raw := range listed["items"].([]any) {
		if v := raw.(map[string]any); v["id"] == identity && v["plugin"] != true {
			t.Fatalf("plugin identity not marked: %v", v)
		}
	}
	grantList, _ := issueRequest(t, owner, 200, "GET", granted+"/grants", nil, "", "")
	marked := false
	for _, raw := range grantList["items"].([]any) {
		if v := raw.(map[string]any); v["userId"] == identity {
			marked = v["pluginName"] != nil && v["pluginName"] != ""
		}
	}
	if !marked {
		t.Fatalf("plugin grant not named: %v", grantList)
	}
	if out, _ := workspaceRequest(t, owner, 422, "POST", other+"/grants", map[string]string{"userId": identity, "role": "viewer"},
		workspacePrecondition(workspaceVersion(t, owner, other))); out["code"] != "ineligible_member" {
		t.Fatalf("manual grant: %v", out)
	}
	if out, _ := issueRequest(t, owner, 409, "PATCH", workspace+"/service-identities/"+identity, fieldObject{"active": false}, `"1"`, ""); out["code"] != "managed_by_plugin" {
		t.Fatalf("identity patch: %v", out)
	}
	issueRequest(t, owner, 409, "POST", workspace+"/service-identities/"+identity+"/tokens", fieldObject{"name": "x", "scopes": []string{"issues:read"}}, "", "")
	// Nor automation runAs or an agent profile (review fix F7).
	runAs, _ := issueRequest(t, owner, 422, "POST", granted+"/automations", fieldObject{"name": "As plugin", "runAs": identity,
		"draft": definition(map[string]any{"type": "issue.created"}, []map[string]any{{"id": "note", "type": "action",
			"action": map[string]any{"type": "issue.comment", "text": "x"}}}, [3]string{"trigger", "note", ""})}, "", "")
	if runAs["fieldErrors"].([]any)[0].(map[string]any)["code"] != "invalid_service_identity" {
		t.Fatalf("runAs: %v", runAs)
	}
	profile, _ := issueRequest(t, owner, 422, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": identity, "displayName": "Plugin",
		"avatarColor": "#336699", "capabilities": []string{}, "startApproval": false}, "", "")
	if profile["fieldErrors"].([]any)[0].(map[string]any)["code"] != "managed_by_plugin" {
		t.Fatalf("agent profile: %v", profile)
	}
	// Changing, uninstalling or re-keying an install needs recent authentication (F1).
	for _, call := range [][3]string{{"PATCH", installPath, `{"enabled":false}`}, {"DELETE", installPath, ""}, {"POST", installPath + "/rotate-secret", ""}} {
		if code, out, _ := admin.do(call[0], call[1], call[2], workspacePrecondition(`"1"`)); code != 403 || out["code"] != "recent_auth_required" {
			t.Fatalf("%s %s with stale authentication: %d %v", call[0], call[1], code, out)
		}
	}

	// Events: one signed delivery with ids only, for the granted project only.
	deliverWebhooks(t, d, cfg)
	hits := recv.take()
	if len(hits) != 1 || hits[0].path != "/hook" {
		t.Fatalf("hits %d", len(hits))
	}
	body := verifyWebhook(t, hits[0], secret)
	grantedIssueID := leafID(grantedIssuePath)
	if body["type"] != "issue.created" || body["issue"] != grantedIssueID || body["project"] != leafID(granted) || body["workspace"] != leafID(workspace) ||
		body["comment"] != nil || strings.Contains(string(hits[0].body), "Granted-issue") {
		t.Fatalf("payload %s", hits[0].body)
	}
	if status, attempts, code := deliveryRow(t, d, body["id"].(string)); status != "delivered" || attempts != 1 || *code != 200 {
		t.Fatalf("delivery %s %d", status, attempts)
	}
	if count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE issue_id = $1`, otherIssue["id"]) != 0 {
		t.Fatal("delivery for an ungranted project")
	}
	comment, _ := issueRequest(t, owner, 201, "POST", grantedIssuePath+"/comments", fieldObject{"body": document(paragraph(richText("SECRET-COMMENT")))}, `"1"`, "c1")
	issueRequest(t, owner, 201, "POST", otherIssuePath+"/comments", fieldObject{"body": document(paragraph(richText("Other")))}, `"1"`, "c2")
	issueRequest(t, owner, 200, "PATCH", grantedIssuePath, fieldObject{"title": "Not subscribed"}, issueTag(t, owner, grantedIssuePath), "") // issue.updated is not subscribed
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 1 {
		t.Fatalf("comment hits %d", len(hits))
	}
	if body = verifyWebhook(t, hits[0], secret); body["type"] != "comment.created" || body["comment"] != comment["id"] || body["issue"] != grantedIssueID ||
		strings.Contains(string(hits[0].body), "SECRET-COMMENT") {
		t.Fatalf("comment payload %s", hits[0].body)
	}

	// Trashing is delivered as issue.deleted; an earlier event of the now trashed issue is
	// skipped (review fix F6).
	_, trashPath := createGraphIssue(t, owner, workspace, granted, "Trash-me", nil)
	createdDelivery := lastDelivery(t, d)
	issueRequest(t, owner, 204, "DELETE", trashPath, nil, issueTag(t, owner, trashPath), "trash")
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 1 {
		t.Fatalf("trash hits %d", len(hits))
	}
	if body = verifyWebhook(t, hits[0], secret); body["type"] != "issue.deleted" || body["issue"] != leafID(trashPath) {
		t.Fatalf("trash payload %s", hits[0].body)
	}
	if status, _, _ := deliveryRow(t, d, createdDelivery); status != "skipped" {
		t.Fatalf("created event of a trashed issue: %s", status)
	}

	// One delivery per install in flight at a time (F5).
	for i := range 4 {
		createGraphIssue(t, owner, workspace, granted, "Serial-"+strconv.Itoa(i), nil)
	}
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 4 || recv.maxInFlight != 1 {
		t.Fatalf("serial hits %d, at most %d in flight", len(hits), recv.maxInFlight)
	}

	// Access lost before delivery: skipped, nothing sent; restoring the grant delivers again.
	_, lostPath := createGraphIssue(t, owner, workspace, granted, "Lost", nil)
	_, tag := issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"projects": []string{}}, tag.Header.Get("ETag"), "")
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 0 {
		t.Fatal("delivered after access was lost")
	}
	if status, _, _ := deliveryRow(t, d, lastDelivery(t, d)); status != "skipped" {
		t.Fatalf("lost access: %s", status)
	}
	issueRequest(t, bot, 404, "GET", lostPath, nil, "", "")
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	patched, _ := issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"projects": []string{leafID(granted)}}, tag.Header.Get("ETag"), "")
	if len(patched["projects"].([]any)) != 1 {
		t.Fatalf("patched %v", patched)
	}
	issueRequest(t, owner, 412, "PATCH", installPath, fieldObject{"enabled": true}, `"1"`, "")
	issueRequest(t, owner, 428, "PATCH", installPath, fieldObject{"enabled": true}, "", "")

	// 503 is retried with the same id; 400 and a redirect are dropped, not followed.
	recv.answer(503)
	createGraphIssue(t, owner, workspace, granted, "Retry", nil)
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 2 || hits[0].header.Get("Schoty-Webhook-Id") != hits[1].header.Get("Schoty-Webhook-Id") {
		t.Fatalf("retry hits %d", len(hits))
	}
	if status, attempts, code := deliveryRow(t, d, hits[0].header.Get("Schoty-Webhook-Id")); status != "delivered" || attempts != 2 || *code != 200 {
		t.Fatalf("retried delivery %s %d", status, attempts)
	}
	verifyWebhook(t, hits[1], secret)
	for _, answer := range []int{400, http.StatusFound} {
		recv.answer(answer)
		createGraphIssue(t, owner, workspace, granted, "Dropped-"+strconv.Itoa(answer), nil)
		deliverWebhooks(t, d, cfg)
		if hits = recv.take(); len(hits) != 1 || hits[0].path != "/hook" {
			t.Fatalf("%d: hits %d", answer, len(hits))
		}
		if status, attempts, code := deliveryRow(t, d, hits[0].header.Get("Schoty-Webhook-Id")); status != "dropped" || attempts != 1 || *code != int(answer) {
			t.Fatalf("%d: %s %d", answer, status, attempts)
		}
	}

	// A private address is refused unless SCHOTY_PLUGIN_PRIVATE_HOSTS lists it.
	createGraphIssue(t, owner, workspace, granted, "Refused", nil)
	deliverWebhooks(t, d, pluginConfig(recv))
	if hits = recv.take(); len(hits) != 0 {
		t.Fatal("private address reached without the allowlist")
	}
	if status, attempts, code := deliveryRow(t, d, lastDelivery(t, d)); status != "dropped" || attempts != 1 || code != nil {
		t.Fatalf("refused: %s %d", status, attempts)
	}

	// Why, in codes: what the endpoint answered, what the policy refused, and what a retry got no answer from.
	reasons := map[string]int{}
	rows, err := d.Owner.Query(t.Context(), `SELECT coalesce(drop_reason, '') || '/' || coalesce(last_error, '') || '/' || coalesce(response_code::text, '') FROM plugin_deliveries WHERE status = 'dropped'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var reason string
		if err := rows.Scan(&reason); err != nil {
			t.Fatal(err)
		}
		reasons[reason]++
	}
	if !maps.Equal(reasons, map[string]int{"endpoint_refused//400": 1, "endpoint_refused//302": 1, "endpoint_not_allowed//": 1}) {
		t.Fatalf("drop reasons %v", reasons)
	}

	// Ping, then a rotated secret signs the next delivery.
	ping, _ := issueRequest(t, owner, 202, "POST", installPath+"/ping", nil, "", "")
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 428, "POST", installPath+"/rotate-secret", nil, "", "")
	rotated, _ := issueRequest(t, owner, 200, "POST", installPath+"/rotate-secret", nil, tag.Header.Get("ETag"), "")
	newSecret := rotated["webhookSecret"].(string)
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 1 || newSecret == secret {
		t.Fatalf("ping hits %d", len(hits))
	}
	if body = verifyWebhook(t, hits[0], newSecret); body["type"] != "plugin.ping" || body["id"] != ping["id"] || body["project"] != nil || body["issue"] != nil {
		t.Fatalf("ping %s", hits[0].body)
	}
	deliveries, _ := issueRequest(t, owner, 200, "GET", installPath+"/deliveries", nil, "", "")
	items := deliveries["items"].([]any)
	if first := items[0].(map[string]any); first["id"] != ping["id"] || first["status"] != "delivered" || first["body"] != nil || len(items) < 10 {
		t.Fatalf("deliveries %v", deliveries)
	}
	issueRequest(t, member, 403, "GET", installPath+"/deliveries", nil, "", "")

	// Links: ids only, on the endpoint's origin, for readers of the issue in a granted project.
	links, _ := issueRequest(t, member, 200, "GET", otherIssuePath+"/plugin-links", nil, "", "")
	if len(links["items"].([]any)) != 0 {
		t.Fatalf("ungranted project links %v", links)
	}
	issueRequest(t, member, 404, "GET", grantedIssuePath+"/plugin-links", nil, "", "")
	links, _ = issueRequest(t, owner, 200, "GET", grantedIssuePath+"/plugin-links", nil, "", "")
	link := links["items"].([]any)[0].(map[string]any)
	if link["url"] != recv.URL+"/o/"+leafID(workspace)+"/p/"+leafID(granted)+"/i/"+grantedIssueID || link["label"] != "Open" || link["pluginName"] != "Test plugin" {
		t.Fatalf("link %v", link)
	}

	// Disable: the token stops at once and nothing is delivered; enable resumes both.
	createGraphIssue(t, owner, workspace, granted, "Pending-while-disabled", nil)
	pending := lastDelivery(t, d)
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"enabled": false}, tag.Header.Get("ETag"), "")
	issueRequest(t, bot, 401, "GET", plugins+"/self", nil, "", "")
	createGraphIssue(t, owner, workspace, granted, "While-disabled", nil)
	issueRequest(t, owner, 409, "POST", installPath+"/ping", nil, "", "")
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 0 || lastDelivery(t, d) != pending {
		t.Fatal("delivered while disabled")
	}
	if status, _, _ := deliveryRow(t, d, pending); status != "skipped" {
		t.Fatalf("pending while disabled: %s", status)
	}
	if links, _ = issueRequest(t, owner, 200, "GET", grantedIssuePath+"/plugin-links", nil, "", ""); len(links["items"].([]any)) != 0 {
		t.Fatal("disabled plugin links")
	}
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"enabled": true}, tag.Header.Get("ETag"), "")
	issueRequest(t, bot, 200, "GET", plugins+"/self", nil, "", "")

	// A delivery whose preparation fails on its last attempt is marked failed (F8).
	if _, err := d.Owner.Exec(t.Context(), `UPDATE plugin_installs SET secret = '\x00'::bytea WHERE id = $1`, inst["id"]); err != nil {
		t.Fatal(err)
	}
	broken, _ := issueRequest(t, owner, 202, "POST", installPath+"/ping", nil, "", "")
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 0 {
		t.Fatal("sent without a secret")
	}
	if status, _, _ := deliveryRow(t, d, broken["id"].(string)); status != "failed" {
		t.Fatalf("broken delivery: %s", status)
	}
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 200, "POST", installPath+"/rotate-secret", nil, tag.Header.Get("ETag"), "")

	// Keep the last 100 deliveries.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO plugin_deliveries (workspace_id, install_id, event_type, event_id, occurred_at, status, attempts)
		SELECT $1, $2, 'plugin.ping', uuidv7(), now(), 'delivered', 1 FROM generate_series(1, 120)`, leafID(workspace), inst["id"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 202, "POST", installPath+"/ping", nil, "", "")
	deliverWebhooks(t, d, cfg)
	recv.take()
	if n := count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE install_id = $1`, inst["id"]); n != 100 {
		t.Fatalf("kept %d deliveries", n)
	}

	// Uninstall: token revoked, identity inactive, grants, secret and deliveries gone,
	// pending deliveries dropped.
	createGraphIssue(t, owner, workspace, granted, "Pending-at-uninstall", nil)
	_, tag = issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	issueRequest(t, owner, 412, "DELETE", installPath, nil, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", installPath, nil, tag.Header.Get("ETag"), "")
	issueRequest(t, bot, 401, "GET", plugins+"/self", nil, "", "")
	issueRequest(t, owner, 404, "GET", installPath, nil, "", "")
	deliverWebhooks(t, d, cfg)
	if hits = recv.take(); len(hits) != 0 {
		t.Fatal("delivered after uninstall")
	}
	if count(t, d, `SELECT count(*) FROM plugin_deliveries`) != 0 ||
		count(t, d, `SELECT count(*) FROM plugin_installs WHERE secret IS NULL AND config = '{}' AND uninstalled_at IS NOT NULL`) != 1 ||
		count(t, d, `SELECT count(*) FROM project_grants WHERE user_id = $1`, identity) != 0 ||
		count(t, d, `SELECT count(*) FROM users WHERE id = $1 AND status = 'disabled'`, identity) != 1 ||
		count(t, d, `SELECT count(*) FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL`, identity) != 0 {
		t.Fatal("uninstall left state behind")
	}
	// The tombstone stays in the database but is not listed (A10-12).
	identities, _ := issueRequest(t, owner, 200, "GET", workspace+"/service-identities", nil, "", "")
	for _, raw := range identities["items"].([]any) {
		if raw.(map[string]any)["id"] == identity {
			t.Fatalf("uninstalled plugin's identity listed: %v", raw)
		}
	}
	if list, _ := issueRequest(t, owner, 200, "GET", plugins, nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatal("uninstalled plugin listed")
	}
	reinstalled, _ := issueRequest(t, owner, 201, "POST", plugins, install, "", "")
	if reinstalled["install"].(map[string]any)["serviceIdentityId"] == identity {
		t.Fatal("identity reused")
	}

	// Audit of every change, without secrets.
	for action, want := range map[string]int{"plugin.installed": 2, "plugin.updated": 2, "plugin.disabled": 1, "plugin.enabled": 1,
		"plugin.secret_rotated": 2, "plugin.uninstalled": 1} {
		if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = $1 AND strpos(details::text, 'schoty_') = 0`, action); n != want {
			t.Errorf("%s: %d audit rows, want %d", action, n, want)
		}
	}
}

func fmtJSON(v any) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}

// Without the instance master key no secret can be sealed, so installs are refused.
func TestPluginsNeedMasterKey(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	manifest := testManifest(recv.URL+"/hook", []string{"issues:read"}, nil)
	for path, body := range map[string]fieldObject{"/plugins/review": {"manifest": manifest},
		"/plugins": {"manifest": manifest, "scopes": []string{"issues:read"}, "events": []string{}, "projects": []string{}, "grant": "viewer"}} {
		if out, _ := issueRequest(t, owner, 409, "POST", workspace+path, body, "", ""); out["code"] != "plugins_unavailable" {
			t.Fatalf("%s: %v", path, out)
		}
	}
}

// A manifest without events installs (it may subscribe to none, ADR 0053) instead of a 500.
func TestPluginInstallWithoutEvents(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Plugins: pluginConfig(recv, "127.0.0.1")})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": testManifest(recv.URL+"/hook", []string{"issues:read"}, nil),
		"scopes": []string{"issues:read"}, "events": []string{}, "projects": []string{leafID(eng)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}, "", "")
	got, _ := issueRequest(t, owner, 200, "GET", workspace+"/plugins/"+created["install"].(map[string]any)["id"].(string), nil, "", "")
	if events, ok := got["events"].([]any); !ok || len(events) != 0 {
		t.Fatalf("events: %v", got["events"])
	}
}

// Each webhook job uses one pooled connection (V6-7 F1): with a pool of 4 and a due
// delivery for each of 4 installs, every delivery completes promptly instead of every job
// holding a connection for its lock while it waits for another.
func TestPluginWebhooksSmallPool(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "127.0.0.1")
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Plugins: cfg})
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	for i := range 4 {
		manifest := testManifest(recv.URL+"/hook", []string{"issues:read"}, []string{"issue.created"})
		manifest["id"] = "dev.schoty.pool" + strconv.Itoa(i)
		issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": manifest, "scopes": []string{"issues:read"},
			"events": []string{"issue.created"}, "projects": []string{leafID(project)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}, "", "")
	}
	createGraphIssue(t, owner, workspace, project, "Fan-out", nil)
	if n := count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE status = 'pending'`); n != 4 {
		t.Fatalf("%d pending deliveries", n)
	}
	small := d.App.Config().Copy()
	small.MaxConns = 4
	pool, err := pgxpool.NewWithConfig(t.Context(), small)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := outbox.NewQueue(pool, slog.New(slog.DiscardHandler), func(rc *river.Config) {
		jobs := tenancy.New(pool)
		jobs.EnablePlugins(*cfg)
		jobs.RegisterPlugins(rc)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = queue.Stop(context.WithoutCancel(t.Context())) }()
	deadline := time.Now().Add(10 * time.Second)
	for count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE status = 'delivered'`) != 4 {
		if time.Now().After(deadline) {
			t.Fatalf("deliveries not done within 10 s with a pool of 4: %d delivered", count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE status = 'delivered'`))
		}
		time.Sleep(20 * time.Millisecond)
	}
	if hits := recv.take(); len(hits) != 4 {
		t.Fatalf("%d webhooks", len(hits))
	}
}

// Webhook backlog limits (V6-7 F2): no delivery for an event the install's own identity
// caused; beyond 1,000 unfinished deliveries an install's events are recorded dropped
// with reason backlog_full, without a job, and audited at most once an hour.
func TestPluginWebhookBacklog(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "127.0.0.1")
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Plugins: cfg})
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	scopes := []string{"issues:read", "issues:write"}
	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": testManifest(recv.URL+"/hook", scopes, []string{"issue.created"}),
		"scopes": scopes, "events": []string{"issue.created"}, "projects": []string{leafID(project)}, "grant": "contributor",
		"config": fieldObject{"greeting": "hi"}}, "", "")
	install := created["install"].(map[string]any)["id"].(string)
	bot := &client{t: t, srv: owner.srv, bearer: created["token"].(string)}
	deliveries := func(status string) int {
		return count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE install_id = $1 AND status = $2`, install, status)
	}

	if code, out, _ := bot.do("POST", workspace+"/issues", mustJSON(t, fieldObject{"projectId": leafID(project), "title": "By the plugin"}), map[string]string{"Idempotency-Key": "plugin-own-issue"}); code != 201 {
		t.Fatalf("plugin issue: %d %v", code, out)
	}
	if n := count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE install_id = $1`, install); n != 0 {
		t.Fatalf("%d deliveries for the plugin's own issue", n)
	}
	createGraphIssue(t, owner, workspace, project, "By-a-person", nil)
	if deliveries("pending") != 1 {
		t.Fatal("no delivery for a person's issue")
	}

	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO plugin_deliveries (workspace_id, install_id, event_type, event_id, occurred_at, status)
		SELECT $1, $2, 'issue.created', uuidv7(), now(), 'retrying' FROM generate_series(1, 999)`, leafID(workspace), install); err != nil {
		t.Fatal(err)
	}
	jobs := `SELECT count(*) FROM river_job WHERE kind = 'schoty_plugin_webhook'`
	before := count(t, d, jobs)
	createGraphIssue(t, owner, workspace, project, "Over-the-limit", nil)
	createGraphIssue(t, owner, workspace, project, "Still-over", nil)
	if deliveries("dropped") != 2 || count(t, d, `SELECT count(*) FROM plugin_deliveries WHERE install_id = $1 AND drop_reason = 'backlog_full'`, install) != 2 ||
		count(t, d, jobs) != before {
		t.Fatalf("over the limit: %d dropped, %d jobs (was %d)", deliveries("dropped"), count(t, d, jobs), before)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'plugin.deliveries_dropped' AND target_id = $1
		AND actor_user_id IS NULL AND details = '{"limit": 1000, "reason": "backlog_full"}'`, install); n != 1 {
		t.Fatalf("%d audit entries", n)
	}
	list, _ := issueRequest(t, owner, 200, "GET", workspace+"/plugins/"+install+"/deliveries", nil, "", "")
	if first := list["items"].([]any)[0].(map[string]any); first["status"] != "dropped" || first["dropReason"] != "backlog_full" || first["attempts"] != float64(0) {
		t.Fatalf("dropped delivery %v", first)
	}
	// Below the limit again: queued normally.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE plugin_deliveries SET status = 'failed' WHERE install_id = $1 AND status = 'retrying'`, install); err != nil {
		t.Fatal(err)
	}
	createGraphIssue(t, owner, workspace, project, "Room-again", nil)
	if deliveries("pending") != 2 || count(t, d, jobs) != before+1 {
		t.Fatalf("after the backlog cleared: %d pending", deliveries("pending"))
	}
}

// A plugin installed for an earlier API version cannot be enabled again (ADR 0083, ADR 0182): it calls an API
// path that is gone, and must be installed again with an apiVersion 4 manifest.
func TestPluginBuiltForAnEarlierAPICannotBeEnabled(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Plugins: pluginConfig(recv, "127.0.0.1")})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": testManifest(recv.URL+"/hook", []string{"issues:read"}, nil),
		"scopes": []string{"issues:read"}, "events": []string{}, "projects": []string{leafID(eng)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}, "", "")
	id := created["install"].(map[string]any)["id"].(string)
	installPath := workspace + "/plugins/" + id
	_, res := issueRequest(t, owner, 200, "GET", installPath, nil, "", "")
	_, res = issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"enabled": false}, res.Header.Get("ETag"), "")
	for _, version := range []string{"1", "2"} {
		if _, err := d.Owner.Exec(t.Context(), `UPDATE plugin_installs SET manifest = jsonb_set(manifest, '{apiVersion}', $2::jsonb) WHERE id = $1`, id, version); err != nil {
			t.Fatal(err)
		}
		if out, _ := issueRequest(t, owner, 409, "PATCH", installPath, fieldObject{"enabled": true}, res.Header.Get("ETag"), ""); out["code"] != "plugin_outdated" {
			t.Fatalf("enable an apiVersion %s plugin: %v", version, out)
		}
	}
	issueRequest(t, owner, 200, "PATCH", installPath, fieldObject{"config": fieldObject{"greeting": "hello"}}, res.Header.Get("ETag"), "")
}
