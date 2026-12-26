//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
)

// ADR 0111 (A17-16): issue.updated activity entries list what the edit changed, with values only
// where they are not content; the audit details name the fields.
func TestIssueActivityChanges(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	grantFixture(t, owner, project, readerID, "viewer")
	epic, epicPath := createGraphIssue(t, owner, workspace, project, "Epic", nil)
	issue, path := createGraphIssue(t, owner, workspace, project, "Task", nil)
	other, _ := createGraphIssue(t, owner, workspace, project, "Other", nil)
	ms, _ := issueRequest(t, owner, 201, "POST", project+"/milestones", fieldObject{"name": "v1"}, "", "")
	label, _ := issueRequest(t, owner, 201, "POST", workspace+"/labels", fieldObject{"projectId": leafID(project), "name": "Triage"}, "", "")

	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"title": "Renamed", "priority": "high",
		"parentId": fieldObject{"value": epic["id"]}, "milestoneId": fieldObject{"value": ms["id"]}}, `"1"`, "")
	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"dueDate": fieldObject{"value": "2027-01-15"}, "startDate": fieldObject{"value": nil}}, `"2"`, "")
	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"milestoneId": fieldObject{"value": nil}}, `"3"`, "")
	// A bulk edit records its field changes for every issue; a bulk status change stays a transition.
	body, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/bulk", fieldObject{"items": []fieldObject{{"id": issue["id"], "version": 4}, {"id": other["id"], "version": other["version"]}},
		"changes": fieldObject{"priority": "low", "addLabelIds": []any{label["id"]}}}, "", "bulk-fields")
	for id, result := range bulkResults(t, body) {
		if result["outcome"] != "updated" {
			t.Fatalf("bulk %s: %v", id, result)
		}
	}
	// Trashing the parent detaches its child: the child's entry says the parent was cleared.
	issueRequest(t, owner, 204, "DELETE", epicPath+"?detachChildren=true", nil, `"1"`, "trash-epic")

	activity, _ := issueRequest(t, reader, 200, "GET", path+"/activity", nil, "", "")
	var got []string
	for _, item := range activity["items"].([]any) {
		entry := item.(map[string]any)
		changes, ok := entry["changes"].([]any)
		if entry["kind"] != "issue.updated" {
			if ok {
				t.Fatalf("changes on %v", entry)
			}
			continue
		}
		var parts []string
		for _, c := range changes {
			change := c.(map[string]any)
			parts = append(parts, fmt.Sprint(change["field"], "=", change["to"]))
		}
		got = append(got, fmt.Sprint(parts))
	}
	want := []string{
		fmt.Sprint([]string{"title=<nil>", "priority=high", "parent=" + epic["id"].(string), "milestone=" + ms["id"].(string)}),
		fmt.Sprint([]string{"startDate=<nil>", "dueDate=2027-01-15"}),
		fmt.Sprint([]string{"milestone=<nil>"}),
		fmt.Sprint([]string{"priority=low", "labels=<nil>"}),
		fmt.Sprint([]string{"parent=<nil>"}),
	}
	if !slices.Equal(got, want) {
		t.Fatalf("activity changes:\n got %v\nwant %v", got, want)
	}

	// Audit details name the fields, never values.
	rows, err := d.Owner.Query(t.Context(), `SELECT details->'changes' FROM audit_events WHERE action = 'issue.updated' AND target_id = $1 ORDER BY occurred_at, id`, issue["id"])
	if err != nil {
		t.Fatal(err)
	}
	var audit []string
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var names []string
		if err := json.Unmarshal(raw, &names); err != nil {
			t.Fatal(err)
		}
		audit = append(audit, fmt.Sprint(names))
	}
	if rows.Err() != nil {
		t.Fatal(rows.Err())
	}
	if !slices.Equal(audit, []string{"[title priority parent milestone]", "[startDate dueDate]", "[milestone]", "[priority labels]", "[parent]"}) {
		t.Fatalf("audit details: %v", audit)
	}
	// A transition has no changes; neither do entries written before the column existed.
	if n := count(t, d, `SELECT count(*) FROM issue_activity WHERE issue_id = $1 AND changes IS NOT NULL AND kind <> 'issue.updated'`, issue["id"]); n != 0 {
		t.Fatalf("changes on other kinds: %d", n)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO issue_activity (workspace_id, issue_id, actor_id, kind, version)
		SELECT workspace_id, id, creator_id, 'issue.updated', version FROM issues WHERE id = $1`, other["id"]); err != nil {
		t.Fatal(err)
	}
	legacy, _ := issueRequest(t, reader, 200, "GET", workspace+"/issues/"+other["id"].(string)+"/activity", nil, "", "")
	items := legacy["items"].([]any)
	if last := items[len(items)-1].(map[string]any); last["kind"] != "issue.updated" || last["changes"] != nil {
		t.Fatalf("an entry without recorded changes: %v", last)
	}
}
