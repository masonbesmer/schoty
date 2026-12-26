//go:build integration

package httpserver_test

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
)

func createProjectFixture(t *testing.T, actor *client, workspace, slug, key, name string) string {
	t.Helper()
	body, _ := workspaceRequest(t, actor, 201, "POST", workspace+"/projects", map[string]string{
		"slug": slug, "key": key, "name": name,
	}, sameOrigin)
	if body["visibility"] != "private" || body["key"] != key || body["capabilities"].(map[string]any)["administer"] != true {
		t.Fatal("project create must return the effective private project its creator manages")
	}
	return workspace + "/projects/" + body["id"].(string)
}

// grantFixture gives a workspace member a direct project role and returns the grant's ID.
func grantFixture(t *testing.T, actor *client, project, user, role string) string {
	t.Helper()
	body, _ := workspaceRequest(t, actor, 201, "POST", project+"/grants", map[string]string{
		"userId": user, "role": role,
	}, workspacePrecondition(workspaceVersion(t, actor, project)))
	return body["id"].(string)
}

func revokeGrantFixture(t *testing.T, actor *client, project, grant string) {
	t.Helper()
	workspaceRequest(t, actor, 204, "DELETE", project+"/grants/"+grant, nil, workspacePrecondition(workspaceVersion(t, actor, project)))
}

func projectIDs(t *testing.T, actor *client, workspace string) []string {
	t.Helper()
	var ids []string
	query := "?limit=1"
	for range 20 {
		body, _ := workspaceRequest(t, actor, 200, "GET", workspace+"/projects"+query, nil, nil)
		for _, row := range body["items"].([]any) {
			ids = append(ids, row.(map[string]any)["id"].(string))
		}
		cursor, ok := body["nextCursor"].(string)
		if !ok {
			slices.Sort(ids)
			return ids
		}
		if len(body["items"].([]any)) != 1 {
			t.Fatal("cursor was exposed without a visible result")
		}
		query = "?limit=1&cursor=" + url.QueryEscape(cursor)
	}
	t.Fatal("pagination did not terminate")
	return nil
}

func leafID(path string) string {
	return path[strings.LastIndex(path, "/")+1:]
}

