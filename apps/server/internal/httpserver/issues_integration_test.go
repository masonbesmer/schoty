//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
)

func issueRequest(t *testing.T, c *client, want int, method, path string, body any, tag, key string) (map[string]any, *http.Response) {
	t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	if method == "GET" {
		return issueResponse(t, c, want, method, path, "", nil)
	}
	headers := map[string]string{"Origin": origin}
	if tag != "" {
		headers["If-Match"] = tag
	}
	if key != "" {
		headers["Idempotency-Key"] = key
	}
	return issueResponse(t, c, want, method, path, string(raw), headers)
}

func issueResponse(t *testing.T, c *client, want int, method, path, raw string, headers map[string]string) (map[string]any, *http.Response) {
	t.Helper()
	code, body, response := c.do(method, path, raw, headers)
	if code != want {
		t.Fatalf("%s %s: got %d (%v), want %d", method, path, code, body["code"], want)
	}
	return body, response
}

func TestIssueLifecycleMoveAliasAndTrash(t *testing.T) {
	d, owner, a, b, ownerID := bootMembershipServer(t)
	sourceUser, sourceUserID := registerWorkspaceMember(t, owner, a, "engineering@example.test", "member")
	targetUser, targetUserID := registerWorkspaceMember(t, owner, a, "product@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	outsider, outsiderID := registerWorkspaceMember(t, owner, b, "outside@example.test", "member")
	sourceTeam := createTeamFixture(t, owner, a, "engineering", "Engineering")
	targetTeam := createTeamFixture(t, owner, a, "product", "Product")
	foreignTeam := createTeamFixture(t, owner, b, "outside", "Outside")
	source := createProjectFixture(t, owner, a, sourceTeam, "engineering", "ENG", "Engineering")
	target := createProjectFixture(t, owner, a, targetTeam, "product", "PROD", "Product")
	foreign := createProjectFixture(t, owner, b, foreignTeam, "outside", "ENG", "Outside")
	putTeamFixture(t, owner, a, sourceTeam, sourceUserID, "member")
	putTeamFixture(t, owner, a, targetTeam, targetUserID, "member")
	grantFixture(t, owner, target, "userId", guestID, "viewer")
	srcLabel, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(source), "name": "Engineering"}, "", "")
	workspaceLabel, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": "Triaged"}, "", "")
	issueRequest(t, owner, 409, "POST", a+"/labels", map[string]string{"name": "triaged"}, "", "")
	issueRequest(t, sourceUser, 403, "POST", a+"/labels", map[string]string{"projectId": leafID(source), "name": "Settings"}, "", "")
	issueRequest(t, targetUser, 404, "GET", a+"/labels?projectId="+leafID(source), nil, "", "")
	labels, _ := issueRequest(t, sourceUser, 200, "GET", a+"/labels?projectId="+leafID(source), nil, "", "")
	if len(labels["items"].([]any)) != 2 {
		t.Fatal("expected both project and workspace labels")
	}
	path := a + "/issues"
	quick := map[string]any{"projectId": leafID(source), "title": "Quick"}
	issueRequest(t, sourceUser, 400, "POST", path, quick, "", "")
	issueRequest(t, sourceUser, 422, "POST", path, quick, "", "bad/key")
	issueRequest(t, outsider, 404, "POST", path, quick, "", "workspace")
	issueRequest(t, sourceUser, 404, "POST", path, map[string]any{"projectId": leafID(foreign), "title": "Foreign"}, "", "foreign")
	issueRequest(t, sourceUser, 422, "POST", path, map[string]any{"projectId": leafID(source), "title": "Rollback", "assigneeIds": []string{outsiderID}}, "", "bad-assignee")
	issueRequest(t, sourceUser, 422, "POST", path, map[string]any{"projectId": leafID(source), "title": "Workflow", "type": "unsupported"}, "", "bad-type")
	issueRequest(t, sourceUser, 422, "POST", path, map[string]any{"projectId": leafID(source), "title": "Dates", "startDate": "2026-12-10", "dueDate": "2026-12-09"}, "", "bad-date")

	input := map[string]any{
		"projectId": leafID(source), "title": "  Reproduction  ", "type": "bug", "priority": "high",
		"startDate": "2026-12-01", "dueDate": "2026-12-03",
		"description": json.RawMessage(`{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Reproduce locally"}]}]}`),
		"assigneeIds": []string{ownerID, sourceUserID}, "labelIds": []any{srcLabel["id"], workspaceLabel["id"]},
	}
	row, created := issueRequest(t, sourceUser, 201, "POST", path, input, "", "full")
	if row["key"] != "ENG-1" || row["status"] != "backlog" || row["title"] != "Reproduction" || row["type"] != "bug" ||
		row["startDate"] != "2026-12-01" || row["dueDate"] != "2026-12-03" || len(row["assigneeIds"].([]any)) != 2 ||
		len(row["labelIds"].([]any)) != 2 || created.Header.Get("ETag") != `"1"` {
		t.Fatalf("unexpected created issue: %v", row)
	}
	id := row["id"].(string)
	resource, alias := path+"/"+id, path+"/by-key/ENG-1"
	retry, _ := issueRequest(t, sourceUser, 201, "POST", path, input, "", "full")
	if retry["id"] != id {
		t.Fatal("same-key retry created another issue")
	}
	issueRequest(t, sourceUser, 409, "POST", path, quick, "", "full")
	next, _ := issueRequest(t, sourceUser, 201, "POST", path, quick, "", "quick")
	if next["key"] != "ENG-2" || next["type"] != "task" || next["status"] != "backlog" {
		t.Fatalf("incorrect quick-create defaults: %v", next)
	}
	anotherWorkspace, _ := issueRequest(t, owner, 201, "POST", b+"/issues", map[string]any{"projectId": leafID(foreign), "title": "Independent"}, "", "full")
	if anotherWorkspace["key"] != "ENG-1" || anotherWorkspace["id"] == id {
		t.Fatal("independent workspaces must have independent key spaces")
	}

	issueRequest(t, targetUser, 404, "GET", alias, nil, "", "")
	issueRequest(t, owner, 404, "GET", b+"/issues/"+id, nil, "", "")
	issueRequest(t, sourceUser, 428, "PATCH", resource, map[string]any{"title": "missing"}, "", "")
	issueRequest(t, sourceUser, 400, "PATCH", resource, map[string]any{"title": "weak"}, `W/"1"`, "")
	issueRequest(t, sourceUser, 422, "PATCH", resource, map[string]any{"status": "done"}, `"1"`, "")
	issueResponse(t, sourceUser, 413, "PATCH", resource,
		`{"title":"`+strings.Repeat("a", 1<<20)+`"}`, workspacePrecondition(`"1"`))
	issueRequest(t, sourceUser, 422, "PATCH", resource, map[string]any{
		"description": json.RawMessage(`{"type":"doc","schemaVersion":1,"content":[{"type":"image","attrs":{"src":"javascript:alert(1)"}}]}`),
	}, `"1"`, "")
	updated, _ := issueRequest(t, sourceUser, 200, "PATCH", resource, map[string]any{
		"title": "Revised", "dueDate": map[string]any{"value": nil}, "startDate": map[string]any{}, "status": "done",
	}, `"1"`, "")
	if updated["status"] != "backlog" || updated["startDate"] != nil || updated["dueDate"] != nil || updated["version"] != float64(2) {
		t.Fatalf("PATCH altered status or failed to clear dates: %v", updated)
	}
	stale, _ := issueRequest(t, sourceUser, 412, "PATCH", resource, map[string]any{"title": "stale"}, `"1"`, "")
	if stale["currentVersion"] != float64(2) {
		t.Fatal("stale issue response lacked current version")
	}

	issueRequest(t, sourceUser, 404, "POST", resource+"/move", map[string]any{"projectId": leafID(target)}, `"2"`, "private")
	issueRequest(t, owner, 404, "POST", resource+"/move", map[string]any{"projectId": leafID(foreign)}, `"2"`, "cross-workspace")
	issueRequest(t, owner, 422, "POST", resource+"/move", map[string]any{"projectId": leafID(target)}, `"2"`, "incompatible-assignee")
	issueRequest(t, owner, 422, "POST", resource+"/move", map[string]any{"projectId": leafID(target), "assigneeIds": []string{targetUserID}}, `"2"`, "incompatible-label")
	issueRequest(t, sourceUser, 409, "POST", path, input, "", "full")
	move := map[string]any{"projectId": leafID(target), "assigneeIds": []string{targetUserID}, "labelIds": []any{workspaceLabel["id"]}}
	moved, _ := issueRequest(t, owner, 200, "POST", resource+"/move", move, `"2"`, "move")
	if moved["id"] != id || moved["key"] != "PROD-1" || moved["version"] != float64(3) || len(moved["labelIds"].([]any)) != 1 {
		t.Fatalf("invalid moved issue: %v", moved)
	}
	issueRequest(t, owner, 200, "POST", resource+"/move", move, `"2"`, "move")
	issueRequest(t, sourceUser, 404, "GET", alias, nil, "", "")
	issueRequest(t, sourceUser, 404, "GET", resource, nil, "", "")
	issueRequest(t, sourceUser, 404, "GET", path+"?projectId="+leafID(target), nil, "", "")
	visible, _ := issueRequest(t, sourceUser, 200, "GET", path+"?limit=1", nil, "", "")
	if items := visible["items"].([]any); len(items) != 1 || items[0].(map[string]any)["key"] != "ENG-2" || visible["nextCursor"] != nil {
		t.Fatalf("list or cursor disclosed a private issue: %v", visible)
	}
	followUp, _ := issueRequest(t, sourceUser, 201, "POST", path, quick, "", "after-move")
	if followUp["key"] != "ENG-3" {
		t.Fatal("the source project reused a historical issue number")
	}
	issueRequest(t, sourceUser, 404, "POST", path, input, "", "full")
	resolved, _ := issueRequest(t, targetUser, 200, "GET", alias, nil, "", "")
	if resolved["id"] != id || resolved["key"] != "PROD-1" {
		t.Fatal("historical key did not resolve to the canonical issue")
	}
	issueRequest(t, guest, 403, "PATCH", resource, map[string]any{"title": "denied"}, `"3"`, "")
	issueRequest(t, outsider, 404, "GET", alias, nil, "", "")

	issueRequest(t, targetUser, 204, "DELETE", resource, nil, `"3"`, "trash")
	_, retryTrash := issueRequest(t, targetUser, 204, "DELETE", resource, nil, `"3"`, "trash")
	if retryTrash.Header.Get("ETag") != `"4"` {
		t.Fatal("trash retry did not replay the version")
	}
	issueRequest(t, owner, 404, "GET", alias, nil, "", "")
	issueRequest(t, targetUser, 404, "GET", resource, nil, "", "")
	guestTrash, _ := issueRequest(t, guest, 200, "GET", path+"?trashed=true", nil, "", "")
	if len(guestTrash["items"].([]any)) != 0 {
		t.Fatal("guest saw trashed issue")
	}
	issueRequest(t, guest, 404, "POST", resource+"/restore", nil, `"4"`, "restore")
	trash, _ := issueRequest(t, targetUser, 200, "GET", path+"?trashed=true", nil, "", "")
	if items := trash["items"].([]any); len(items) != 1 || items[0].(map[string]any)["deletedAt"] == nil {
		t.Fatal("authorized trash list did not expose the issue and timestamp")
	}
	workspaceRequest(t, owner, 200, "POST", target+"/archive", nil, workspacePrecondition(workspaceVersion(t, owner, target)))
	issueRequest(t, targetUser, 404, "POST", resource+"/restore", nil, `"4"`, "restore")
	workspaceRequest(t, owner, 200, "POST", target+"/restore", nil, workspacePrecondition(workspaceVersion(t, owner, target)))
	issueRequest(t, targetUser, 412, "POST", resource+"/restore", nil, `"3"`, "restore")
	restored, _ := issueRequest(t, targetUser, 200, "POST", resource+"/restore", nil, `"4"`, "restore")
	if restored["id"] != id || restored["key"] != "PROD-1" || restored["deletedAt"] != nil || restored["version"] != float64(5) {
		t.Fatalf("invalid restore: %v", restored)
	}
	issueRequest(t, targetUser, 200, "POST", resource+"/restore", nil, `"4"`, "restore")
	issueRequest(t, targetUser, 200, "GET", alias, nil, "", "")

	var audits, events, receipts int
	if err := d.Owner.QueryRow(t.Context(), `SELECT
		(SELECT count(*) FROM audit_events WHERE target_type = 'issue' AND target_id = $1),
		(SELECT count(*) FROM outbox_events WHERE resource_type = 'issue' AND resource_id = $1::text::uuid),
		(SELECT count(*) FROM issue_mutation_receipts WHERE issue_id = $1::text::uuid)`, id).Scan(&audits, &events, &receipts); err != nil {
		t.Fatal(err)
	}
	if audits != 5 || events != 5 || receipts != 4 {
		t.Fatalf("lifecycle idempotency: audits=%d events=%d receipts=%d", audits, events, receipts)
	}
}

