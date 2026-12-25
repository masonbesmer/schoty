//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

const (
	startTransition   = "e2a9bf47-af58-43a6-9e77-ecd00d53e23b"
	strictTransition  = "349cc6b7-be41-4417-be5f-955fc0941bbe"
	warningTransition = "ef0e95c0-e383-452a-ad30-b0a49d1f73b4"
)

func workflowStatus(id, category string) fieldObject {
	return fieldObject{"id": id, "name": id, "category": category, "color": "#456789"}
}

func workflowBody(initial string, statuses []fieldObject, transitions []fieldObject) fieldObject {
	return fieldObject{"name": "Issue lifecycle", "definition": fieldObject{
		"initialStatus": initial, "statuses": statuses, "transitions": transitions,
	}}
}

func draftWorkflow(t *testing.T, owner *client, workspace string, body fieldObject) string {
	t.Helper()
	row, _ := issueRequest(t, owner, 201, "POST", workspace+"/workflows", body, "", "new-flow")
	return workspace + "/workflows/" + row["id"].(string)
}

func workflowPreview(t *testing.T, owner *client, path, tag string, mappings []fieldObject) fieldObject {
	t.Helper()
	if mappings == nil {
		mappings = []fieldObject{}
	}
	row, _ := issueRequest(t, owner, 200, "POST", path+"/preview", fieldObject{"mappings": mappings}, tag, "")
	return row
}

func publishWorkflow(t *testing.T, owner *client, path, tag, key string, mappings []fieldObject) fieldObject {
	t.Helper()
	if mappings == nil {
		mappings = []fieldObject{}
	}
	plan := workflowPreview(t, owner, path, tag, mappings)
	row, _ := issueRequest(t, owner, 200, "POST", path+"/publish", fieldObject{"mappings": mappings, "previewToken": plan["previewToken"]}, tag, key)
	return row
}

func bindWorkflow(t *testing.T, owner *client, project, workflow string, version int) {
	t.Helper()
	issueRequest(t, owner, 200, "PUT", project+"/issue-types/task/workflow", fieldObject{"workflowId": leafID(workflow), "version": version}, workspaceVersion(t, owner, project), "")
}