func TestTwoWorkspacePermissionMatrix(t *testing.T) {
	t.Parallel()
	db, owner, a, b, _ := bootMembershipServer(t)
	admin, _ := registerWorkspaceMember(t, owner, a, "workspace-admin@example.com", "admin")
	creator, creatorID := registerWorkspaceMember(t, owner, a, "creator@example.com", "admin")
	manager, managerID := registerWorkspaceMember(t, owner, a, "manager@example.com", "member")
	contributor, contributorID := registerWorkspaceMember(t, owner, a, "contributor@example.com", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.com", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.com", "guest")
	ungranted, _ := registerWorkspaceMember(t, owner, a, "ungranted@example.com", "member")
	revoked, revokedID := registerWorkspaceMember(t, owner, a, "revoked@example.com", "member")
	disabled, disabledID := registerWorkspaceMember(t, owner, a, "disabled@example.com", "member")
	outsider, outsiderID := registerWorkspaceMember(t, owner, b, "outside@example.com", "member")
	instanceAdmin, instanceID := registerWorkspaceMember(t, owner, b, "instance@example.com", "member")
	anon := &client{t: t, srv: owner.srv}
	ctx := context.Background()
	if _, err := db.Owner.Exec(ctx, "UPDATE users SET is_instance_admin = true WHERE id=$1", instanceID); err != nil {
		t.Fatal(err)
	}

	// Only workspace owners and admins create projects (ADR 0083); the creator gets a
	// manager grant that outlasts a later demotion.
	workspaceRequest(t, manager, 403, "POST", a+"/projects", map[string]string{"slug": "denied", "key": "DENIED", "name": "Denied"}, sameOrigin)
	workspaceRequest(t, guest, 403, "POST", a+"/projects", map[string]string{"slug": "denied", "key": "DENIED", "name": "Denied"}, sameOrigin)
	eng := createProjectFixture(t, creator, a, "engineering", "ENG", "Engineering")
	prod := createProjectFixture(t, admin, a, "product", "PROD", "Product")
	independent := createProjectFixture(t, owner, b, "engineering", "ENG", "Independent")
	shared := createProjectFixture(t, owner, a, "shared", "SHARED", "Shared")
	workspaceRequest(t, owner, 200, "PATCH", shared, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, shared)))
	workspaceRequest(t, owner, 200, "PATCH", a+"/members/"+creatorID, map[string]string{"role": "member"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	objects := []string{eng, prod, shared, independent}
	names := []string{"Engineering", "Product", "Shared", "Independent"}

	grantFixture(t, creator, eng, managerID, "manager")
	grantFixture(t, owner, prod, contributorID, "contributor")
	grantFixture(t, manager, eng, viewerID, "viewer")
	grantFixture(t, owner, shared, viewerID, "viewer") // no more than workspace visibility gives
	grantFixture(t, owner, eng, guestID, "viewer")
	grantFixture(t, owner, prod, guestID, "guest-commenter")
	grantFixture(t, owner, eng, revokedID, "contributor")
	grantFixture(t, owner, eng, disabledID, "manager")

	workspaceRequest(t, revoked, 200, "GET", eng, nil, nil)
	staleProject := workspaceVersion(t, owner, eng)
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+revokedID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	workspaceRequest(t, owner, 412, "PATCH", eng, map[string]string{"name": "stale"}, workspacePrecondition(staleProject))
	workspaceRequest(t, revoked, 200, "GET", "/api/v4/me", nil, nil)
	if _, err := db.Owner.Exec(ctx, "UPDATE users SET status='disabled' WHERE id=$1", disabledID); err != nil {
		t.Fatal(err)
	}

	// Capability names correspond to authorized read, administer, issue mutation and comment.
	// Absence is checked independently for object and list routes across both workspaces.
	const (
		hidden     = ""
		manage     = "AMC"
		contribute = "MC"
		view       = "R"
		comment    = "C"
	)
	starter, _ := workspaceRequest(t, owner, 200, "GET", a+"/projects", nil, nil)
	var starterID string
	for _, row := range starter["items"].([]any) {
		project := row.(map[string]any)
		if project["key"] == "START" {
			starterID = project["id"].(string)
		}
	}
	if starterID == "" {
		t.Fatal("expected the starter project in workspace A")
	}
	cases := []struct {
		name         string
		actor        *client
		aList, bList int
		starter      bool
		rights       [4]string
	}{
		{"owner", owner, 200, 200, true, [4]string{manage, manage, manage, manage}},
		{"workspace admin", admin, 200, 404, true, [4]string{manage, manage, manage, hidden}},
		{"demoted project creator", creator, 200, 404, false, [4]string{manage, hidden, view, hidden}},
		{"direct manager", manager, 200, 404, false, [4]string{manage, hidden, view, hidden}},
		{"direct contributor", contributor, 200, 404, false, [4]string{hidden, contribute, view, hidden}},
		{"direct viewer", viewer, 200, 404, false, [4]string{view, hidden, view, hidden}},
		{"guest viewer and commenter", guest, 200, 404, false, [4]string{view, comment, hidden, hidden}},
		{"ungranted workspace member", ungranted, 200, 404, false, [4]string{hidden, hidden, view, hidden}},
		{"independent workspace member", outsider, 404, 200, false, [4]string{hidden, hidden, hidden, hidden}},
		{"instance admin without membership in A", instanceAdmin, 404, 200, false, [4]string{}},
		{"removed workspace member with active session", revoked, 404, 404, false, [4]string{}},
		{"disabled account", disabled, 401, 401, false, [4]string{}},
		{"anonymous", anon, 401, 401, false, [4]string{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var allowedA, allowedB []string
			if c.starter {
				allowedA = append(allowedA, starterID)
			}
			for i, path := range objects {
				rights := c.rights[i]
				status, action := 200, 403
				if rights == hidden {
					status = 404
					if c.aList == 401 {
						status = 401
					}
					action = status
				}
				if rights == manage {
					action = 200
				}
				body, response := workspaceRequest(t, c.actor, status, "GET", path, nil, nil)
				tag := response.Header.Get("ETag")
				if status == 200 {
					caps := body["capabilities"].(map[string]any)
					if caps["administer"] != strings.Contains(rights, "A") ||
						caps["mutateIssues"] != strings.Contains(rights, "M") || caps["comment"] != strings.Contains(rights, "C") {
						t.Fatalf("capabilities for %s: %+v", names[i], caps)
					}
					if _, ok := body["owningTeamId"]; ok {
						t.Fatal("project still names an owning team")
					}
					if i < 3 {
						allowedA = append(allowedA, leafID(path))
					} else {
						allowedB = append(allowedB, leafID(path))
					}
				} else if body["id"] != nil || tag != "" {
					t.Fatal("denial exposed project metadata")
				}
				workspaceRequest(t, c.actor, action, "GET", path+"/grants", nil, nil)
				workspaceRequest(t, c.actor, action, "PATCH", path, map[string]string{"name": names[i]}, workspacePrecondition(tag))
				if action != 200 {
					workspaceRequest(t, c.actor, action, "POST", path+"/archive", nil, workspacePrecondition(tag))
					workspaceRequest(t, c.actor, action, "POST", path+"/restore", nil, workspacePrecondition(tag))
					workspaceRequest(t, c.actor, action, "POST", path+"/grants", map[string]string{"userId": guestID, "role": "viewer"}, workspacePrecondition(tag))
				}
			}
			for _, list := range []struct {
				workspace string
				status    int
				ids       []string
			}{{a, c.aList, allowedA}, {b, c.bList, allowedB}} {
				if list.status != 200 {
					workspaceRequest(t, c.actor, list.status, "GET", list.workspace+"/projects", nil, nil)
				} else {
					slices.Sort(list.ids)
					if got := projectIDs(t, c.actor, list.workspace); !slices.Equal(got, list.ids) {
						t.Fatalf("authorized projects = %v, want %v", got, list.ids)
					}
				}
			}
		})
	}

	// The team routes are gone (ADR 0083): unknown routes, for every caller.
	for _, path := range []string{a + "/teams", a + "/teams/" + leafID(eng), a + "/teams/" + leafID(eng) + "/members", a + "/teams/" + leafID(eng) + "/members/" + managerID} {
		workspaceRequest(t, owner, 404, "GET", path, nil, nil)
	}
	workspaceRequest(t, owner, 404, "POST", a+"/teams", map[string]string{"slug": "eng", "name": "Engineering"}, sameOrigin)
	workspaceRequest(t, owner, 404, "PUT", a+"/teams/"+leafID(eng)+"/members/"+managerID, map[string]string{"role": "lead"}, sameOrigin)

	tag := workspacePrecondition(workspaceVersion(t, owner, eng))
	workspaceRequest(t, owner, 404, "POST", eng+"/grants", map[string]string{"userId": outsiderID, "role": "viewer"}, tag)
	workspaceRequest(t, owner, 422, "POST", eng+"/grants", map[string]string{"userId": guestID, "role": "manager"}, tag)
	workspaceRequest(t, owner, 404, "POST", eng+"/grants", map[string]string{"role": "viewer"}, tag) // nobody to grant
	workspaceRequest(t, owner, 409, "POST", eng+"/grants", map[string]string{"userId": guestID, "role": "viewer"}, tag)
	workspaceRequest(t, owner, 404, "GET", b+"/projects/"+leafID(eng), nil, nil)
	workspaceRequest(t, manager, 200, "POST", eng+"/archive", nil, workspacePrecondition(workspaceVersion(t, manager, eng)))
	workspaceRequest(t, ungranted, 404, "GET", eng, nil, nil)
	if slices.Contains(projectIDs(t, ungranted, a), leafID(eng)) {
		t.Fatal("archive disclosed the project to an unrelated member")
	}
	workspaceRequest(t, manager, 200, "POST", eng+"/restore", nil, workspacePrecondition(workspaceVersion(t, manager, eng)))

	// Revoking the creator's grant ends their access like any other grant.
	grants, _ := workspaceRequest(t, owner, 200, "GET", eng+"/grants", nil, nil)
	for _, row := range grants["items"].([]any) {
		if g := row.(map[string]any); g["userId"] == creatorID {
			if g["role"] != "manager" {
				t.Fatalf("creator grant: %v", g)
			}
			revokeGrantFixture(t, owner, eng, g["id"].(string))
		}
	}
	workspaceRequest(t, creator, 404, "GET", eng, nil, nil)
}

func TestProjectArchiveRestoreAndConcurrentPreconditions(t *testing.T) {
	t.Parallel()
	db, owner, workspace, _, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "engine", "ENG", "Engine")
	ctx := context.Background()
	if _, err := db.Owner.Exec(ctx, `ALTER TABLE outbox_events ADD CONSTRAINT reject_archive_test CHECK (type <> 'project.archived')`); err != nil {
		t.Fatal(err)
	}
	initial := workspaceVersion(t, owner, project)
	workspaceRequest(t, owner, 500, "POST", project+"/archive", nil, workspacePrecondition(initial))
	unchanged, res := workspaceRequest(t, owner, 200, "GET", project, nil, nil)
	if unchanged["archivedAt"] != nil || res.Header.Get("ETag") != initial {
		t.Fatal("failed archive persisted a change")
	}
	if _, err := db.Owner.Exec(ctx, "ALTER TABLE outbox_events DROP CONSTRAINT reject_archive_test"); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	wg.Go(func() {
		code, _, _ := owner.do("POST", project+"/archive", "", workspacePrecondition(initial))
		statuses <- code
	})
	wg.Go(func() {
		code, _, _ := owner.do("PATCH", project, `{"name":"Concurrent"}`, workspacePrecondition(initial))
		statuses <- code
	})
	wg.Wait()
	close(statuses)
	counts := map[int]int{}
	for code := range statuses {
		counts[code]++
	}
	if counts[200] != 1 || counts[412] != 1 {
		t.Fatalf("expected one winning mutation and one stale mutation, got %v", counts)
	}
	archived, res := workspaceRequest(t, owner, 200, "POST", project+"/archive", nil, workspacePrecondition(workspaceVersion(t, owner, project)))
	caps := archived["capabilities"].(map[string]any)
	if archived["archivedAt"] == nil || caps["administer"] != true || caps["mutateIssues"] != false || caps["comment"] != false {
		t.Fatalf("archived capabilities = %v", caps)
	}
	if slices.Contains(projectIDs(t, owner, workspace), leafID(project)) {
		t.Fatal("default project list included an archived project")
	}
	inclusive, _ := workspaceRequest(t, owner, 200, "GET", workspace+"/projects?includeArchived=true", nil, nil)
	if len(inclusive["items"].([]any)) != 2 {
		t.Fatal("includeArchived omitted an accessible project")
	}
	workspaceRequest(t, owner, 412, "POST", project+"/restore", nil, workspacePrecondition(initial))
	workspaceRequest(t, owner, 428, "POST", project+"/restore", nil, sameOrigin)
	restored, _ := workspaceRequest(t, owner, 200, "POST", project+"/restore", nil, workspacePrecondition(res.Header.Get("ETag")))
	if restored["archivedAt"] != nil || restored["capabilities"].(map[string]any)["mutateIssues"] != true {
		t.Fatal("restore did not recover issue mutation capability")
	}
	if !slices.Contains(projectIDs(t, owner, workspace), leafID(project)) {
		t.Fatal("restored project is missing from active list")
	}
	var counter int64
	var audited, events int
	if err := db.Owner.QueryRow(ctx, `SELECT
		(SELECT next_number FROM project_counters WHERE project_id=$1),
		(SELECT count(*) FROM audit_events WHERE target_id=$1::uuid::text AND action IN ('project.archived','project.restored')),
		(SELECT count(*) FROM outbox_events WHERE resource_id=$1 AND type IN ('project.archived','project.restored'))`, leafID(project)).
		Scan(&counter, &audited, &events); err != nil || counter != 1 || audited != 2 || events != 2 {
		t.Fatalf("archive/restore counter=%d audits=%d events=%d (%v)", counter, audited, events, err)
	}
}
