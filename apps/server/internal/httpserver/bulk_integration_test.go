//go:build integration

package httpserver_test

import (
	"sync"
	"testing"
)

func bulkResults(t *testing.T, body map[string]any) map[string]map[string]any {
	t.Helper()
	out := map[string]map[string]any{}
	for _, r := range body["results"].([]any) {
		item := r.(map[string]any)
		out[item["id"].(string)] = item
	}
	return out
}

func TestBulkEdit(t *testing.T) {
	t.Parallel()
	_, owner, a, b, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	hidden := createProjectFixture(t, owner, a, "secret", "SEC", "Secret")
	grantFixture(t, owner, project, memberID, "contributor")
	label, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(project), "name": "Triage"}, "", "")
	keep, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(project), "name": "Keep"}, "", "")

	issues := a + "/issues"
	var ids []string
	for i, title := range []string{"One", "Two", "Three"} {
		row, _ := issueRequest(t, member, 201, "POST", issues, map[string]any{"projectId": leafID(project), "title": title, "labelIds": []any{keep["id"]}}, "", "c"+title)
		ids = append(ids, row["id"].(string))
		_ = i
	}
	secret, _ := issueRequest(t, owner, 201, "POST", issues, map[string]any{"projectId": leafID(hidden), "title": "Secret"}, "", "secret")
	item := func(id string, version int) map[string]any { return map[string]any{"id": id, "version": version} }
	bulk := a + "/issues/bulk"

	// Validation of the request itself.
	issueRequest(t, member, 400, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1)}, "changes": map[string]any{"priority": "high"}}, "", "")
	issueRequest(t, member, 422, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1)}, "changes": map[string]any{}}, "", "empty")
	issueRequest(t, member, 422, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1), item(ids[0], 1)}, "changes": map[string]any{"priority": "high"}}, "", "dup")
	issueRequest(t, member, 422, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1)}, "changes": map[string]any{"priority": "high", "trash": true}}, "", "trash-mix")
	many := make([]any, 101)
	for i := range many {
		many[i] = item(ids[0], i+1)
	}
	issueRequest(t, member, 422, "POST", bulk, map[string]any{"items": many, "changes": map[string]any{"priority": "high"}}, "", "too-many")
	issueRequest(t, outsider, 404, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1)}, "changes": map[string]any{"priority": "high"}}, "", "outsider")

	// Mixed results: ok, ok with a stale version, an issue the member cannot see, and an invalid transition.
	body, _ := issueRequest(t, member, 200, "POST", bulk, map[string]any{
		"items":   []any{item(ids[0], 1), item(ids[1], 9), item(secret["id"].(string), 1)},
		"changes": map[string]any{"priority": "urgent", "addLabelIds": []any{label["id"]}, "addAssigneeIds": []string{ownerID}, "dueDate": map[string]any{"value": "2027-01-15"}, "status": "todo"},
	}, "", "mixed")
	results := bulkResults(t, body)
	if body["committed"] != true || results[ids[0]]["outcome"] != "updated" {
		t.Fatalf("first item: %v", results[ids[0]])
	}
	first := results[ids[0]]["issue"].(map[string]any)
	if first["priority"] != "urgent" || first["status"] != "todo" || first["dueDate"] != "2027-01-15" || len(first["labelIds"].([]any)) != 2 || len(first["assigneeIds"].([]any)) != 1 {
		t.Fatalf("changes not applied: %v", first)
	}
	if p := results[ids[1]]["problem"].(map[string]any); results[ids[1]]["outcome"] != "failed" || p["status"] != float64(412) {
		t.Fatalf("stale item: %v", results[ids[1]])
	}
	if p := results[secret["id"].(string)]; p["outcome"] != "failed" || p["problem"].(map[string]any)["status"] != float64(404) || p["issue"] != nil {
		t.Fatalf("hidden item must look missing: %v", p)
	}
	// Replay returns the same results; a different body with the same key conflicts.
	again, _ := issueRequest(t, member, 200, "POST", bulk, map[string]any{
		"items":   []any{item(ids[0], 1), item(ids[1], 9), item(secret["id"].(string), 1)},
		"changes": map[string]any{"priority": "urgent", "addLabelIds": []any{label["id"]}, "addAssigneeIds": []string{ownerID}, "dueDate": map[string]any{"value": "2027-01-15"}, "status": "todo"},
	}, "", "mixed")
	if r := bulkResults(t, again); r[ids[0]]["outcome"] != "updated" || r[ids[0]]["issue"].(map[string]any)["version"] != first["version"] {
		t.Fatalf("replay: %v", r[ids[0]])
	}
	issueRequest(t, member, 409, "POST", bulk, map[string]any{"items": []any{item(ids[0], 1)}, "changes": map[string]any{"priority": "low"}}, "", "mixed")

	// No transition from backlog straight to active: the built-in workflow has open transitions (ADR 0093), so it moves directly.
	body, _ = issueRequest(t, member, 200, "POST", bulk, map[string]any{"items": []any{item(ids[1], 1)}, "changes": map[string]any{"status": "active"}}, "", "skip")
	if p := bulkResults(t, body)[ids[1]]; p["outcome"] != "updated" || p["issue"].(map[string]any)["status"] != "active" {
		t.Fatalf("direct move: %v", p)
	}
	// A status outside the workflow stays unavailable.
	body, _ = issueRequest(t, member, 200, "POST", bulk, map[string]any{"items": []any{item(ids[1], 2)}, "changes": map[string]any{"status": "nowhere"}}, "", "nowhere")
	if p := bulkResults(t, body)[ids[1]]; p["problem"].(map[string]any)["code"] != "transition_unavailable" {
		t.Fatalf("transition: %v", p)
	}

	// Atomic: one stale item rolls back the valid one.
	v0 := int(first["version"].(float64))
	body, _ = issueRequest(t, member, 200, "POST", bulk, map[string]any{"atomic": true,
		"items": []any{item(ids[0], v0), item(ids[2], 5)}, "changes": map[string]any{"removeLabelIds": []any{keep["id"]}, "dueDate": map[string]any{}}}, "", "atomic")
	r := bulkResults(t, body)
	if body["committed"] != false || r[ids[0]]["outcome"] != "not_applied" || r[ids[2]]["outcome"] != "failed" {
		t.Fatalf("atomic rollback: %v", body)
	}
	got, _ := issueRequest(t, member, 200, "GET", issues+"/"+ids[0], nil, "", "")
	if got["dueDate"] != "2027-01-15" || len(got["labelIds"].([]any)) != 2 {
		t.Fatalf("atomic failure must change nothing: %v", got)
	}
	body, _ = issueRequest(t, member, 200, "POST", bulk, map[string]any{"atomic": true,
		"items": []any{item(ids[0], v0), item(ids[2], 1)}, "changes": map[string]any{"removeLabelIds": []any{keep["id"]}, "dueDate": map[string]any{}}}, "", "atomic-ok")
	r = bulkResults(t, body)
	if body["committed"] != true || r[ids[0]]["issue"].(map[string]any)["dueDate"] != nil || len(r[ids[2]]["issue"].(map[string]any)["labelIds"].([]any)) != 0 {
		t.Fatalf("atomic success: %v", body)
	}

	// Two identical requests at the same moment apply once.
	cur, _ := issueRequest(t, member, 200, "GET", issues+"/"+ids[1], nil, "", "")
	version := int(cur["version"].(float64))
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			issueRequest(t, member, 200, "POST", bulk, map[string]any{"items": []any{item(ids[1], version)}, "changes": map[string]any{"priority": "high"}}, "", "same-key")
		})
	}
	wg.Wait()
	after, _ := issueRequest(t, member, 200, "GET", issues+"/"+ids[1], nil, "", "")
	if int(after["version"].(float64)) != version+1 {
		t.Fatalf("concurrent identical requests applied %v times", after["version"].(float64)-float64(version))
	}

	// Trash on its own.
	v2 := int(r[ids[2]]["issue"].(map[string]any)["version"].(float64))
	body, _ = issueRequest(t, member, 200, "POST", bulk, map[string]any{"items": []any{item(ids[2], v2)}, "changes": map[string]any{"trash": true}}, "", "trash")
	if bulkResults(t, body)[ids[2]]["outcome"] != "updated" {
		t.Fatalf("trash: %v", body)
	}
	issueRequest(t, member, 404, "GET", issues+"/"+ids[2], nil, "", "")
}
