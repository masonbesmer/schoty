//go:build integration

package httpserver_test

import (
	"slices"
	"strings"
	"testing"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
	"schoty/internal/tenancy"

	"github.com/jackc/pgx/v5"
)

func slugOf(t *testing.T, c *client, workspace string) string {
	t.Helper()
	got, _ := workspaceRequest(t, c, 200, "GET", workspace, nil, nil)
	return got["slug"].(string)
}

// ADR 0181 (QA P24-006): purging an imported workspace removes the disabled accounts the import made, and only
// those: not while another copy stands, not one somebody took into use, not one with access elsewhere, and never
// an ordinary account, disabled or not.
func TestPurgeImportPlaceholders(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, other, _ := bootServer(t, httpserver.Deps{Attachments: storage})
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	leaver, leaverID := registerWorkspaceMember(t, owner, workspace, "leaver@example.com", "admin")
	issue, path := createGraphIssue(t, leaver, workspace, project, "Orphan", nil)
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/members/"+leaverID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	for _, name := range []string{"unused", "activated", "elsewhere", "disabled"} {
		registerWorkspaceMember(t, owner, workspace, name+"@example.com", "member")
	}
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Import bot"}, "", "")
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO project_grants (workspace_id, project_id, user_id, role) SELECT workspace_id, id, $2, 'contributor' FROM projects WHERE id = $1`,
		leafID(project), bot["id"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"assigneeIds": []any{bot["id"]}}, `"`+jsonNumber(issue["version"])+`"`, "")
	code, archive := rawRequest(t, owner, "GET", workspace+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("export: %d", code)
	}
	// As on another server: nobody but the owner has the archive's addresses. "disabled" is a person's account an
	// administrator here disabled, which no import made.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET email = 'moved-' || email, email_normalized = 'moved-' || email_normalized
		WHERE kind = 'service' OR email_normalized IN ('unused@example.com', 'activated@example.com', 'elsewhere@example.com')`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET status = 'disabled' WHERE email_normalized = 'disabled@example.com'`); err != nil {
		t.Fatal(err)
	}
	accounts := func() []string {
		t.Helper()
		rows, err := d.Owner.Query(t.Context(), `SELECT CASE WHEN email LIKE 'former-%' THEN display_name ELSE email END FROM users ORDER BY 1`)
		if err != nil {
			t.Fatal(err)
		}
		names, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		return names
	}
	before := accounts()
	var copies []string
	for _, slug := range []string{"copy-one", "copy-two"} {
		code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug="+slug+"&name="+slug, "application/zip", archive)
		if code != 201 {
			t.Fatalf("import: %d %s", code, body)
		}
		var result struct {
			Workspace struct{ ID string }
			Skipped   map[string]int `json:"skippedRows"`
			Matched   []struct {
				Email  string
				Active bool
			} `json:"matchedAccounts"`
		}
		mustDecode(t, body, &result)
		if result.Skipped["workspace_memberships"] != 1 || result.Skipped["project_grants"] != 1 || result.Skipped["issue_assignees"] != 1 {
			t.Fatalf("rows of the service identity: %s", body)
		}
		for _, account := range result.Matched {
			if account.Active != (account.Email == "owner@example.com") {
				t.Fatalf("active accounts: %s", body)
			}
		}
		if strings.Contains(string(body), "import.invalid") {
			t.Fatalf("a former member's account is listed as a match: %s", body)
		}
		copies = append(copies, result.Workspace.ID)
	}
	made := []string{"unused@example.com", "activated@example.com", "elsewhere@example.com", "Import bot", "Invitee"}
	if got := accounts(); len(got) != len(before)+len(made) {
		t.Fatalf("accounts after the imports: %v, before %v", got, before)
	}
	var activated, elsewhere string
	for email, id := range map[string]*string{"activated@example.com": &activated, "elsewhere@example.com": &elsewhere} {
		if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM users WHERE email = $1`, email).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	workspaceRequest(t, owner, 204, "PATCH", "/api/v4/admin/users/"+activated, map[string]string{"status": "active"}, sameOrigin)
	workspaceRequest(t, owner, 204, "PATCH", "/api/v4/admin/users/"+activated, map[string]string{"status": "disabled"}, sameOrigin)
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, leafID(other), elsewhere); err != nil {
		t.Fatal(err)
	}

	purge := func(id string, wantRemoved string) {
		t.Helper()
		workspaceRequest(t, owner, 204, "DELETE", "/api/v4/workspaces/"+id, nil, sameOrigin)
		workspaceRequest(t, owner, 204, "POST", "/api/v4/admin/workspaces/"+id+"/purge", nil, sameOrigin)
		var removed string
		if err := d.Owner.QueryRow(t.Context(), `SELECT details->>'placeholderAccounts' FROM audit_events WHERE action = 'workspace.purged' AND target_id = $1`, id).Scan(&removed); err != nil || removed != wantRemoved {
			t.Fatalf("purge audit: %q %v, want %s", removed, err, wantRemoved)
		}
	}
	purge(copies[0], "0")
	if got := accounts(); len(got) != len(before)+len(made) {
		t.Fatalf("accounts while a copy stands: %v", got)
	}
	purge(copies[1], "3")
	want := append(slices.Clone(before), "activated@example.com", "elsewhere@example.com")
	slices.Sort(want)
	got := accounts()
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("accounts after the purge:\n%v\nwant\n%v", got, want)
	}

	// A purge removes at most 100; the periodic cleanup removes the rest and leaves a record.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO users (id, webauthn_handle, email, email_normalized, display_name, status, import_workspaces)
		SELECT gen_random_uuid(), sha256(n::text::bytea), n || '@left.example', n || '@left.example', 'Left ' || n, 'disabled', ARRAY[gen_random_uuid()] FROM generate_series(1, 130) n`); err != nil {
		t.Fatal(err)
	}
	service := tenancy.New(d.App)
	for _, want := range []int32{100, 30, 0} {
		if removed, err := service.RemoveImportPlaceholders(t.Context()); err != nil || removed != want {
			t.Fatalf("cleanup removed %d %v, want %d", removed, err, want)
		}
	}
	got = accounts()
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("accounts after the cleanup: %v", got)
	}
	var records int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action = 'import_accounts.removed' AND workspace_id IS NULL`).Scan(&records); err != nil || records != 2 {
		t.Fatalf("cleanup records: %d %v", records, err)
	}
}
