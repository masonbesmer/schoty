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

func createTeamFixture(t *testing.T, actor *client, workspace, slug, name string) string {
	t.Helper()
	body, _ := workspaceRequest(t, actor, 201, "POST", workspace+"/teams", map[string]string{"slug": slug, "name": name}, sameOrigin)
	return body["id"].(string)
}

func createProjectFixture(t *testing.T, actor *client, workspace, team, slug, key, name string) string {
	t.Helper()
	body, _ := workspaceRequest(t, actor, 201, "POST", workspace+"/projects", map[string]string{
		"owningTeamId": team, "slug": slug, "key": key, "name": name,
	}, sameOrigin)
	if body["visibility"] != "private" || body["owningTeamId"] != team || body["key"] != key {
		t.Fatal("project create must return the effective private project")
	}
	return workspace + "/projects/" + body["id"].(string)
}

func putTeamFixture(t *testing.T, actor *client, workspace, team, member, role string) {
	t.Helper()
	path := workspace + "/teams/" + team
	workspaceRequest(t, actor, 200, "PUT", path+"/members/"+member, map[string]string{"role": role}, workspacePrecondition(workspaceVersion(t, actor, path)))
}

func grantFixture(t *testing.T, actor *client, project, targetType, targetID, role string) string {
	t.Helper()
	body, _ := workspaceRequest(t, actor, 201, "POST", project+"/grants", map[string]string{
		targetType: targetID, "role": role,
	}, workspacePrecondition(workspaceVersion(t, actor, project)))
	return body["id"].(string)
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
	db, owner, a, b, _ := bootMembershipServer(t)
	admin, _ := registerWorkspaceMember(t, owner, a, "workspace-admin@example.com", "admin")
	lead, leadID := registerWorkspaceMember(t, owner, a, "eng-lead@example.com", "member")
	engineer, engineerID := registerWorkspaceMember(t, owner, a, "engineer@example.com", "member")
	product, productID := registerWorkspaceMember(t, owner, a, "product@example.com", "member")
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

	engTeam := createTeamFixture(t, admin, a, "engineering", "Engineering")
	productTeam := createTeamFixture(t, owner, a, "product", "Product")
	otherTeam := createTeamFixture(t, owner, b, "engineering", "Independent")
	teams := []string{a + "/teams/" + engTeam, a + "/teams/" + productTeam, b + "/teams/" + otherTeam}
	putTeamFixture(t, owner, a, engTeam, leadID, "lead")
	putTeamFixture(t, lead, a, engTeam, engineerID, "member")
	putTeamFixture(t, owner, a, productTeam, productID, "member")
	putTeamFixture(t, owner, b, otherTeam, outsiderID, "member")
	eng := createProjectFixture(t, lead, a, engTeam, "engineering", "ENG", "Engineering")
	prod := createProjectFixture(t, admin, a, productTeam, "product", "PROD", "Product")
	independent := createProjectFixture(t, owner, b, otherTeam, "engineering", "ENG", "Independent")
	shared := createProjectFixture(t, owner, a, productTeam, "shared", "SHARED", "Shared")
	workspaceRequest(t, owner, 200, "PATCH", shared, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, shared)))
	objects := []string{eng, prod, shared, independent}
	names := []string{"Engineering", "Product", "Shared", "Independent"}

	crossTeamGrant := grantFixture(t, owner, eng, "teamId", productTeam, "contributor")
	grantFixture(t, lead, eng, "userId", engineerID, "viewer") // overrides the owning team's default contributor
	grantFixture(t, owner, eng, "userId", managerID, "manager")
	grantFixture(t, owner, prod, "userId", contributorID, "contributor")
	grantFixture(t, manager, eng, "userId", viewerID, "viewer")
	grantFixture(t, owner, eng, "userId", guestID, "viewer")
	grantFixture(t, owner, prod, "userId", guestID, "guest-commenter")
	grantFixture(t, owner, eng, "userId", revokedID, "contributor")
	grantFixture(t, owner, eng, "userId", disabledID, "manager")

	putTeamFixture(t, owner, a, engTeam, revokedID, "member")
	workspaceRequest(t, revoked, 200, "GET", eng, nil, nil)
	staleProject := workspaceVersion(t, owner, eng)
	staleTeam := workspaceVersion(t, owner, teams[0])
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+revokedID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	workspaceRequest(t, owner, 412, "PATCH", eng, map[string]string{"name": "stale"}, workspacePrecondition(staleProject))
	workspaceRequest(t, owner, 412, "PATCH", teams[0], map[string]string{"name": "stale"}, workspacePrecondition(staleTeam))
	workspaceRequest(t, revoked, 200, "GET", "/api/v2/me", nil, nil)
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
		teamStatus   [3]int
		rosterStatus [3]int
	}{
		{"owner", owner, 200, 200, true, [4]string{manage, manage, manage, manage}, [3]int{200, 200, 200}, [3]int{200, 200, 200}},
		{"workspace admin", admin, 200, 404, true, [4]string{manage, manage, manage, hidden}, [3]int{200, 200, 404}, [3]int{200, 200, 404}},
		{"owning team lead", lead, 200, 404, false, [4]string{manage, hidden, view, hidden}, [3]int{200, 200, 404}, [3]int{200, 403, 404}},
		{"explicit viewer overrides owning member", engineer, 200, 404, false, [4]string{view, hidden, view, hidden}, [3]int{200, 200, 404}, [3]int{200, 403, 404}},
		{"team grantee and owning member", product, 200, 404, false, [4]string{contribute, contribute, contribute, hidden}, [3]int{200, 200, 404}, [3]int{403, 200, 404}},
		{"direct manager", manager, 200, 404, false, [4]string{manage, hidden, view, hidden}, [3]int{200, 200, 404}, [3]int{403, 403, 404}},
		{"direct contributor", contributor, 200, 404, false, [4]string{hidden, contribute, view, hidden}, [3]int{200, 200, 404}, [3]int{403, 403, 404}},
		{"direct viewer", viewer, 200, 404, false, [4]string{view, hidden, view, hidden}, [3]int{200, 200, 404}, [3]int{403, 403, 404}},
		{"guest viewer and commenter", guest, 200, 404, false, [4]string{view, comment, hidden, hidden}, [3]int{404, 404, 404}, [3]int{404, 404, 404}},
		{"ungranted workspace member", ungranted, 200, 404, false, [4]string{hidden, hidden, view, hidden}, [3]int{200, 200, 404}, [3]int{403, 403, 404}},
		{"independent workspace member", outsider, 404, 200, false, [4]string{hidden, hidden, hidden, contribute}, [3]int{404, 404, 200}, [3]int{404, 404, 200}},
		{"instance admin without membership in A", instanceAdmin, 404, 200, false, [4]string{}, [3]int{404, 404, 200}, [3]int{404, 404, 403}},
		{"removed workspace member with active session", revoked, 404, 404, false, [4]string{}, [3]int{404, 404, 404}, [3]int{404, 404, 404}},
		{"disabled account", disabled, 401, 401, false, [4]string{}, [3]int{401, 401, 401}, [3]int{401, 401, 401}},
		{"anonymous", anon, 401, 401, false, [4]string{}, [3]int{401, 401, 401}, [3]int{401, 401, 401}},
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
			for i, path := range teams {
				workspaceRequest(t, c.actor, c.teamStatus[i], "GET", path, nil, nil)
				body, _ := workspaceRequest(t, c.actor, c.rosterStatus[i], "GET", path+"/members", nil, nil)
				if c.rosterStatus[i] == 200 {
					for _, member := range body["items"].([]any) {
						if _, ok := member.(map[string]any)["email"]; ok {
							t.Fatal("team roster exposed email")
						}
					}
				}
			}
		})
	}

	tag := workspacePrecondition(workspaceVersion(t, owner, eng))
	workspaceRequest(t, owner, 404, "POST", eng+"/grants", map[string]string{"teamId": otherTeam, "role": "manager"}, tag)
	workspaceRequest(t, owner, 404, "POST", eng+"/grants", map[string]string{"userId": outsiderID, "role": "viewer"}, tag)
	workspaceRequest(t, owner, 422, "POST", eng+"/grants", map[string]string{"userId": guestID, "role": "manager"}, tag)
	workspaceRequest(t, owner, 422, "POST", eng+"/grants", map[string]string{"userId": guestID, "teamId": engTeam, "role": "viewer"}, tag)
	workspaceRequest(t, owner, 409, "POST", eng+"/grants", map[string]string{"userId": guestID, "role": "viewer"}, tag)
	workspaceRequest(t, owner, 404, "DELETE", prod+"/grants/"+crossTeamGrant, nil, workspacePrecondition(workspaceVersion(t, owner, prod)))
	workspaceRequest(t, owner, 404, "GET", b+"/projects/"+leafID(eng), nil, nil)
	workspaceRequest(t, owner, 404, "GET", a+"/teams/"+otherTeam, nil, nil)
	workspaceRequest(t, owner, 404, "PATCH", eng, map[string]string{"owningTeamId": otherTeam}, tag)
	workspaceRequest(t, manager, 403, "PATCH", eng, map[string]string{"owningTeamId": productTeam}, tag)
	workspaceRequest(t, owner, 404, "POST", a+"/projects", map[string]string{"owningTeamId": otherTeam, "slug": "invalid", "key": "ZZ", "name": "Invalid"}, sameOrigin)
	teamTag := workspacePrecondition(workspaceVersion(t, owner, teams[0]))
	workspaceRequest(t, owner, 404, "PUT", teams[0]+"/members/"+outsiderID, map[string]string{"role": "member"}, teamTag)
	workspaceRequest(t, owner, 422, "PUT", teams[0]+"/members/"+guestID, map[string]string{"role": "member"}, teamTag)
	workspaceRequest(t, lead, 403, "PUT", teams[0]+"/members/"+managerID, map[string]string{"role": "lead"}, teamTag)
	workspaceRequest(t, lead, 403, "DELETE", teams[0]+"/members/"+leadID, nil, teamTag)
	workspaceRequest(t, engineer, 403, "PATCH", teams[0], map[string]string{"name": "Denied"}, teamTag)
	workspaceRequest(t, guest, 404, "PATCH", teams[0], map[string]string{"name": "Denied"}, teamTag)
	workspaceRequest(t, lead, 200, "PATCH", teams[0], map[string]string{"name": "Engineering Team"}, teamTag)
	workspaceRequest(t, owner, 412, "PUT", teams[0]+"/members/"+managerID, map[string]string{"role": "member"}, teamTag)
	workspaceRequest(t, lead, 204, "DELETE", teams[0]+"/members/"+engineerID, nil, workspacePrecondition(workspaceVersion(t, lead, teams[0])))
	workspaceRequest(t, engineer, 403, "GET", teams[0]+"/members", nil, nil)
	workspaceRequest(t, engineer, 200, "GET", eng, nil, nil) // independent viewer grant remains

	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+crossTeamGrant, nil, tag)
	workspaceRequest(t, product, 404, "GET", eng, nil, nil)
	if slices.Contains(projectIDs(t, product, a), leafID(eng)) {
		t.Fatal("revoked team grant persisted in list with active session")
	}
	transfer, _ := workspaceRequest(t, owner, 200, "PATCH", eng, map[string]string{"owningTeamId": productTeam}, workspacePrecondition(workspaceVersion(t, owner, eng)))
	if transfer["owningTeamId"] != productTeam {
		t.Fatal("owning team transfer did not persist")
	}
	workspaceRequest(t, lead, 404, "GET", eng, nil, nil)
	workspaceRequest(t, product, 200, "GET", eng, nil, nil)
	workspaceRequest(t, manager, 200, "POST", eng+"/archive", nil, workspacePrecondition(workspaceVersion(t, manager, eng)))
	workspaceRequest(t, ungranted, 404, "GET", eng, nil, nil)
	if slices.Contains(projectIDs(t, ungranted, a), leafID(eng)) {
		t.Fatal("archive disclosed the project to an unrelated member")
	}
	workspaceRequest(t, manager, 200, "POST", eng+"/restore", nil, workspacePrecondition(workspaceVersion(t, manager, eng)))
}

func TestProjectArchiveRestoreAndConcurrentPreconditions(t *testing.T) {
	db, owner, workspace, _, _ := bootMembershipServer(t)
	team := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	project := createProjectFixture(t, owner, workspace, team, "engine", "ENG", "Engine")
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
