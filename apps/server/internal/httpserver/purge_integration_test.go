//go:build integration

package httpserver_test

import (
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/outbox"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
)

// ADR 0082: permanent purge of a deleted project and a deleted workspace, their rows and files.
func TestPurgeDeletedProjectAndWorkspace(t *testing.T) {
	f := seedBackupFixture(t)
	d, owner, ctx := f.d, f.owner, t.Context()
	workspace := f.issuePath[:strings.Index(f.issuePath, "/issues/")]
	workspaceID := strings.TrimPrefix(workspace, "/api/v2/workspaces/")
	var projectID string
	if err := d.Owner.QueryRow(ctx, `SELECT project_id FROM issues WHERE id = $1`, leafID(f.issuePath)).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	project := workspace + "/projects/" + projectID
	request := func(c *client, want int, method, path string) {
		t.Helper()
		if code, body, _ := c.do(method, path, "", sameOrigin); code != want {
			t.Fatalf("%s %s: %d, want %d (%v)", method, path, code, want, body["code"])
		}
	}
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		if err := d.Owner.QueryRow(ctx, query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// A link from another project's issue must not keep the purged issue alive.
	team := createTeamFixture(t, owner, workspace, "elsewhere", "Elsewhere")
	other := createProjectFixture(t, owner, workspace, team, "elsewhere", "ELS", "Elsewhere")
	_, otherIssue := createGraphIssue(t, owner, workspace, other, "Survivor", nil)
	issueRequest(t, owner, 201, "POST", otherIssue+"/relations", fieldObject{"issueId": leafID(f.issuePath), "kind": "relates"}, workspaceVersion(t, owner, otherIssue), "link")
	admin, _ := registerWorkspaceMember(t, owner, workspace, "workspace-admin@example.test", "admin")
	// A project budget goes; the project's AI spend stays in the workspace's.
	if _, err := d.Owner.Exec(ctx, `INSERT INTO ai_budgets (workspace_id, scope, scope_id, period, limit_tokens, currency, created_by)
		SELECT $1, 'project', $2, 'monthly', 100, 'USD', id FROM users LIMIT 1`, workspaceID, projectID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO ai_reservations (workspace_id, id, subject_kind, subject_id, project_id, currency, estimate_minor, estimate_tokens, status, settled_at)
		VALUES ($1, uuidv7(), 'model_invocation', uuidv7(), $2, 'USD', 5, 50, 'settled', now())`, workspaceID, projectID); err != nil {
		t.Fatal(err)
	}

	// A live project cannot be purged; a deleted one only by an owner or instance administrator.
	request(owner, 404, "POST", project+"/purge")
	request(owner, 204, "DELETE", project)
	request(admin, 403, "POST", project+"/purge")
	request(owner, 204, "POST", project+"/purge")
	request(owner, 404, "POST", project+"/purge")
	request(owner, 404, "POST", project+"/undelete")
	if items, _ := workspaceRequest(t, owner, 200, "GET", workspace+"/deleted-projects", nil, nil); len(items["items"].([]any)) != 0 {
		t.Fatalf("purged project still awaiting restore: %v", items)
	}
	if n := count(`SELECT count(*) FROM issues WHERE project_id = $1`, projectID) +
		count(`SELECT count(*) FROM issue_comments c JOIN issues i ON i.id = c.issue_id WHERE i.project_id = $1`, projectID) +
		count(`SELECT count(*) FROM issue_attachments WHERE issue_id = $1`, leafID(f.issuePath)) +
		count(`SELECT count(*) FROM issue_relations WHERE from_issue_id = $1 OR to_issue_id = $1`, leafID(f.issuePath)); n != 0 {
		t.Fatalf("%d rows of the purged project remain", n)
	}
	request(owner, 200, "GET", otherIssue)
	if count(`SELECT count(*) FROM ai_budgets WHERE scope_id = $1`, projectID) != 0 ||
		count(`SELECT count(*) FROM ai_reservations WHERE workspace_id = $1 AND project_id IS NULL AND estimate_tokens = 50`, workspaceID) != 1 {
		t.Fatal("project budget kept or project spend lost")
	}
	if n := count(`SELECT count(*) FROM projects WHERE id = $1 AND purged_at IS NOT NULL AND name = key`, projectID); n != 1 {
		t.Fatal("the project must stay as a scrubbed tombstone")
	}
	workspaceRequest(t, owner, 409, "POST", workspace+"/projects", map[string]string{"owningTeamId": team, "slug": "reuse", "key": "OPS", "name": "Reuse"}, sameOrigin)
	if n := count(`SELECT count(*) FROM audit_events WHERE action = 'project.purged' AND target_id = $1`, projectID); n != 1 {
		t.Fatal("project purge not audited")
	}

	// The files go once the job runs.
	storage, err := attachment.Open(f.files, 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	jobs, err := outbox.NewNotifyingQueue(d.App, slog.New(slog.DiscardHandler), func(uuid.UUID) {}, func(rc *river.Config) { storage.Register(d.App, rc) })
	if err != nil {
		t.Fatal(err)
	}
	if err := jobs.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = jobs.Stop(t.Context()) })
	workspaceFiles := filepath.Join(f.files, workspaceID)
	waitFor := func(what string, done func() bool) {
		t.Helper()
		for deadline := time.Now().Add(15 * time.Second); !done(); time.Sleep(100 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal(what)
			}
		}
	}
	waitFor("purged project's files remain", func() bool {
		blobs, _ := filepath.Glob(filepath.Join(workspaceFiles, "*.blob"))
		return len(blobs) == 0
	})

	// Workspaces: only an instance administrator purges, and only a deleted one.
	request(owner, 404, "POST", "/api/v2/admin/workspaces/"+workspaceID+"/purge")
	request(owner, 204, "DELETE", workspace)
	request(admin, 403, "POST", "/api/v2/admin/workspaces/"+workspaceID+"/purge")
	request(owner, 204, "POST", "/api/v2/admin/workspaces/"+workspaceID+"/purge")
	request(owner, 404, "POST", "/api/v2/admin/workspaces/"+workspaceID+"/restore")
	rows, err := d.Owner.Query(ctx, `SELECT table_name FROM information_schema.columns c JOIN information_schema.tables USING (table_schema, table_name)
		WHERE table_schema = 'public' AND column_name = 'workspace_id' AND table_type = 'BASE TABLE'`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, name)
	}
	if rows.Err() != nil || len(tables) < 50 {
		t.Fatalf("tenant tables %v %v", tables, rows.Err())
	}
	for _, name := range tables {
		if n := count(`SELECT count(*) FROM `+name+` WHERE workspace_id = $1`, workspaceID); n != 0 {
			t.Fatalf("%d rows remain in %s", n, name)
		}
	}
	if n := count(`SELECT count(*) FROM workspaces WHERE id = $1`, workspaceID); n != 0 {
		t.Fatal("workspace row remains")
	}
	if n := count(`SELECT count(*) FROM audit_events WHERE action = 'workspace.purged' AND workspace_id IS NULL AND target_id = $1`, workspaceID); n != 1 {
		t.Fatal("workspace purge not audited at instance level")
	}
	if n := count(`SELECT count(*) FROM workspaces WHERE slug = 'second-workspace'`); n != 1 {
		t.Fatal("another workspace was touched")
	}
	waitFor("purged workspace's files remain", func() bool {
		_, err := os.Stat(workspaceFiles)
		return errors.Is(err, os.ErrNotExist)
	})
}