func TestWorkflowTransitionRulesAndWarnings(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "contributor@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	private := createProjectFixture(t, owner, workspace, "security", "SEC", "Security")
	grantFixture(t, owner, project, writerID, "contributor")
	goField := createFieldFixture(t, owner, workspace, fieldObject{"name": "Authorized", "kind": "boolean", "active": true})
	details := createFieldFixture(t, owner, workspace, fieldObject{"name": "Completion notes", "kind": "short-text", "active": true})
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": goField, "required": false}, fieldObject{"fieldId": details, "required": false})

	condition := fieldObject{"kind": "or", "rules": []fieldObject{
		{"kind": "role", "role": "owner"}, {"kind": "field-equals", "fieldId": goField, "value": fieldObject{"boolean": true}},
	}}
	required := fieldObject{"kind": "field-required", "fieldId": details}
	children := fieldObject{"kind": "children-complete"}
	edges := []fieldObject{
		{"id": startTransition, "name": "Start", "from": "backlog", "to": "active", "condition": condition},
		{"id": strictTransition, "name": "Complete strictly", "from": "active", "to": "done", "validator": fieldObject{"kind": "and", "rules": []fieldObject{
			required, children, {"kind": "not", "rules": []fieldObject{{"kind": "related-status", "relation": "blocks", "category": "active"}}},
			{"kind": "no-open-blockers"},
		}}},
		{"id": warningTransition, "name": "Complete with warning", "from": "active", "to": "done", "validator": fieldObject{"kind": "and", "rules": []fieldObject{required, children}}},
	}
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("active", "active"), workflowStatus("done", "done")}
	invalid := workflowBody("backlog", statuses, []fieldObject{{"id": startTransition, "from": "backlog", "to": "active", "name": "Invalid", "validator": fieldObject{"kind": "approval"}}})
	issueRequest(t, owner, 422, "POST", workspace+"/workflows", invalid, "", "invalid")
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, edges))
	issueRequest(t, writer, 403, "GET", flow, nil, "", "")
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, project, flow, 1)

	// The refusal names the workflow whose rule needs the field (A07-8).
	if out, _ := issueRequest(t, owner, 409, "PUT", workspace+"/fields/"+goField, fieldObject{
		"definition": fieldObject{"name": "Authorized", "kind": "boolean", "active": false},
	}, `"1"`, ""); !strings.HasPrefix(fmt.Sprint(out["title"]), "A rule of the workflow \"Issue lifecycle\"") {
		t.Fatalf("field off refusal: %v", out)
	}

	parent, parentPath := createGraphIssue(t, owner, workspace, project, "Parent", nil)
	_, childPath := createGraphIssue(t, owner, workspace, project, "Child", fieldObject{"parentId": parent["id"]})
	hidden, hiddenPath := createGraphIssue(t, owner, workspace, private, "Private-blocker-title", nil)
	list, _ := issueRequest(t, writer, 200, "GET", parentPath+"/transitions", nil, "", "")
	if len(list["items"].([]any)) != 0 {
		t.Fatal("failed condition exposed a transition")
	}
	_, tag := issueRequest(t, writer, 200, "GET", parentPath, nil, "", "")
	issueRequest(t, writer, 428, "POST", parentPath+"/transition", fieldObject{"transitionId": startTransition}, "", "start")
	issueRequest(t, writer, 422, "POST", parentPath+"/transition", fieldObject{"transitionId": startTransition,
		"fields": []fieldObject{{"fieldId": goField, "value": fieldObject{"boolean": true}}}}, tag.Header.Get("ETag"), "start")
	setGo := []fieldObject{{"fieldId": goField, "value": fieldObject{"boolean": true}}}
	issueRequest(t, writer, 400, "PATCH", parentPath, fieldObject{"status": "done", "customFields": setGo}, tag.Header.Get("ETag"), "")
	row, _ := issueRequest(t, writer, 200, "PATCH", parentPath, fieldObject{"customFields": setGo}, tag.Header.Get("ETag"), "")
	if row["status"] != "backlog" {
		t.Fatal("PATCH bypassed workflow")
	}
	_, started := issueRequest(t, writer, 200, "POST", parentPath+"/transition", fieldObject{"transitionId": startTransition}, `"2"`, "start")
	issueRequest(t, writer, 200, "POST", parentPath+"/transition", fieldObject{"transitionId": startTransition}, `"2"`, "start")
	issueRequest(t, writer, 412, "POST", parentPath+"/transition", fieldObject{"transitionId": warningTransition}, `"2"`, "stale")

	issueRequest(t, owner, 201, "POST", hiddenPath+"/relations", fieldObject{"kind": "blocks", "issueId": parent["id"]}, `"1"`, "block-parent")

	fields := []fieldObject{{"fieldId": details, "value": fieldObject{"text": "Resolved"}}}
	candidate := fieldObject{"transitionId": warningTransition, "fields": fields, "acknowledgedWarnings": []string{"blocked"}}
	issueRequest(t, writer, 422, "POST", parentPath+"/transition", candidate, started.Header.Get("ETag"), "finish")
	row, _ = issueRequest(t, writer, 200, "GET", parentPath, nil, "", "")
	if row["status"] != "active" || issueField(row, details) != nil {
		t.Fatal("blocked validator did not roll back candidate field write")
	}
	issueRequest(t, owner, 200, "POST", childPath+"/transition", fieldObject{"transitionId": startTransition}, `"1"`, "start-child")
	issueRequest(t, owner, 200, "POST", childPath+"/transition", fieldObject{"transitionId": strictTransition, "fields": fields}, `"2"`, "finish-child")
	candidate["transitionId"] = strictTransition
	issueRequest(t, writer, 422, "POST", parentPath+"/transition", candidate, started.Header.Get("ETag"), "strict")
	candidate["transitionId"] = warningTransition
	delete(candidate, "acknowledgedWarnings")
	warning, _ := issueRequest(t, writer, 409, "POST", parentPath+"/transition", candidate, started.Header.Get("ETag"), "finish")
	raw, _ := json.Marshal(warning)
	if warning["code"] != "transition_warning" || !slices.Equal(warning["warnings"].([]any), []any{"blocked"}) ||
		strings.Contains(string(raw), hidden["id"].(string)) || strings.Contains(string(raw), hidden["title"].(string)) {
		t.Fatalf("incorrect or disclosing warning: %v", warning)
	}
	candidate["acknowledgedWarnings"] = []string{"blocked"}
	row, _ = issueRequest(t, writer, 200, "POST", parentPath+"/transition", candidate, started.Header.Get("ETag"), "finish")
	if row["status"] != "done" || issueField(row, details)["text"] != "Resolved" {
		t.Fatal("acknowledged transition did not commit")
	}
}

