//go:build integration

package httpserver_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/backup"
	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
	"schoty/internal/tenancy"
)

func backupAdminRequest(t *testing.T, c *client, want int, method, path, body string) map[string]any {
	t.Helper()
	hdr := map[string]string{}
	if method != "GET" {
		hdr = sameOrigin
	}
	code, out, _ := c.do(method, "/api/v4/admin/backups"+path, body, hdr)
	if code != want {
		t.Fatalf("%s %s: got %d want %d: %v", method, path, code, want, out)
	}
	return out
}

func TestBackupAdministration(t *testing.T) {
	t.Parallel()
	files := t.TempDir()
	storage, err := attachment.Open(files, 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	target := t.TempDir()
	store, err := backup.OpenStore(backup.StoreConfig{Target: target})
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	clock := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC) // archive names must differ
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	adm := &backup.Admin{Target: target, Now: func() time.Time { return now },
		Defaults: backup.Settings{Enabled: false, Time: "02:00", KeepDaily: 7, KeepWeekly: 4}}
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Attachments: storage, Backups: adm, MetricsToken: token})
	adm.Pool = d.App
	adm.Job = &backup.Job{Source: backup.Source{Owner: d.Owner, AttachmentRoot: files, MasterKey: make([]byte, 32), AppVersion: "test"},
		Store: store, KeepDaily: 7, KeepWeekly: 4, Log: log, Now: func() time.Time { clock = clock.Add(time.Minute); return clock }}
	sched := &backup.Scheduler{Admin: adm}

	// Authorization: signed-out 401, workspace owner without instance admin 403.
	anon := &client{t: t, srv: owner.srv}
	backupAdminRequest(t, anon, 401, "GET", "", "")
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.com", "admin")
	backupAdminRequest(t, member, 403, "GET", "", "")
	backupAdminRequest(t, member, 403, "POST", "/runs", "")
	backupAdminRequest(t, member, 403, "PUT", "/settings", `{"enabled":true,"time":"03:00","keepDaily":7,"keepWeekly":4}`)

	st := backupAdminRequest(t, owner, 200, "GET", "", "")
	if st["available"] != true || st["settingsSource"] != "configuration" || st["nextRunAt"] != nil || len(st["runs"].([]any)) != 0 {
		t.Fatalf("initial status: %v", st)
	}

	// Validation, then settings stored with an audit record.
	backupAdminRequest(t, owner, 422, "PUT", "/settings", `{"enabled":true,"time":"24:00","keepDaily":7,"keepWeekly":4}`)
	backupAdminRequest(t, owner, 422, "PUT", "/settings", `{"enabled":true,"time":"03:00","keepDaily":0,"keepWeekly":4}`)
	st = backupAdminRequest(t, owner, 200, "PUT", "/settings", `{"enabled":true,"time":"09:30","keepDaily":3,"keepWeekly":2}`)
	if st["settingsSource"] != "admin" || st["nextRunAt"] != "2026-12-02T09:30:00Z" {
		t.Fatalf("after settings: %v", st)
	}
	var audits int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action = 'backup.settings_changed'`).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("settings audit: %d %v", audits, err)
	}

	// Manual run: queued once, conflicts while active, then completes on a tick.
	run := backupAdminRequest(t, owner, 202, "POST", "/runs", "")
	if run["state"] != "queued" || run["trigger"] != "manual" {
		t.Fatalf("queued run: %v", run)
	}
	backupAdminRequest(t, owner, 409, "POST", "/runs", "")
	if err := sched.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	st = backupAdminRequest(t, owner, 200, "GET", "", "")
	runs := st["runs"].([]any)
	first := runs[len(runs)-1].(map[string]any)
	if first["id"] != run["id"] || first["state"] != "succeeded" || first["archive"] == nil || first["tables"].(float64) < 50 {
		t.Fatalf("manual run result: %v", first)
	}
	if st["lastSuccess"].(map[string]any)["id"] != run["id"] {
		t.Fatalf("last success: %v", st["lastSuccess"])
	}

	// The 09:30 slot today is past: the next tick runs it, and the slot is then done.
	if err := sched.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := sched.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	var scheduled int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM backup_runs WHERE trigger = 'scheduled' AND state = 'succeeded'`).Scan(&scheduled); err != nil || scheduled != 1 {
		t.Fatalf("scheduled runs: %d %v", scheduled, err)
	}
	names, err := store.List(t.Context())
	if err != nil || len(names) == 0 {
		t.Fatalf("archives in target: %v %v", names, err)
	}

	// A running row whose heartbeat stopped (server killed) is closed as interrupted,
	// which frees the slot for a new run.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO backup_runs (trigger, state, started_at, heartbeat_at)
		VALUES ('manual', 'running', now() - interval '1 hour', now() - interval '10 minutes')`); err != nil {
		t.Fatal(err)
	}
	backupAdminRequest(t, owner, 409, "POST", "/runs", "")
	if err := sched.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	var interrupted int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM backup_runs WHERE state = 'interrupted'`).Scan(&interrupted); err != nil || interrupted != 1 {
		t.Fatalf("interrupted runs: %d %v", interrupted, err)
	}
	backupAdminRequest(t, owner, 202, "POST", "/runs", "")

	// Metrics report backup, job, and storage state.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO river_job (args, kind, max_attempts, queue, state, scheduled_at)
		VALUES ('{}', 'schoty_metrics_probe', 1, 'unserved', 'available', now() - interval '5 seconds')`); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("GET", owner.srv.URL+"/metrics", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := owner.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	for _, want := range []string{"schoty_backup_last_success_timestamp_seconds ", "schoty_backup_last_run_failed 1", "schoty_attachment_bytes 0",
		"schoty_attachment_quota_bytes 8.388608e+06", "schoty_realtime_clients 0",
		`schoty_jobs{kind="schoty_metrics_probe",state="available"} 1`, `schoty_jobs_oldest_wait_seconds{kind="schoty_metrics_probe"} `} {
		if !strings.Contains(string(body), want) {
			t.Errorf("metrics missing %q", want)
		}
	}

	// Without a backup engine, enabling the schedule and manual runs are refused.
	adm.Job, adm.Reason = nil, "No backup target is configured (SCHOTY_BACKUP_TARGET)."
	st = backupAdminRequest(t, owner, 200, "GET", "", "")
	if st["available"] != false || st["unavailableReason"] == nil {
		t.Fatalf("unavailable status: %v", st)
	}
	if out := backupAdminRequest(t, owner, 409, "PUT", "/settings", `{"enabled":true,"time":"09:30","keepDaily":3,"keepWeekly":2}`); out["code"] != "backups_unavailable" {
		t.Fatalf("unavailable problem: %v", out)
	}
	backupAdminRequest(t, owner, 409, "POST", "/runs", "")
	backupAdminRequest(t, owner, 200, "PUT", "/settings", `{"enabled":false,"time":"09:30","keepDaily":3,"keepWeekly":2}`)

	// A configured worker that is not running is named as the cause (A13-7).
	adm.Reason, adm.Worker = "", true
	if out := backupAdminRequest(t, owner, 409, "POST", "/runs", ""); out["code"] != "backups_unavailable" ||
		!strings.HasPrefix(out["title"].(string), "The backup worker is not running.") {
		t.Fatalf("worker down problem: %v", out)
	}
}

// A backup's own run is active in its snapshot; after restore it must not block new runs,
// and GitHub connections stay paused until an administrator resumes them. Plugin installs
// are disabled with their pending deliveries and jobs dropped, and publications revoked
// (V6-7 F3). Automation rules are disabled, pending email dropped and outbound jobs
// deleted (V9 FS-2).
func TestRestoreClosesActiveBackupRuns(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	// A plugin with a pending delivery and a live publication, through a server that
	// allows both on the same database.
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: f.d.App, Version: "t",
		Identity: identity.New(f.d.App), Sec: httpserver.Security{BaseURL: mustURL(origin)}, PublicBoards: true,
		Plugins: &tenancy.PluginConfig{MasterKey: pluginMasterKey, HTTP: http.DefaultClient}}))
	t.Cleanup(srv.Close)
	owner := &client{t: t, srv: srv, cookie: f.owner.cookie}
	workspace := f.issuePath[:strings.Index(f.issuePath, "/issues/")]
	issue, _ := issueRequest(t, owner, 200, "GET", f.issuePath, nil, "", "")
	project := workspace + "/projects/" + issue["projectId"].(string)
	issueRequest(t, owner, 201, "POST", workspace+"/plugins", fieldObject{"manifest": testManifest("https://hooks.example.com/hook", []string{"issues:read"}, []string{"issue.created"}),
		"scopes": []string{"issues:read"}, "events": []string{"issue.created"}, "projects": []string{issue["projectId"].(string)}, "grant": "viewer",
		"config": fieldObject{"greeting": "hi"}}, "", "")
	createGraphIssue(t, owner, workspace, project, "Queued-webhook", nil)
	workspaceRequest(t, owner, 200, "PATCH", workspace, map[string]string{"name": "Workspace", "publicBoards": "admins"}, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	issueRequest(t, owner, 201, "POST", project+"/publications", fieldObject{"name": "Shared", "layout": "list", "fields": []string{},
		"issueIds": []string{issue["id"].(string)}}, "", "")
	for _, check := range []string{`SELECT count(*) FROM plugin_deliveries WHERE status = 'pending'`, `SELECT count(*) FROM river_job WHERE kind = 'schoty_plugin_webhook'`,
		`SELECT count(*) FROM plugin_installs WHERE enabled`, `SELECT count(*) FROM publications WHERE active`} {
		if n := count(t, f.d, check); n != 1 {
			t.Fatalf("fixture %s: %d", check, n)
		}
	}
	if _, err := f.d.Owner.Exec(t.Context(), `INSERT INTO backup_runs (trigger, state, started_at, heartbeat_at) VALUES ('manual', 'running', now(), now())`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.d.Owner.Exec(t.Context(), `INSERT INTO git_connections (workspace_id, name, kind, base_url, credential, webhook_secret, created_by)
		SELECT o.id, 'GitHub', 'pat', 'https://api.github.com', '\x00', '\x00', u.id FROM workspaces o, users u LIMIT 1`); err != nil {
		t.Fatal(err)
	}
	// An active recurrence, which would catch up and notify after a restore.
	tpl, _ := issueRequest(t, owner, 201, "POST", project+"/templates", map[string]any{"name": "Weekly", "type": "task", "title": "Weekly review"}, "", "")
	issueRequest(t, owner, 201, "POST", project+"/recurrences", map[string]any{"templateId": tpl["id"], "frequency": "weekly",
		"startDate": "2026-01-05", "time": "09:00", "timeZone": "UTC"}, "", "")
	// An enabled automation rule with a queued run, a notification with pending email and
	// queued jobs that would send outward, plus one internal job that must survive (FS-2).
	for _, stmt := range []string{
		`INSERT INTO automation_rules (workspace_id, id, project_id, name, draft, published_version, trigger_type, enabled, owner_id, next_run_at)
			SELECT workspace_id, '00000000-0000-7000-8000-00000000a001', project_id, 'Nightly', '{}', 1, 'schedule', true,
			(SELECT id FROM users WHERE email = 'owner@example.com'), now() FROM issues WHERE id = $1`,
		`INSERT INTO automation_rule_versions (workspace_id, rule_id, number, definition, published_by)
			SELECT workspace_id, id, 1, '{}', owner_id FROM automation_rules`,
		`INSERT INTO automation_runs (workspace_id, rule_id, rule_version, trigger_key, trigger_type, issue_id)
			SELECT workspace_id, id, 1, 'restore-drill', 'schedule', $1 FROM automation_rules`,
		`INSERT INTO notifications (workspace_id, recipient_id, kind, issue_id, actor_id, cause, in_app, email_state)
			SELECT i.workspace_id, p.user_id, 'assigned', i.id, r.owner_id, 'restore-drill', true, 'pending' FROM issues i, plugin_installs p, automation_rules r WHERE i.id = $1`,
		`INSERT INTO river_job (kind, args, max_attempts, queue) SELECT k, '{}', 1, 'default' FROM unnest(ARRAY['schoty_automation_run',
			'schoty_automation_schedule', 'schoty_notification_email', 'schoty_push_notification', 'schoty_push_live_activity', 'schoty_recurrence']) k`,
	} {
		var args []any
		if strings.Contains(stmt, "$1") {
			args = append(args, issue["id"])
		}
		if _, err := f.d.Owner.Exec(t.Context(), stmt, args...); err != nil {
			t.Fatal(err)
		}
	}
	archive, _ := createArchive(t, f.source())
	target := dbtest.Empty(t)
	if _, err := backup.Restore(t.Context(), opener(archive), backup.Target{Owner: target, AppRole: "schoty_app",
		AttachmentRoot: filepath.Join(t.TempDir(), "attachments"), MasterKey: f.masterKey}); err != nil {
		t.Fatal(err)
	}
	var state, msg string
	if err := target.QueryRow(t.Context(), `SELECT state, error FROM backup_runs`).Scan(&state, &msg); err != nil || state != "interrupted" || msg == "" {
		t.Fatalf("restored run: %q %q %v", state, msg, err)
	}
	var paused bool
	if err := target.QueryRow(t.Context(), `SELECT paused FROM git_connections`).Scan(&paused); err != nil || !paused {
		t.Fatalf("restored GitHub connection must be paused: %v %v", paused, err)
	}
	for check, want := range map[string]int{
		`SELECT count(*) FROM plugin_installs WHERE NOT enabled AND version = 2`:                                                         1,
		`SELECT count(*) FROM users u JOIN plugin_installs p ON p.user_id = u.id WHERE u.status = 'disabled'`:                            1,
		`SELECT count(*) FROM plugin_deliveries WHERE status IN ('pending', 'retrying')`:                                                 0,
		`SELECT count(*) FROM plugin_deliveries WHERE status = 'dropped'`:                                                                1,
		`SELECT count(*) FROM river_job WHERE kind = 'schoty_plugin_webhook'`:                                                            0,
		`SELECT count(*) FROM publications WHERE NOT active AND version = 2 AND deleted_at IS NULL`:                                      1,
		`SELECT count(*) FROM automation_rules WHERE NOT enabled AND disabled_reason = 'manual' AND next_run_at IS NULL AND version = 2`: 1,
		`SELECT count(*) FROM recurrence_rules WHERE state = 'paused' AND pause_reason = 'manual' AND next_at IS NULL AND version = 2`:   1,
		`SELECT count(*) FROM recurrence_rules WHERE state = 'active'`:                                                                   0,
		`SELECT count(*) FROM automation_runs WHERE status = 'canceled' AND finished_at IS NOT NULL`:                                     1,
		`SELECT count(*) FROM notifications WHERE email_state = 'dropped'`:                                                               1,
		`SELECT count(*) FROM notifications WHERE email_state = 'pending'`:                                                               0,
		`SELECT count(*) FROM river_job WHERE kind IN ('schoty_automation_run', 'schoty_automation_schedule', 'schoty_notification_email',
			'schoty_push_notification', 'schoty_push_live_activity')`: 0,
		`SELECT count(*) FROM river_job WHERE kind = 'schoty_recurrence'`: 1,
	} {
		var n int
		if err := target.QueryRow(t.Context(), check).Scan(&n); err != nil || n != want {
			t.Errorf("after restore %s: %d, want %d (%v)", check, n, want, err)
		}
	}
}

// rewriteManifest edits the manifest of an unencrypted archive and re-packs it.
func rewriteManifest(t *testing.T, archive []byte, edit func(map[string]any)) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(zr)
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	tw := tar.NewWriter(zw)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		} else if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(tr)
		if hdr.Name == "manifest.json" {
			var m map[string]any
			_ = json.Unmarshal(body, &m)
			edit(m)
			body, _ = json.Marshal(m)
			hdr.Size = int64(len(body))
		}
		_ = tw.WriteHeader(hdr)
		_, _ = tw.Write(body)
	}
	_ = tw.Close()
	_ = zw.Close()
	return out.Bytes()
}

// The manifest is authenticated with the master key: a modified manifest is rejected,
// and an archive without the MAC restores only when explicitly allowed.
func TestRestoreChecksManifestAuthentication(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	archive, _ := createArchive(t, f.source())
	restore := func(b []byte, allow bool) error {
		_, err := backup.Restore(t.Context(), opener(b), backup.Target{Owner: dbtest.Empty(t), AppRole: "schoty_app",
			AttachmentRoot: filepath.Join(t.TempDir(), "attachments"), MasterKey: f.masterKey, AllowUnauthenticated: allow})
		return err
	}
	forged := rewriteManifest(t, archive, func(m map[string]any) { m["app_version"] = "forged" })
	if err := restore(forged, true); !errors.Is(err, backup.ErrCorrupt) {
		t.Fatalf("modified manifest: %v", err)
	}
	stripped := rewriteManifest(t, archive, func(m map[string]any) { delete(m, "manifest_mac") })
	if err := restore(stripped, false); !errors.Is(err, backup.ErrUnauthenticated) {
		t.Fatalf("unauthenticated archive without the flag: %v", err)
	}
	if err := restore(stripped, true); err != nil {
		t.Fatalf("unauthenticated archive with the flag: %v", err)
	}
	if err := restore(archive, false); err != nil {
		t.Fatalf("authenticated archive: %v", err)
	}
}
