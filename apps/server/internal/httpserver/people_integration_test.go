//go:build integration

package httpserver_test

import (
	"slices"
	"testing"
	"time"
)

// ADR 0143 (QA A17-6, A08-2, A12-2): every member, admin and owner reads the names of the
// workspace's people; a guest reads only their own. Disabled accounts are listed as inactive and
// keep their assignments and person-field values.
func TestWorkspacePeople(t *testing.T) {
	t.Parallel()
	d, owner, workspace, otherWorkspace, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, otherWorkspace, "outsider@example.test", "member")
	_, disabledID := registerWorkspaceMember(t, owner, workspace, "disabled@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, disabledID, "contributor")
	grantFixture(t, owner, project, memberID, "viewer")
	people := createFieldFixture(t, owner, workspace, fieldObject{"name": "Reviewer", "kind": "multi-user", "active": true})
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": people, "required": false})
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Assigned",
		"assigneeIds": []string{ownerID, disabledID}, "customFields": []fieldObject{{"fieldId": people, "value": fieldObject{"ids": []string{disabledID}}}}}, "", "p1")
	issueRoute := workspace + "/issues/" + issue["id"].(string)
	if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET status = 'disabled' WHERE id = $1", disabledID); err != nil {
		t.Fatal(err)
	}

	list := func(c *client, query string) map[string]map[string]any {
		t.Helper()
		out := map[string]map[string]any{}
		for range 10 {
			page, _ := issueRequest(t, c, 200, "GET", workspace+"/people"+query, nil, "", "")
			for _, item := range page["items"].([]any) {
				row := item.(map[string]any)
				if row["displayName"] == "" || len(row) != 4 || row["email"] != nil || row["role"] != nil {
					t.Fatalf("person carries other fields: %v", row)
				}
				out[row["id"].(string)] = row
			}
			cursor, ok := page["nextCursor"].(string)
			if !ok {
				return out
			}
			query = "?limit=1&cursor=" + cursor
		}
		t.Fatal("paging did not end")
		return nil
	}
	everyone := []string{ownerID, memberID, guestID, disabledID}
	slices.Sort(everyone)
	for name, c := range map[string]*client{"owner": owner, "member": member} {
		for _, query := range []string{"", "?limit=1"} {
			got := list(c, query)
			ids := make([]string, 0, len(got))
			for id := range got {
				ids = append(ids, id)
			}
			slices.Sort(ids)
			if !slices.Equal(ids, everyone) {
				t.Fatalf("%s sees %v, want %v", name, ids, everyone)
			}
			if got[disabledID]["active"] != false || got[ownerID]["active"] != true || got[ownerID]["kind"] != "person" {
				t.Fatalf("%s: active flags %v", name, got)
			}
		}
	}
	if got := list(guest, ""); len(got) != 1 || got[guestID] == nil {
		t.Fatalf("guest sees %v", got)
	}
	issueRequest(t, outsider, 404, "GET", workspace+"/people", nil, "", "")
	token, _ := issueRequest(t, member, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "cli", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	if got := list(&client{t: t, srv: owner.srv, bearer: token["secret"].(string)}, ""); len(got) != len(everyone) {
		t.Fatalf("token sees %v", got)
	}

	// The disabled person's assignment and field value are still returned.
	row, _ := issueRequest(t, member, 200, "GET", issueRoute, nil, "", "")
	if got := row["assigneeIds"].([]any); !slices.Contains(got, any(disabledID)) {
		t.Fatalf("disabled assignee hidden: %v", got)
	}
	if got := issueField(row, people)["ids"].([]any); !slices.Equal(got, []any{disabledID}) {
		t.Fatalf("disabled field value hidden: %v", got)
	}
	// They stay when the issue's assignees change, but cannot be added anew.
	row, _ = issueRequest(t, owner, 200, "PATCH", issueRoute, fieldObject{"assigneeIds": []string{ownerID, disabledID, memberID}}, `"1"`, "")
	if got := row["assigneeIds"].([]any); len(got) != 3 {
		t.Fatalf("assignees after keeping the disabled one: %v", got)
	}
	issueRequest(t, owner, 200, "PATCH", issueRoute, fieldObject{"customFields": []fieldObject{{"fieldId": people,
		"value": fieldObject{"ids": []string{disabledID, ownerID}}}}}, `"2"`, "")
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Other"}, "", "p2")
	issueRequest(t, owner, 422, "PATCH", workspace+"/issues/"+other["id"].(string), fieldObject{"assigneeIds": []string{disabledID}}, `"1"`, "")
}
