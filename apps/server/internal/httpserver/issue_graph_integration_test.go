//go:build integration

package httpserver_test

import (
	"encoding/json"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

func createGraphIssue(t *testing.T, owner *client, workspace, project, title string, options fieldObject) (fieldObject, string) {
	t.Helper()
	body := fieldObject{"projectId": leafID(project), "title": title}
	for key, value := range options {
		body[key] = value
	}
	row, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", body, "", title)
	return row, workspace + "/issues/" + row["id"].(string)
}

func TestConcurrentIssueParentAndBlockerCycles(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	var issues []string
	for _, title := range []string{"Alpha", "Beta", "Gamma"} {
		_, path := createGraphIssue(t, owner, workspace, project, title, nil)
		issues = append(issues, path)
	}
	for _, mode := range []string{"parent", "blocker"} {
		t.Run(mode, func(t *testing.T) {
			type result struct {
				code    int
				problem any
			}
			var wg sync.WaitGroup
			start := make(chan struct{})
			results := make(chan result, len(issues))
			for index, issue := range issues {
				next := leafID(issues[(index+1)%len(issues)])
				tag := workspaceVersion(t, owner, issue)
				method, path, expected := "PATCH", issue, 200
				body := fieldObject{"parentId": fieldObject{"value": next}}
				if mode == "blocker" {
					method, path, expected = "POST", issue+"/relations", 201
					body = fieldObject{"kind": "blocks", "issueId": next}
				}
				raw, err := json.Marshal(body)
				if err != nil {
					t.Fatal(err)
				}
				headers := map[string]string{"Origin": origin, "If-Match": tag, "Idempotency-Key": "cycle-" + leafID(issue)}
				wg.Go(func() {
					<-start
					code, problem, _ := owner.do(method, path, string(raw), headers)
					if code == expected {
						results <- result{code: 200}
					} else {
						results <- result{code, problem["code"]}
					}
				})
			}
			close(start)
			wg.Wait()
			close(results)
			var actual []int
			for row := range results {
				actual = append(actual, row.code)
				if row.code == 409 && row.problem != "issue_graph_cycle" {
					t.Fatalf("unexpected conflict: %v", row.problem)
				}
			}
			slices.Sort(actual)
			if !slices.Equal(actual, []int{200, 200, 409}) {
				t.Fatalf("concurrent %s writes: %v", mode, actual)
			}
		})
	}
	var children, edges, events int
	if err := d.Owner.QueryRow(t.Context(), `SELECT
	  (SELECT count(*) FROM issues WHERE parent_id IS NOT NULL),
	  (SELECT count(*) FROM issue_relations WHERE removed_at IS NULL),
	  (SELECT count(*) FROM outbox_events WHERE type='issue_relation.created')`).Scan(&children, &edges, &events); err != nil {
		t.Fatal(err)
	}
	if children != 2 || edges != 2 || events != 2 {
		t.Fatalf("cycle rejection left unexpected rows: children=%d edges=%d events=%d", children, edges, events)
	}
}

func TestIssueParentRulesAndLifecycle(t *testing.T) {
	t.Parallel()
	_, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	target := createProjectFixture(t, owner, workspace, "product", "PROD", "Product")
	foreignProject := createProjectFixture(t, owner, otherWorkspace, "foreign", "FRN", "Foreign")
	foreign, _ := createGraphIssue(t, owner, otherWorkspace, foreignProject, "Foreign", nil)
	other, _ := createGraphIssue(t, owner, workspace, target, "Other", nil)

	root, rootPath := createGraphIssue(t, owner, workspace, project, "Root", fieldObject{"type": "bug"})
	child, childPath := createGraphIssue(t, owner, workspace, project, "Child", fieldObject{"parentId": root["id"]})
	sibling, siblingPath := createGraphIssue(t, owner, workspace, project, "Sibling", fieldObject{"parentId": root["id"]})
	grand, grandPath := createGraphIssue(t, owner, workspace, project, "Grandchild", fieldObject{"parentId": child["id"], "type": "story"})
	if child["type"] != "bug" || child["parentId"] != root["id"] || grand["type"] != "story" {
		t.Fatal("subtask creation did not inherit defaults or respect explicit type")
	}
	first, _ := issueRequest(t, owner, 200, "GET", rootPath+"/children?limit=1", nil, "", "")
	items := first["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != child["id"] {
		t.Fatalf("wrong direct children page: %v", first)
	}
	query := url.Values{"limit": {"1"}, "cursor": {first["nextCursor"].(string)}}
	last, _ := issueRequest(t, owner, 200, "GET", rootPath+"/children?"+query.Encode(), nil, "", "")
	if rows := last["items"].([]any); len(rows) != 1 || rows[0].(map[string]any)["id"] != sibling["id"] || last["nextCursor"] != nil {
		t.Fatalf("wrong last child page: %v", last)
	}
	for _, tc := range []struct {
		name   string
		parent any
		code   int
	}{{"foreign", foreign["id"], 404}, {"project", other["id"], 422}} {
		issueRequest(t, owner, tc.code, "POST", workspace+"/issues", fieldObject{
			"projectId": leafID(project), "title": tc.name, "parentId": tc.parent,
		}, "", tc.name)
	}
	issueRequest(t, owner, 409, "PATCH", rootPath, fieldObject{"parentId": fieldObject{"value": grand["id"]}}, `"1"`, "")
	issueRequest(t, owner, 409, "PATCH", rootPath, fieldObject{"parentId": fieldObject{"value": root["id"]}}, `"1"`, "")

	cleared, _ := issueRequest(t, owner, 200, "PATCH", siblingPath, fieldObject{"parentId": fieldObject{}}, `"1"`, "")
	if cleared["parentId"] != nil {
		t.Fatal("empty parent wrapper did not make the issue a root")
	}
	issueRequest(t, owner, 412, "PATCH", siblingPath, fieldObject{"parentId": fieldObject{"value": root["id"]}}, `"1"`, "")
	issueRequest(t, owner, 200, "PATCH", siblingPath, fieldObject{"parentId": fieldObject{"value": root["id"]}}, `"2"`, "")

	move := fieldObject{"projectId": leafID(target)}
	issueRequest(t, owner, 409, "POST", childPath+"/move", move, `"1"`, "move")
	issueRequest(t, owner, 409, "POST", rootPath+"/move", move, `"1"`, "move-root")
	badMove := fieldObject{"projectId": leafID(target), "detachHierarchy": true, "labelIds": []any{foreign["id"]}}
	issueRequest(t, owner, 422, "POST", childPath+"/move", badMove, `"1"`, "move")
	unchanged, _ := issueRequest(t, owner, 200, "GET", grandPath, nil, "", "")
	if unchanged["parentId"] != child["id"] || unchanged["version"] != float64(1) {
		t.Fatal("failed move partially detached a child")
	}
	move["detachHierarchy"] = true
	moved, _ := issueRequest(t, owner, 200, "POST", childPath+"/move", move, `"1"`, "move")
	detached, _ := issueRequest(t, owner, 200, "GET", grandPath, nil, "", "")
	if moved["parentId"] != nil || moved["projectId"] != leafID(target) || detached["parentId"] != nil || detached["version"] != float64(2) {
		t.Fatal("explicit move did not detach and version the affected hierarchy")
	}
	issueRequest(t, owner, 200, "POST", childPath+"/move", move, `"1"`, "move")

	issueRequest(t, owner, 409, "DELETE", rootPath, nil, `"1"`, "trash")
	issueRequest(t, owner, 204, "DELETE", rootPath+"?detachChildren=true", nil, `"1"`, "trash")
	issueRequest(t, owner, 404, "GET", rootPath+"/children", nil, "", "")
	detached, _ = issueRequest(t, owner, 200, "GET", siblingPath, nil, "", "")
	if detached["parentId"] != nil || detached["version"] != float64(4) {
		t.Fatal("explicit trash did not make the surviving child a root")
	}
	issueRequest(t, owner, 404, "POST", workspace+"/issues", fieldObject{
		"projectId": leafID(project), "title": "Missing parent", "parentId": root["id"],
	}, "", "trashed-parent")
	issueRequest(t, owner, 200, "POST", rootPath+"/restore", nil, `"2"`, "restore-root")
	leaf, leafPath := createGraphIssue(t, owner, workspace, project, "Leaf", fieldObject{"parentId": root["id"]})
	issueRequest(t, owner, 204, "DELETE", leafPath, nil, `"1"`, "trash-leaf")
	empty, _ := issueRequest(t, owner, 200, "GET", rootPath+"/children", nil, "", "")
	if len(empty["items"].([]any)) != 0 {
		t.Fatal("trashed child remained in live hierarchy")
	}
	restored, _ := issueRequest(t, owner, 200, "POST", leafPath+"/restore", nil, `"2"`, "restore-leaf")
	if restored["id"] != leaf["id"] || restored["parentId"] != root["id"] {
		t.Fatal("restoring a child did not retain its valid parent")
	}

	// QA A04-5: a child already in the trash neither blocks trashing its parent nor loses
	// its link; it is restored under the parent once the parent is back.
	_, leafTrashed := issueRequest(t, owner, 204, "DELETE", leafPath, nil, workspaceVersion(t, owner, leafPath), "trash-leaf-again")
	_, rootTrashed := issueRequest(t, owner, 204, "DELETE", rootPath, nil, workspaceVersion(t, owner, rootPath), "trash-root-again")
	if out, _ := issueRequest(t, owner, 409, "POST", leafPath+"/restore", nil, leafTrashed.Header.Get("ETag"), "restore-leaf-first"); out["code"] != "issue_hierarchy_conflict" {
		t.Fatalf("restoring a child of a trashed parent: %v", out)
	}
	issueRequest(t, owner, 200, "POST", rootPath+"/restore", nil, rootTrashed.Header.Get("ETag"), "restore-root-again")
	if back, _ := issueRequest(t, owner, 200, "POST", leafPath+"/restore", nil, leafTrashed.Header.Get("ETag"), "restore-leaf-again"); back["parentId"] != root["id"] {
		t.Fatalf("the child lost its parent link in the trash: %v", back)
	}
}

func TestInaccessibleIssueRelationRedaction(t *testing.T) {
	t.Parallel()
	d, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "visible", "VIS", "Visible")
	privateProject := createProjectFixture(t, owner, workspace, "hidden", "HID", "Hidden")
	foreignProject := createProjectFixture(t, owner, otherWorkspace, "foreign", "FRN", "Foreign")
	grantFixture(t, owner, project, writerID, "contributor")
	first, firstPath := createGraphIssue(t, owner, workspace, project, "Visible-first", nil)
	second, secondPath := createGraphIssue(t, owner, workspace, project, "Visible-second", nil)
	secret, secretPath := createGraphIssue(t, owner, workspace, privateProject, "Secret-title", nil)
	foreign, _ := createGraphIssue(t, owner, otherWorkspace, foreignProject, "Foreign", nil)

	add := func(c *client, a string, b any, kind, key string, code int) fieldObject {
		t.Helper()
		result, _ := issueRequest(t, c, code, "POST", a+"/relations", fieldObject{"issueId": b, "kind": kind}, workspaceVersion(t, owner, a), key)
		return result
	}
	missing := add(writer, firstPath, secret["id"], "blocks", "hidden", 404)
	if missing["code"] != "not_found" {
		t.Fatalf("hidden target produced unexpected problem %v", missing)
	}
	add(writer, firstPath, foreign["id"], "blocks", "foreign", 404)
	add(writer, firstPath, first["id"], "relates", "self", 422)
	hiddenLink := add(owner, firstPath, secret["id"], "blocks", "first-secret", 201)
	add(owner, secretPath, second["id"], "blocks", "secret-second", 201)
	cycle := add(writer, secondPath, first["id"], "blocks", "last-first", 409)
	if cycle["code"] != "issue_graph_cycle" {
		t.Fatalf("cycle error disclosed hidden path: %v", cycle)
	}
	visibleTag := workspaceVersion(t, owner, firstPath)
	visibleLink := add(writer, firstPath, second["id"], "relates", "visible", 201)
	retried, retriedResponse := issueRequest(t, writer, 201, "POST", firstPath+"/relations",
		fieldObject{"issueId": second["id"], "kind": "relates"}, visibleTag, "visible")
	if retried["id"] != visibleLink["id"] || retriedResponse.Header.Get("ETag") != workspaceVersion(t, owner, firstPath) {
		t.Fatal("create retry did not preserve the committed relation and issue version")
	}
	// A reversed symmetric relation has the same identity.
	add(writer, secondPath, first["id"], "relates", "reverse-duplicate", 409)
	add(writer, secondPath, first["id"], "duplicates", "dup", 201)
	// Duplicate edges are antisymmetric (ADR 0099): the inverse is refused from either side.
	for _, inverse := range []struct{ path, other, kind string }{{firstPath, second["id"].(string), "duplicates"}, {secondPath, first["id"].(string), "duplicated-by"}} {
		if out := add(writer, inverse.path, inverse.other, inverse.kind, "inverse-"+inverse.kind, 409); out["code"] != "issue_relation_exists" ||
			!strings.Contains(out["title"].(string), "other way round") {
			t.Fatalf("inverse duplicate %s: %v", inverse.kind, out)
		}
	}
	view, _ := issueRequest(t, writer, 200, "GET", firstPath+"/relations?limit=1", nil, "", "")
	raw, _ := json.Marshal(view)
	for _, hidden := range []string{secret["id"].(string), secret["key"].(string), secret["title"].(string), hiddenLink["id"].(string), leafID(privateProject)} {
		if strings.Contains(string(raw), hidden) {
			t.Fatalf("relation response disclosed an inaccessible endpoint: %s", raw)
		}
	}
	if items := view["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != visibleLink["id"] {
		t.Fatalf("hidden relation affected the first page: %v", view)
	}
	next, _ := issueRequest(t, writer, 200, "GET",
		firstPath+"/relations?limit=1&cursor="+url.QueryEscape(view["nextCursor"].(string)), nil, "", "")
	if rows := next["items"].([]any); len(rows) != 1 || rows[0].(map[string]any)["kind"] != "duplicated-by" || next["nextCursor"] != nil {
		t.Fatalf("incorrect inverse or pagination: %v", next)
	}
	linkPath := firstPath + "/relations/" + hiddenLink["id"].(string)
	issueRequest(t, writer, 404, "DELETE", linkPath, nil, workspaceVersion(t, owner, firstPath), "hidden")
	grant := grantFixture(t, owner, privateProject, writerID, "viewer")
	visible, _ := issueRequest(t, writer, 200, "GET", firstPath+"/relations", nil, "", "")
	if len(visible["items"].([]any)) != 3 {
		t.Fatal("viewer grant should make the related endpoint readable")
	}
	issueRequest(t, writer, 403, "DELETE", linkPath, nil, workspaceVersion(t, owner, firstPath), "read-only")
	workspaceRequest(t, owner, 204, "DELETE", privateProject+"/grants/"+grant, nil, workspacePrecondition(workspaceVersion(t, owner, privateProject)))
	view, _ = issueRequest(t, writer, 200, "GET", firstPath+"/relations", nil, "", "")
	if len(view["items"].([]any)) != 2 {
		t.Fatal("relation survived permission revocation in the same session")
	}
	// Deleting from the other endpoint works for a caller who can mutate both.
	inverse, _ := issueRequest(t, owner, 200, "GET", secretPath+"/relations?limit=1", nil, "", "")
	if edge := inverse["items"].([]any)[0].(map[string]any); edge["kind"] != "blocked-by" || edge["id"] != hiddenLink["id"] {
		t.Fatalf("incorrect blocker inverse: %v", inverse)
	}
	inversePath := secretPath + "/relations/" + hiddenLink["id"].(string)
	tag := workspaceVersion(t, owner, secretPath)
	_, removed := issueRequest(t, owner, 204, "DELETE", inversePath, nil, tag, "remove")
	_, retry := issueRequest(t, owner, 204, "DELETE", inversePath, nil, tag, "remove")
	if removed.Header.Get("ETag") != retry.Header.Get("ETag") {
		t.Fatal("delete retry did not preserve the committed version")
	}
	add(writer, secondPath, first["id"], "blocks", "last-first", 201)
	_, trashed := issueRequest(t, owner, 204, "DELETE", secondPath, nil, workspaceVersion(t, owner, secondPath), "trash-endpoint")
	afterTrash, _ := issueRequest(t, writer, 200, "GET", firstPath+"/relations", nil, "", "")
	if len(afterTrash["items"].([]any)) != 0 || afterTrash["nextCursor"] != nil {
		t.Fatal("trashed relations still affected the readable page")
	}
	issueRequest(t, owner, 200, "POST", secondPath+"/restore", nil, trashed.Header.Get("ETag"), "restore-endpoint")
	afterRestore, _ := issueRequest(t, writer, 200, "GET", firstPath+"/relations", nil, "", "")
	if len(afterRestore["items"].([]any)) != 3 {
		t.Fatal("restored endpoint did not expose its still-authorized relations")
	}
	var removals int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM outbox_events WHERE type='issue_relation.removed'`).Scan(&removals); err != nil || removals != 1 {
		t.Fatalf("retry did not preserve a single removal event: %d (%v)", removals, err)
	}
}

// Cards and rows mark an issue blocked only by an open, live blocker the reader can read (ADR 0074).
func TestIssueBlockedFlag(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "blocked@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "visible", "VIS", "Visible")
	privateProject := createProjectFixture(t, owner, workspace, "hidden", "HID", "Hidden")
	grantFixture(t, owner, project, writerID, "contributor")
	_, blockedPath := createGraphIssue(t, owner, workspace, project, "Blocked", nil)
	_, blockerPath := createGraphIssue(t, owner, workspace, project, "Blocker", nil)
	_, hiddenBlockedPath := createGraphIssue(t, owner, workspace, project, "Blocked-by-secret", nil)
	_, secretPath := createGraphIssue(t, owner, workspace, privateProject, "Secret", nil)
	relate := func(from, to, key string) {
		t.Helper()
		issueRequest(t, owner, 201, "POST", from+"/relations", fieldObject{"issueId": leafID(to), "kind": "blocks"}, workspaceVersion(t, owner, from), key)
	}
	relate(blockerPath, blockedPath, "b1")
	relate(secretPath, hiddenBlockedPath, "b2")
	blocked := func(c *client, path string) bool {
		t.Helper()
		row, _ := issueRequest(t, c, 200, "GET", path, nil, "", "")
		return row["blocked"] == true
	}
	if !blocked(writer, blockedPath) || blocked(writer, blockerPath) {
		t.Fatal("a readable open blocker should mark only the blocked issue")
	}
	if blocked(writer, hiddenBlockedPath) || !blocked(owner, hiddenBlockedPath) {
		t.Fatal("a blocker in an unreadable project must not mark the issue for that reader")
	}
	page, _ := issueRequest(t, writer, 200, "POST", workspace+"/issues/query?limit=100",
		fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(project)}}, "", "")
	marked := map[string]bool{}
	for _, item := range page["items"].([]any) {
		row := item.(map[string]any)
		marked[row["title"].(string)] = row["blocked"] == true
	}
	if !marked["Blocked"] || marked["Blocker"] || marked["Blocked-by-secret"] {
		t.Fatalf("query rows marked wrongly: %v", marked)
	}
	for i, transition := range []string{"1", "2", "3"} {
		issueRequest(t, owner, 200, "POST", blockerPath+"/transition", fieldObject{"transitionId": "00000000-0000-4000-8000-00000000000" + transition},
			issueTag(t, owner, blockerPath), "done-"+strconv.Itoa(i))
	}
	if blocked(writer, blockedPath) {
		t.Fatal("a done blocker should not mark the issue")
	}
}
