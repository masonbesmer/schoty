//go:build integration

package httpserver_test

import (
	"bufio"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestWorkspaceExport(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	owner := f.owner
	workspaces, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	var a, b string
	for _, item := range workspaces["items"].([]any) {
		workspace := item.(map[string]any)
		if strings.HasPrefix(f.issuePath, "/api/v4/workspaces/"+workspace["id"].(string)) {
			a = "/api/v4/workspaces/" + workspace["id"].(string)
		} else {
			b = "/api/v4/workspaces/" + workspace["id"].(string)
		}
	}
	issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Private plan", "scope": "personal", "query": fieldObject{}}, "", "pv")
	issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Shared board", "scope": "workspace", "query": fieldObject{}}, "", "sv")
	// Data in the other workspace must not appear in A's export.
	projectB := createProjectFixture(t, owner, b, "other", "OTH", "Other")
	createGraphIssue(t, owner, b, projectB, "SecretInWorkspaceB", nil)

	member, _ := registerWorkspaceMember(t, owner, a, "reader@example.com", "member")
	if code, _, _ := member.do("GET", a+"/export", "", nil); code != 403 {
		t.Fatalf("member export: %d", code)
	}
	if code, _, _ := member.do("GET", b+"/export", "", nil); code != 404 {
		t.Fatalf("non-member export: %d", code)
	}

	req, _ := http.NewRequest("GET", owner.srv.URL+a+"/export", nil)
	req.Header.Set("Cookie", owner.cookie)
	resp, err := owner.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "application/x-ndjson" ||
		!strings.HasPrefix(resp.Header.Get("Content-Disposition"), `attachment; filename="schoty-`+slugOf(t, owner, a)+`-20`) {
		t.Fatalf("export response: %d %v", resp.StatusCode, resp.Header)
	}
	var lines []map[string]any
	var raw strings.Builder
	scan := bufio.NewScanner(resp.Body)
	scan.Buffer(make([]byte, 1<<20), 1<<24)
	for scan.Scan() {
		raw.Write(scan.Bytes())
		raw.WriteByte('\n')
		var line map[string]any
		if err := json.Unmarshal(scan.Bytes(), &line); err != nil {
			t.Fatalf("line is not JSON: %s", scan.Text())
		}
		lines = append(lines, line)
	}
	if err := scan.Err(); err != nil {
		t.Fatal(err)
	}
	header, footer := lines[0], lines[len(lines)-1]
	if header["kind"] != "header" || header["format"] != "schoty-workspace-export" || header["version"] != 2.0 || footer["kind"] != "footer" {
		t.Fatalf("framing: %v ... %v", header, footer)
	}
	rows := map[string][]map[string]any{}
	for _, l := range lines[1 : len(lines)-1] {
		rows[l["table"].(string)] = append(rows[l["table"].(string)], l["row"].(map[string]any))
	}
	counts := footer["rows"].(map[string]any)
	for table, got := range rows {
		if counts[table] != float64(len(got)) {
			t.Errorf("footer count for %s: %v, streamed %d", table, counts[table], len(got))
		}
	}
	if len(rows["workspaces"]) != 1 || len(rows["issues"]) != 1 || len(rows["issue_comments"]) != 1 || len(rows["members"]) != 2 {
		t.Fatalf("row counts: workspaces %d issues %d comments %d members %d", len(rows["workspaces"]), len(rows["issues"]), len(rows["issue_comments"]), len(rows["members"]))
	}
	// Only the ready attachment is in the manifest, with its checksum and no bytes.
	if att := rows["issue_attachments"]; len(att) != 1 || att[0]["name"] != "kept.bin" || att[0]["sha256"] == nil || att[0]["byte_size"] != 300000.0 {
		t.Fatalf("attachment manifest: %v", att)
	}
	// Each project's default board (ADR 0083) and the shared board; never personal views.
	var shared []string
	for _, view := range rows["saved_views"] {
		if view["project_default"] != true {
			shared = append(shared, view["name"].(string))
		}
	}
	if !slices.Equal(shared, []string{"Shared board"}) || len(rows["saved_views"]) != 1+len(rows["projects"]) {
		t.Fatalf("saved views: %v", rows["saved_views"])
	}
	text := raw.String()
	for _, leak := range []string{"SecretInWorkspaceB", "Private plan", "token_hash", "password", "argon2", "secret_ciphertext"} {
		if strings.Contains(text, leak) {
			t.Errorf("export contains %q", leak)
		}
	}
	var audits int
	if err := f.d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action = 'workspace.exported'
		AND details @> '{"version": 2, "archive": false}'`).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("export audit: %d %v", audits, err)
	}

	// Quota usage counts ready, reserved, and not-yet-cleaned deleted attachments.
	usage, _ := workspaceRequest(t, owner, 200, "GET", a+"/usage", nil, nil)
	if usage["attachmentBytes"] != float64(300000+len("never sent")+len("removed later")) || usage["attachmentQuotaBytes"] != float64(8<<20) || usage["attachmentMaxFileBytes"] != float64(1<<20) {
		t.Fatalf("usage: %v", usage)
	}
	workspaceRequest(t, member, 403, "GET", a+"/usage", nil, nil)
	// Members cannot read usage, so the per-file limit is also on the public instance facts (ADR 0075).
	if instance, _ := workspaceRequest(t, member, 200, "GET", "/api/v4/instance", nil, nil); instance["attachmentMaxBytes"] != float64(1<<20) {
		t.Fatalf("instance attachment limit: %v", instance)
	}
}