func TestConcurrentIssueCreateAndStaleUpdate(t *testing.T) {
	_, owner, a, _, _ := bootMembershipServer(t)
	team := createTeamFixture(t, owner, a, "engineering", "Engineering")
	project := createProjectFixture(t, owner, a, team, "engineering", "ENG", "Engineering")
	path := a + "/issues"
	payload, _ := json.Marshal(map[string]string{"projectId": leafID(project), "title": "Concurrent"})
	const unique = 12
	var wg sync.WaitGroup
	keys := make(chan int, unique)
	duplicates := make(chan string, unique)
	for i := range unique {
		wg.Go(func() {
			row, _ := issueResponse(t, owner, 201, "POST", path, string(payload),
				map[string]string{"Origin": origin, "Idempotency-Key": fmt.Sprintf("issue-%d", i)})
			keys <- int(row["number"].(float64))
			row, _ = issueResponse(t, owner, 201, "POST", path, string(payload),
				map[string]string{"Origin": origin, "Idempotency-Key": "shared"})
			duplicates <- row["id"].(string)
		})
	}
	wg.Wait()
	close(keys)
	close(duplicates)
	seen := map[int]bool{}
	for number := range keys {
		if seen[number] || number < 1 || number > unique+1 {
			t.Fatalf("invalid allocated number %d", number)
		}
		seen[number] = true
	}
	var duplicateID string
	for id := range duplicates {
		if duplicateID != "" && id != duplicateID {
			t.Fatal("concurrent same-key requests created multiple issue IDs")
		}
		duplicateID = id
	}
	codes := make(chan int, 2)
	for _, title := range []string{"First", "Second"} {
		wg.Go(func() {
			code, _, _ := owner.do("PATCH", path+"/"+duplicateID, fmt.Sprintf(`{"title":%q}`, title), workspacePrecondition(`"1"`))
			codes <- code
		})
	}
	wg.Wait()
	close(codes)
	actual := make([]int, 0, len(codes))
	for code := range codes {
		actual = append(actual, code)
	}
	slices.Sort(actual)
	if !slices.Equal(actual, []int{200, 412}) {
		t.Fatalf("concurrent PATCH results: %v", actual)
	}

	var seenIDs []string
	filter := "?projectId=" + leafID(project) + "&limit=4"
	query := filter
	for range 5 {
		page, _ := issueRequest(t, owner, 200, "GET", path+query, nil, "", "")
		for _, entry := range page["items"].([]any) {
			seenIDs = append(seenIDs, entry.(map[string]any)["id"].(string))
		}
		cursor, ok := page["nextCursor"].(string)
		if !ok {
			break
		}
		query = filter + "&cursor=" + url.QueryEscape(cursor)
	}
	ordered := slices.IsSorted(seenIDs)
	seenIDs = slices.Compact(seenIDs)
	if !ordered || len(seenIDs) != unique+1 {
		t.Fatalf("unexpected order or number of paged issues: %v", seenIDs)
	}
}
