//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"
)

// Milestones and releases (V3-4, B04).
func TestMilestones(t *testing.T) {
	t.Parallel()
	d, owner, workspace, workspaceB, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	hidden := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.com", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")
	_ = d

	list := eng + "/milestones"
	issueRequest(t, member, 403, "POST", list, fieldObject{"name": "1.0"}, "", "")
	issueRequest(t, owner, 422, "POST", list, fieldObject{"name": " "}, "", "")
	issueRequest(t, owner, 422, "POST", list, fieldObject{"name": "Bad", "startDate": "2027-02-01", "targetDate": "2027-01-01"}, "", "")
	m1, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "1.0", "description": "First *release*", "targetDate": "2027-01-31"}, "", "")
	issueRequest(t, owner, 409, "POST", list, fieldObject{"name": "1.0"}, "", "")
	m2, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "2.0"}, "", "")
	opsMilestone, _ := issueRequest(t, owner, 201, "POST", ops+"/milestones", fieldObject{"name": "Ops"}, "", "")
	m1Path, m2Path := list+"/"+m1["id"].(string), list+"/"+m2["id"].(string)
	if read, _ := issueRequest(t, viewer, 200, "GET", list, nil, "", ""); len(read["items"].([]any)) != 2 {
		t.Fatalf("viewer list: %v", read)
	}
	issueRequest(t, viewer, 404, "GET", hidden+"/milestones", nil, "", "")
	issueRequest(t, owner, 404, "GET", strings.Replace(m1Path, workspace, workspaceB, 1), nil, "", "")
	issueRequest(t, owner, 404, "GET", ops+"/milestones/"+m1["id"].(string), nil, "", "")

	// Names are unique per project in any letter case (A08-6); a milestone keeps or recases its own name.
	beta, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "Beta"}, "", "")
	betaPath := list + "/" + beta["id"].(string)
	if p, _ := issueRequest(t, owner, 409, "POST", list, fieldObject{"name": "BETA"}, "", ""); p["code"] != "milestone_name_taken" {
		t.Fatalf("case duplicate: %v", p)
	}
	issueRequest(t, owner, 409, "PUT", m2Path, fieldObject{"name": "beta"}, `"1"`, "")
	issueRequest(t, owner, 201, "POST", ops+"/milestones", fieldObject{"name": "beta"}, "", "")
	issueRequest(t, owner, 200, "PUT", betaPath, fieldObject{"name": "Beta", "description": "Same name"}, `"1"`, "")
	issueRequest(t, owner, 200, "PUT", betaPath, fieldObject{"name": "BETA"}, `"2"`, "")
	issueRequest(t, owner, 204, "DELETE", betaPath, nil, `"3"`, "")

	// Issues: create with, update, filter, bulk.
	issues := workspace + "/issues"
	a, _ := issueRequest(t, member, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Ship <b>login</b> *fast*", "milestoneId": m1["id"]}, "", "a")
	b, _ := issueRequest(t, member, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Second"}, "", "b")
	c, _ := issueRequest(t, member, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Third"}, "", "c")
	issueRequest(t, member, 422, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Other project", "milestoneId": opsMilestone["id"]}, "", "x")
	if a["milestoneId"] != m1["id"] {
		t.Fatalf("created issue: %v", a)
	}
	bPath := issues + "/" + b["id"].(string)
	b, _ = issueRequest(t, member, 200, "PATCH", bPath, fieldObject{"milestoneId": fieldObject{"value": m1["id"]}}, `"1"`, "")
	if b["milestoneId"] != m1["id"] {
		t.Fatalf("patched: %v", b)
	}
	bulk, _ := issueRequest(t, member, 200, "POST", issues+"/bulk", fieldObject{"items": []any{fieldObject{"id": c["id"], "version": 1}},
		"changes": fieldObject{"milestoneId": fieldObject{"value": m2["id"]}}}, "", "bulk-ms")
	if r := bulk["results"].([]any)[0].(map[string]any); r["outcome"] != "updated" || r["issue"].(map[string]any)["milestoneId"] != m2["id"] {
		t.Fatalf("bulk: %v", r)
	}
	query, _ := issueRequest(t, viewer, 200, "POST", issues+"/query", fieldObject{"filter": fieldObject{"kind": "milestone", "id": m1["id"]}}, "", "")
	if query["total"] != 2.0 {
		t.Fatalf("filter: %v", query)
	}
	issueRequest(t, viewer, 422, "POST", issues+"/query", fieldObject{"filter": fieldObject{"kind": "milestone", "id": opsMilestone["id"]}}, "", "")
	view, _ := issueRequest(t, member, 201, "POST", workspace+"/views", fieldObject{"name": "1.0 work", "scope": "personal", "query": fieldObject{"filter": fieldObject{"kind": "milestone", "id": m1["id"]}}}, "", "view-ms")
	if view["id"] == nil {
		t.Fatalf("saved view: %v", view)
	}

	// Progress: finish one issue.
	aPath := issues + "/" + a["id"].(string)
	for i, transition := range []string{"1", "2", "3"} {
		current, _ := issueRequest(t, member, 200, "GET", aPath, nil, "", "")
		issueRequest(t, member, 200, "POST", aPath+"/transition", map[string]any{"transitionId": "00000000-0000-4000-8000-00000000000" + transition},
			fmt.Sprintf(`"%v"`, current["version"]), fmt.Sprintf("done-%d", i))
	}
	got, _ := issueRequest(t, viewer, 200, "GET", m1Path, nil, "", "")
	if p := got["progress"].(map[string]any); p["total"] != 2.0 || p["done"] != 1.0 {
		t.Fatalf("progress: %v", got)
	}

	// Release: closes, notes escape titles, open issues listed as not included.
	issueRequest(t, owner, 428, "POST", m1Path+"/release", fieldObject{"releaseName": "v1.0.0"}, "", "")
	issueRequest(t, member, 403, "POST", m1Path+"/release", fieldObject{"releaseName": "v1.0.0"}, `"1"`, "")
	released, _ := issueRequest(t, owner, 200, "POST", m1Path+"/release", fieldObject{"releaseName": "v1.0.0"}, `"1"`, "")
	if released["state"] != "closed" || released["releasedAt"] == nil || released["releaseName"] != "v1.0.0" {
		t.Fatalf("release: %v", released)
	}
	notes, _ := issueRequest(t, viewer, 200, "GET", m1Path+"/release-notes", nil, "", "")
	md := notes["markdown"].(string)
	if !strings.HasPrefix(md, "# v1.0.0 (1.0)") || !strings.Contains(md, `ENG-1 Ship \<b>login\</b> \*fast\*`) ||
		!strings.Contains(md, "## Not included\n\n- ENG-2 Second") || strings.Contains(md, "OPS") {
		t.Fatalf("release notes:\n%s", md)
	}
	// A closed milestone takes no new issues; reopening clears the release.
	issueRequest(t, member, 422, "PATCH", issues+"/"+c["id"].(string), fieldObject{"milestoneId": fieldObject{"value": m1["id"]}}, `"2"`, "")
	reopened, _ := issueRequest(t, owner, 200, "PUT", m1Path, fieldObject{"name": "1.0", "state": "open"}, `"2"`, "")
	if reopened["releasedAt"] != nil || reopened["state"] != "open" {
		t.Fatalf("reopen: %v", reopened)
	}
	issueRequest(t, owner, 412, "PUT", m1Path, fieldObject{"name": "1.0"}, `"1"`, "")

	// Delete clears the milestone from its issues with an issue event each.
	issueRequest(t, member, 403, "DELETE", m2Path, nil, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", m2Path, nil, `"1"`, "")
	if after, _ := issueRequest(t, member, 200, "GET", issues+"/"+c["id"].(string), nil, "", ""); after["milestoneId"] != nil || after["version"] != 3.0 {
		t.Fatalf("after delete: %v", after)
	}
	// Moving an issue to another project drops its milestone.
	moveOut, _ := issueRequest(t, owner, 200, "POST", bPath+"/move", fieldObject{"projectId": leafID(ops)}, `"2"`, "move-b")
	if moveOut["milestoneId"] != nil {
		t.Fatalf("moved issue kept a milestone of its old project: %v", moveOut)
	}
}
