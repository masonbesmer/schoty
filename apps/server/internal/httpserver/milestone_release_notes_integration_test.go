//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"
)

// Release notes (ADR 0106, QA A17-8): the milestone's introduction is stored, kept when a PUT omits it, set at release
// and placed verbatim under the title; "->" in a title stays as typed; every heading follows a blank line; canceled
// issues get their own section. Only project administrators write the introduction; a viewer reads it.
func TestReleaseNotesIntroduction(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "rel", "REL", "Releases")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.com", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")

	list := eng + "/milestones"
	issueRequest(t, owner, 422, "POST", list, fieldObject{"name": "Long", "releaseNotes": strings.Repeat("a", 10001)}, "", "")
	m, _ := issueRequest(t, owner, 201, "POST", list, fieldObject{"name": "2.2", "releaseNotes": "Highlights:\n\n* **Faster** boards"}, "", "")
	path := list + "/" + m["id"].(string)
	if m["releaseNotes"] != "Highlights:\n\n* **Faster** boards" {
		t.Fatalf("created: %v", m)
	}
	issueRequest(t, member, 403, "PUT", path, fieldObject{"name": "2.2", "releaseNotes": "mine"}, `"1"`, "")
	if kept, _ := issueRequest(t, owner, 200, "PUT", path, fieldObject{"name": "2.2", "description": "Spring"}, `"1"`, ""); kept["releaseNotes"] != "Highlights:\n\n* **Faster** boards" {
		t.Fatalf("PUT without releaseNotes: %v", kept)
	}

	issues := workspace + "/issues"
	keys := 0
	key := func() string { keys++; return fmt.Sprintf("rel-%d", keys) }
	create := func(title, typ string) string {
		t.Helper()
		issue, _ := issueRequest(t, member, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": title, "type": typ, "milestoneId": m["id"]}, "", key())
		return issues + "/" + issue["id"].(string)
	}
	move := func(issue, status string) {
		t.Helper()
		issueRequest(t, member, 200, "POST", issue+"/transition", fieldObject{"toStatus": status}, `"1"`, key())
	}
	move(create("Upgrade 2.1 -> 2.2", "task"), "done")
	move(create("Board polish", "epic"), "done")
	create("Still open", "task")
	move(create("Dropped idea", "task"), "canceled")
	// A done sub-issue of a parent done in the milestone is not listed; the parent is (ADR 0118 §7 amended, QA A17-9).
	grouped := create("Grouped epic", "epic")
	move(grouped, "done")
	parent, _ := issueRequest(t, member, 200, "GET", grouped, nil, "", "")
	child, _ := issueRequest(t, member, 201, "POST", issues, fieldObject{"projectId": leafID(eng), "title": "Grouped child", "type": "task", "milestoneId": m["id"],
		"parentId": parent["id"]}, "", key())
	move(issues+"/"+child["id"].(string), "done")

	released, _ := issueRequest(t, owner, 200, "POST", path+"/release", fieldObject{"releaseName": "v2.2.0", "releaseNotes": "> Thanks to everyone."}, `"2"`, "")
	if released["releaseNotes"] != "> Thanks to everyone." {
		t.Fatalf("release: %v", released)
	}
	notes, _ := issueRequest(t, viewer, 200, "GET", path+"/release-notes", nil, "", "")
	md := notes["markdown"].(string)
	for _, want := range []string{
		"# v2.2.0 (2.2)\n\nReleased ",
		".\n\n> Thanks to everyone.\n\nSpring\n\n## Epic\n\n- REL-2 Board polish\n- REL-5 Grouped epic\n\n## Task\n\n- REL-1 Upgrade 2.1 -> 2.2\n",
		"\n\n## Not included\n\n- REL-3 Still open\n",
		"\n\n## Canceled\n\n- REL-4 Dropped idea\n",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("release notes lack %q:\n%s", want, md)
		}
	}
	if strings.Contains(md, "Grouped child") {
		t.Fatalf("done sub-issue of a listed parent:\n%s", md)
	}
	if strings.Contains(md, `\>`) {
		t.Fatalf("escaped > in release notes:\n%s", md)
	}
}