func TestWorkflowPublicationAtomicAndStalePreview(t *testing.T) {
	t.Parallel()
	d, owner, workspace, otherWorkspace, _ := bootMembershipServer(t)
	one := createProjectFixture(t, owner, workspace, "first", "FST", "First")
	two := createProjectFixture(t, owner, workspace, "second", "SND", "Second")
	base := workflowBody("backlog", []fieldObject{workflowStatus("backlog", "backlog")}, []fieldObject{})
	flow := draftWorkflow(t, owner, workspace, base)
	issueRequest(t, owner, 404, "GET", otherWorkspace+"/workflows/"+leafID(flow), nil, "", "")
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, one, flow, 1)
	bindWorkflow(t, owner, two, flow, 1)
	first, firstPath := createGraphIssue(t, owner, workspace, one, "First", nil)
	second, secondPath := createGraphIssue(t, owner, workspace, two, "Second", nil)
	issueRequest(t, owner, 204, "DELETE", secondPath, nil, `"1"`, "trash")
	issueRequest(t, owner, 200, "POST", flow+"/draft", fieldObject{}, `"2"`, "clone")
	change := workflowBody("queue", []fieldObject{workflowStatus("queue", "todo")}, []fieldObject{})
	issueRequest(t, owner, 200, "PUT", flow+"/draft", change, `"3"`, "")
	absent := workflowPreview(t, owner, flow, `"4"`, nil)
	if absent["issueCount"] != float64(2) || absent["bindingCount"] != float64(2) || !slices.Equal(absent["missingMappings"].([]any), []any{"backlog"}) {
		t.Fatalf("incorrect preview impact: %v", absent)
	}
	issueRequest(t, owner, 422, "POST", flow+"/publish", fieldObject{"mappings": []fieldObject{}, "previewToken": absent["previewToken"]}, `"4"`, "publish")
	mappings := []fieldObject{{"from": "backlog", "to": "queue"}}
	preview := workflowPreview(t, owner, flow, `"4"`, mappings)
	issueRequest(t, owner, 200, "PATCH", firstPath, fieldObject{"title": "Changed after preview"}, `"1"`, "")
	issueRequest(t, owner, 409, "POST", flow+"/publish", fieldObject{"mappings": mappings, "previewToken": preview["previewToken"]}, `"4"`, "publish")
	preview = workflowPreview(t, owner, flow, `"4"`, mappings)
	workspaceRequest(t, owner, 200, "PATCH", two, map[string]string{"name": "Changed binding project"}, workspacePrecondition(workspaceVersion(t, owner, two)))
	issueRequest(t, owner, 409, "POST", flow+"/publish", fieldObject{"mappings": mappings, "previewToken": preview["previewToken"]}, `"4"`, "publish")
	preview = workflowPreview(t, owner, flow, `"4"`, mappings)
	// Force a late write error after the version and bindings have been staged.
	_, err := d.Owner.Exec(t.Context(), `CREATE FUNCTION reject_queue_status() RETURNS trigger LANGUAGE plpgsql AS $$
	BEGIN
	  IF NEW.status='queue' AND NEW.title='Second' THEN RAISE EXCEPTION 'test publication rollback'; END IF;
	  RETURN NEW;
	END $$;
	CREATE TRIGGER reject_queue_status BEFORE UPDATE OF status ON issues
	FOR EACH ROW EXECUTE FUNCTION reject_queue_status()`)
	if err != nil {
		t.Fatal(err)
	}
	body := fieldObject{"mappings": mappings, "previewToken": preview["previewToken"]}
	issueRequest(t, owner, 500, "POST", flow+"/publish", body, `"4"`, "publish")
	row, _ := issueRequest(t, owner, 200, "GET", firstPath, nil, "", "")
	if row["status"] != "backlog" || row["version"] != float64(2) {
		t.Fatal("failed publication partially changed first issue")
	}
	var versionCount, affected int
	if err := d.Owner.QueryRow(t.Context(), `SELECT
	  (SELECT count(*) FROM workflow_versions WHERE workflow_id=$1),
	  (SELECT count(*) FROM issues WHERE id IN ($2,$3) AND status='queue')`, leafID(flow), first["id"], second["id"]).Scan(&versionCount, &affected); err != nil || versionCount != 1 || affected != 0 {
		t.Fatalf("publication did not roll back: %d %d %v", versionCount, affected, err)
	}
	if _, err := d.Owner.Exec(t.Context(), "DROP TRIGGER reject_queue_status ON issues"); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 200, "POST", flow+"/publish", body, `"4"`, "publish")
	issueRequest(t, owner, 200, "POST", flow+"/publish", body, `"4"`, "publish")
	row, _ = issueRequest(t, owner, 200, "GET", firstPath, nil, "", "")
	if row["status"] != "queue" || row["version"] != float64(3) {
		t.Fatal("publication did not migrate first issue")
	}
	row, _ = issueRequest(t, owner, 200, "POST", secondPath+"/restore", nil, `"3"`, "restore")
	if row["status"] != "queue" {
		t.Fatal("publication did not migrate the trashed issue")
	}
	versions, _ := issueRequest(t, owner, 200, "GET", flow+"/versions", nil, "", "")
	items := versions["items"].([]any)
	if len(items) != 2 || items[0].(map[string]any)["definition"].(map[string]any)["initialStatus"] != "backlog" {
		t.Fatal("prior workflow version changed")
	}
	issueRequest(t, owner, 200, "POST", flow+"/draft", fieldObject{"version": 1}, `"5"`, "rollback")
	published := publishWorkflow(t, owner, flow, `"6"`, "publish-rollback", []fieldObject{{"from": "queue", "to": "backlog"}})
	if published["latestVersion"] != float64(3) {
		t.Fatal("rollback did not create a new immutable version")
	}
	row, _ = issueRequest(t, owner, 200, "GET", firstPath, nil, "", "")
	if row["status"] != "backlog" {
		t.Fatal("rollback did not apply explicit reverse mapping")
	}
}
