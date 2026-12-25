//go:build integration

package httpserver_test

import (
	"archive/zip"
	"bytes"
	"cmp"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	mathrand "math/rand/v2"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"schoty/internal/httpserver"
)

// rawRequest sends a body with the owner's session and returns the status and body.
func rawRequest(t *testing.T, c *client, method, path, contentType string, body []byte) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, c.srv.URL+path, bytes.NewReader(body))
	req.Header.Set("Cookie", c.cookie)
	req.Header.Set("Origin", origin)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out
}

// rezip rewrites an archive: edit returns the new content of an entry, or nil to drop it.
func rezip(t *testing.T, in []byte, edit func(name string, data []byte) []byte, extra map[string][]byte) []byte {
	t.Helper()
	r, err := zip.NewReader(bytes.NewReader(in), int64(len(in)))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, f := range r.File {
		rc, _ := f.Open()
		data, _ := io.ReadAll(rc)
		rc.Close()
		if data = edit(f.Name, data); data == nil {
			continue
		}
		e, _ := w.Create(f.Name)
		_, _ = e.Write(data)
	}
	for name, data := range extra {
		e, _ := w.Create(name)
		_, _ = e.Write(data)
	}
	_ = w.Close()
	return out.Bytes()
}

func TestWorkspaceArchiveRoundTrip(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	owner := f.owner
	a := f.issuePath[:strings.Index(f.issuePath, "/issues/")]
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	leaver, leaverID := registerWorkspaceMember(t, owner, a, "leaver@example.test", "admin")
	projects, _ := issueRequest(t, owner, 200, "GET", a+"/projects", nil, "", "")
	var project string
	for _, p := range projects["items"].([]any) {
		if p.(map[string]any)["key"] == "OPS" {
			project = a + "/projects/" + p.(map[string]any)["id"].(string)
		}
	}
	grantFixture(t, owner, project, memberID, "contributor")
	// A second, incompressible file takes the archive past the 1 MiB JSON body limit.
	big := make([]byte, 900_000)
	_, _ = rand.Read(big)
	row, _ := issueRequest(t, owner, 201, "POST", f.issuePath+"/attachments/initiate", attachmentInput("big.bin", big), `"1"`, "big")
	asset := f.issuePath + "/attachments/" + row["id"].(string)
	uploadFixture(t, owner, asset, `"1"`, big, 200)
	issueRequest(t, owner, 200, "POST", asset+"/complete", nil, `"2"`, "big-done")
	issue, _ := issueRequest(t, owner, 200, "GET", f.issuePath, nil, "", "")
	issueRequest(t, leaver, 201, "POST", f.issuePath+"/comments", fieldObject{"body": document(paragraph(richText("From someone who left")))},
		`"`+jsonNumber(issue["version"])+`"`, "leaver-comment")
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+leaverID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	tpl, _ := issueRequest(t, owner, 201, "POST", project+"/templates", map[string]any{"name": "Weekly", "type": "task", "title": "Weekly review", "assigneeIds": []string{memberID}}, "", "")
	issueRequest(t, owner, 201, "POST", project+"/recurrences", map[string]any{"templateId": tpl["id"], "frequency": "weekly", "startDate": "2026-01-05", "time": "09:00", "timeZone": "UTC"}, "", "")

	// A custom workflow bound to the project: its binding row must load after the workflow.
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("review", "active"), workflowStatus("done", "done")}
	edges := []fieldObject{{"id": "00000000-0000-4000-8000-0000000000a1", "name": "Review", "from": "backlog", "to": "review"},
		{"id": "00000000-0000-4000-8000-0000000000a2", "name": "Finish", "from": "review", "to": "done"}}
	flow := draftWorkflow(t, owner, a, workflowBody("backlog", statuses, edges))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, project, flow, 1)

	// A milestone (V3-4) with the issue in it.
	ms, _ := issueRequest(t, owner, 201, "POST", project+"/milestones", fieldObject{"name": "1.0"}, "", "")
	current, _ := issueRequest(t, owner, 200, "GET", f.issuePath, nil, "", "")
	issueRequest(t, owner, 200, "PATCH", f.issuePath, fieldObject{"milestoneId": fieldObject{"value": ms["id"]}}, `"`+jsonNumber(current["version"])+`"`, "")
	// Dashboards (V5-2): the workspace one is exported with its view reference remapped, the
	// personal one and the personal view it uses are not.
	shared, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Shared", "scope": "workspace", "query": fieldObject{}}, "", "shared-view")
	private, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Private", "scope": "personal", "query": fieldObject{}}, "", "private-view")
	issueRequest(t, owner, 201, "POST", a+"/dashboards", fieldObject{"name": "Company", "scope": "workspace", "widgets": []fieldObject{
		{"kind": "view_count", "viewId": shared["id"], "x": 0, "y": 0, "w": 6, "h": 2},
		{"kind": "view_count", "viewId": private["id"], "x": 6, "y": 0, "w": 6, "h": 2}}}, "", "")
	issueRequest(t, owner, 201, "POST", a+"/dashboards", fieldObject{"name": "Mine", "scope": "personal", "widgets": []any{}}, "", "")
	projectBoard, _ := issueRequest(t, owner, 201, "POST", a+"/dashboards", fieldObject{"name": "Ops board", "scope": "project", "scopeId": leafID(project),
		"widgets": []fieldObject{{"kind": "my_work", "x": 0, "y": 0, "w": 4, "h": 4}}}, "", "")
	// An issue referencing OPS-1 from its description and a comment, with a checklist (V8-1):
	// the reference index is not exported and is rebuilt from the imported documents.
	opsRef := paragraph(fieldObject{"type": "issueRef", "attrs": fieldObject{"id": issue["id"]}})
	linked, _ := issueRequest(t, owner, 201, "POST", a+"/issues", fieldObject{"projectId": leafID(project), "title": "Linked", "description": document(opsRef,
		fieldObject{"type": "taskList", "content": []fieldObject{{"type": "taskItem", "attrs": fieldObject{"checked": true}, "content": []fieldObject{paragraph(richText("x"))}}}})}, "", "linked")
	linkedComment, _ := issueRequest(t, owner, 201, "POST", a+"/issues/"+linked["id"].(string)+"/comments", fieldObject{"body": document(opsRef)}, `"1"`, "linked-comment")
	code, archive := rawRequest(t, owner, "GET", a+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("archive export: %d %s", code, archive)
	}
	if code, _ := rawRequest(t, member, "GET", a+"/export?format=archive", "", nil); code != 403 {
		t.Fatalf("member archive export: %d", code)
	}

	// Only instance administrators import.
	if code, _ := rawRequest(t, member, "POST", "/api/v4/workspaces/import?slug=nope&name=Nope", "application/zip", archive); code != 403 {
		t.Fatalf("member import: %d", code)
	}
	code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=imported&name=Imported", "application/zip", archive)
	if code != 201 {
		t.Fatalf("import: %d %s", code, body)
	}
	var result struct {
		Workspace struct{ ID string }            `json:"workspace"`
		Rows      map[string]int                 `json:"rows"`
		Matched   int                            `json:"matchedMembers"`
		Accounts  []struct{ Email, Role string } `json:"matchedAccounts"`
	}
	mustDecode(t, body, &result)
	b := "/api/v4/workspaces/" + result.Workspace.ID
	if len(archive) <= 1<<20 {
		t.Fatalf("archive should exceed 1 MiB, is %d bytes", len(archive))
	}
	if result.Rows["issues"] != 2 || result.Rows["issue_references"] != 0 || result.Rows["issue_attachments"] != 2 || result.Rows["issue_comments"] != 3 || result.Matched != 2 {
		t.Fatalf("import result: %s", body)
	}
	// The people who now have access are named with their role: the importer is an owner whatever the archive says.
	roles := map[string]string{}
	for _, account := range result.Accounts {
		roles[account.Email] = account.Role
	}
	if len(roles) != 2 || roles["member@example.test"] != "member" || roles["owner@example.com"] != "owner" {
		t.Fatalf("matched accounts: %s", body)
	}
	// Same data, new identities; the member keeps access, the source is untouched.
	copied, _ := issueRequest(t, member, 200, "GET", b+"/issues/by-key/OPS-1", nil, "", "")
	if copied["title"] != "Restorable" || copied["id"] == issue["id"] || copied["milestoneId"] == nil || copied["milestoneId"] == ms["id"] || result.Rows["milestones"] != 1 {
		t.Fatalf("copied issue: %v", copied)
	}
	refs, _ := issueRequest(t, member, 200, "GET", b+"/issues/"+copied["id"].(string)+"/referenced-by", nil, "", "")
	if items := refs["items"].([]any); len(items) != 2 || items[0].(map[string]any)["source"] != "comment" || items[1].(map[string]any)["source"] != "description" ||
		items[0].(map[string]any)["issueId"] != items[1].(map[string]any)["issueId"] || items[0].(map[string]any)["issueId"] == linked["id"] {
		t.Fatalf("imported references: %v", refs)
	}
	copiedLinked := refs["items"].([]any)[1].(map[string]any)["issueId"].(string)
	imported, _ := issueRequest(t, member, 200, "GET", b+"/issues/"+copiedLinked, nil, "", "")
	importedComments, _ := issueRequest(t, member, 200, "GET", b+"/issues/"+copiedLinked+"/comments", nil, "", "")
	commentID := importedComments["items"].([]any)[0].(map[string]any)["id"]
	if imported["title"] != "Linked" || checklistOf(imported) != "1/1" || !strings.Contains(fmt.Sprint(imported["description"]), copied["id"].(string)) ||
		refs["items"].([]any)[0].(map[string]any)["commentId"] != commentID || commentID == linkedComment["id"] {
		t.Fatalf("imported referencing issue: %v %v", imported, importedComments)
	}
	boards, _ := issueRequest(t, member, 200, "GET", b+"/dashboards", nil, "", "")
	var board, copiedBoard map[string]any
	for _, item := range boards["items"].([]any) {
		if row := item.(map[string]any); row["scope"] == "project" {
			copiedBoard = row
		} else {
			board = row
		}
	}
	if len(boards["items"].([]any)) != 2 || result.Rows["dashboards"] != 2 || board == nil || copiedBoard == nil ||
		copiedBoard["scopeId"] == projectBoard["scopeId"] || copiedBoard["scopeId"] != copied["projectId"] || copiedBoard["name"] != "Ops board" {
		t.Fatalf("imported dashboards: %v (project %v)", boards, copied["projectId"])
	}
	views, _ := issueRequest(t, member, 200, "GET", b+"/views", nil, "", "")
	var importedView any
	for _, item := range views["items"].([]any) {
		if view := item.(map[string]any); view["name"] == "Shared" {
			importedView = view["id"]
		}
	}
	if board["name"] != "Company" || importedView == nil ||
		board["widgets"].([]any)[0].(map[string]any)["viewId"] != importedView || board["widgets"].([]any)[0].(map[string]any)["viewId"] == shared["id"] {
		t.Fatalf("imported dashboard view reference: %v %v", board, views)
	}
	data, _ := issueRequest(t, member, 200, "GET", b+"/dashboards/"+board["id"].(string)+"/data?timeZone=UTC", nil, "", "")
	if w := data["widgets"].([]any); w[0].(map[string]any)["status"] != "ok" || w[1].(map[string]any)["status"] != "forbidden" {
		t.Fatalf("imported dashboard data: %v", data)
	}
	comments, _ := issueRequest(t, member, 200, "GET", b+"/issues/"+copied["id"].(string)+"/comments", nil, "", "")
	if len(comments["items"].([]any)) != 2 {
		t.Fatalf("comments: %v", comments)
	}
	attachments, _ := issueRequest(t, member, 200, "GET", b+"/issues/"+copied["id"].(string)+"/attachments", nil, "", "")
	items := attachments["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("attachments: %v", attachments)
	}
	for _, item := range items {
		want := f.assetBytes
		if item.(map[string]any)["name"] == "big.bin" {
			want = big
		}
		code, data := rawRequest(t, member, "GET", b+"/issues/"+copied["id"].(string)+"/attachments/"+item.(map[string]any)["id"].(string)+"/content", "", nil)
		if code != 200 || !bytes.Equal(data, want) {
			t.Fatalf("attachment bytes: %d (%d bytes)", code, len(data))
		}
	}
	rules, _ := issueRequest(t, owner, 200, "GET", b+"/projects/"+copied["projectId"].(string)+"/recurrences", nil, "", "")
	if r := rules["items"].([]any); len(r) != 1 || r[0].(map[string]any)["state"] != "paused" {
		t.Fatalf("recurrence must arrive paused: %v", rules)
	}
	types, _ := issueRequest(t, owner, 200, "GET", b+"/projects/"+copied["projectId"].(string)+"/issue-types", nil, "", "")
	bound := false
	for _, item := range types["items"].([]any) {
		cfg := item.(map[string]any)
		if cfg["type"].(map[string]any)["key"] == "task" {
			for _, st := range cfg["statuses"].([]any) {
				bound = bound || st.(map[string]any)["id"] == "review"
			}
		}
	}
	if !bound {
		t.Fatalf("custom workflow binding not imported: %v", types)
	}
	if src, _ := issueRequest(t, owner, 200, "GET", f.issuePath, nil, "", ""); src["title"] != "Restorable" {
		t.Fatal("source changed")
	}
	// The same archive imports again under another slug; the slug must be free.
	if code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=imported-again&name=Again", "application/zip", archive); code != 201 {
		t.Fatalf("second import: %d %s", code, body)
	}
	if code, _ := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=imported&name=Dup", "application/zip", archive); code != 409 {
		t.Fatalf("taken slug: %d", code)
	}

	// Hostile or damaged archives create nothing.
	workspaces, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	var other string
	for _, o := range workspaces["items"].([]any) {
		if id := o.(map[string]any)["id"].(string); !strings.Contains(a, id) && !strings.Contains(b, id) {
			other = "/api/v4/workspaces/" + id
			break
		}
	}
	_, strangerID := registerWorkspaceMember(t, owner, other, "stranger@example.test", "member")
	foreignProject := leafID(createProjectFixture(t, owner, other, "foreign", "FOREIGN", "Foreign"))
	workspacesBefore, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	bad := map[string][]byte{
		"tampered file": rezip(t, archive, func(name string, data []byte) []byte {
			if strings.HasPrefix(name, "attachments/") {
				data[0] ^= 0xff
			}
			return data
		}, nil),
		"extra entry": rezip(t, archive, func(_ string, d []byte) []byte { return d }, map[string][]byte{"../evil": []byte("x")}),
		"missing file": rezip(t, archive, func(name string, d []byte) []byte {
			if strings.HasPrefix(name, "attachments/") {
				return nil
			}
			return d
		}, nil),
		"no footer": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				lines := bytes.Split(bytes.TrimSpace(d), []byte("\n"))
				return bytes.Join(lines[:len(lines)-1], []byte("\n"))
			}
			return d
		}, nil),
		"other schema": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return bytes.Replace(d, []byte(`"schemaVersion":`), []byte(`"schemaVersion":1`), 1)
			}
			return d
		}, nil),
		"foreign reference": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				// Point the rows under a project at a real project of another workspace.
				return regexp.MustCompile(`"project_id":"[0-9a-f-]{36}"`).ReplaceAllLiteral(d, []byte(`"project_id":"`+foreignProject+`"`))
			}
			return d
		}, nil),
		"not a zip": []byte("hello"),
		"invalid dashboard widget": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return regexp.MustCompile(`"kind": ?"my_work"`).ReplaceAll(d, []byte(`"kind": "chart"`))
			}
			return d
		}, nil),
		"invalid view background": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return regexp.MustCompile(`"grouping": ?"none"`).ReplaceAll(d, []byte(`"grouping": "none", "background": "neon"`))
			}
			return d
		}, nil),
		// Non-canonical spellings would keep the archive's ids unmapped (V9 FS-5).
		"uppercase row id": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return upperFirst(d, `"id":"([0-9a-f-]{36})"`)
			}
			return d
		}, nil),
		"uppercase reference": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return upperFirst(d, `"issue_id":"([0-9a-f-]{36})"`)
			}
			return d
		}, nil),
		"braced reference": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return regexp.MustCompile(`"project_id":"([0-9a-f-]{36})"`).ReplaceAll(d, []byte(`"project_id":"{$1}"`))
			}
			return d
		}, nil),
		// Unfinished uploads would hold quota forever.
		"attachment not ready": rezip(t, archive, func(name string, d []byte) []byte {
			if name != "export.ndjson" {
				return d
			}
			lines := bytes.Split(d, []byte("\n"))
			for i, l := range lines {
				if bytes.Contains(l, []byte(`"table":"issue_attachments"`)) {
					lines[i] = bytes.Replace(l, []byte(`"state":"ready"`), []byte(`"state":"deleting"`), 1)
					break
				}
			}
			return bytes.Join(lines, []byte("\n"))
		}, nil),
		"unlisted account": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				// Make an existing account outside the archive a member of the new workspace.
				return bytes.Replace(d, []byte(`"user_id":"`+memberID+`"`), []byte(`"user_id":"`+strangerID+`"`), 1)
			}
			return d
		}, nil),
	}
	for name, payload := range bad {
		code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=bad-one&name=Bad", "application/zip", payload)
		if code != 422 {
			t.Errorf("%s: got %d %s", name, code, body)
			continue
		}
		// The refusal is in sentences for the person importing, without the database's words (QA P24-002).
		var refusal struct{ Code, Title, Detail string }
		mustDecode(t, body, &refusal)
		text := cmp.Or(refusal.Detail, refusal.Title)
		if refusal.Code != "invalid_archive" || !regexp.MustCompile(`^[A-Z].*\.$`).MatchString(text) || strings.Contains(text, "SQLSTATE") || strings.Contains(text, "constraint") {
			t.Errorf("%s: refusal %s", name, body)
		}
		if name == "other schema" && !strings.HasPrefix(text, "This archive was made by a newer version of Schoty") {
			t.Errorf("%s: refusal %s", name, body)
		}
	}
	workspacesAfter, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	if len(workspacesAfter["items"].([]any)) != len(workspacesBefore["items"].([]any)) {
		t.Fatal("a failed import left a workspace behind")
	}

	// Markdown export of one issue.
	code, md := rawRequest(t, member, "GET", b+"/issues/"+copied["id"].(string)+"/markdown", "", nil)
	if code != 200 || !strings.HasPrefix(string(md), "# OPS-1: Restorable") || !strings.Contains(string(md), "Survives restore") ||
		!strings.Contains(string(md), "From someone who left") {
		t.Fatalf("markdown: %d %s", code, md)
	}
	if code, _ := rawRequest(t, member, "GET", a+"/issues/"+issue["id"].(string)+"/markdown", "", nil); code != 200 {
		t.Fatal("member reads source markdown")
	}
}

// upperFirst upper-cases the first group of the first match of pattern in d.
func upperFirst(d []byte, pattern string) []byte {
	loc := regexp.MustCompile(pattern).FindSubmatchIndex(d)
	if loc == nil {
		return d
	}
	return slices.Concat(d[:loc[2]], bytes.ToUpper(d[loc[2]:loc[3]]), d[loc[3]:])
}

func jsonNumber(v any) string { return strconv.FormatFloat(v.(float64), 'f', -1, 64) }

func mustDecode(t *testing.T, raw []byte, v any) {
	t.Helper()
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
}

func TestImportLimitsAndMarkdownRedaction(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{ImportMaxBytes: 64 << 10})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	body := bytes.Repeat([]byte("x"), 100<<10)
	// Everyone but instance administrators is refused before the upload is read.
	if code, _ := rawRequest(t, member, "POST", "/api/v4/workspaces/import?slug=x1&name=X", "application/zip", body); code != 403 {
		t.Fatalf("member import: %d", code)
	}
	if code, _ := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=x1&name=X", "text/plain", body); code != 415 {
		t.Fatalf("content type: %d", code)
	}
	if code, _ := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=x1&name=X", "application/zip", body); code != 413 {
		t.Fatalf("oversized upload: %d", code)
	}
	// A small ZIP whose export expands past the limit is refused without reading it all.
	var bomb bytes.Buffer
	w := zip.NewWriter(&bomb)
	e, _ := w.Create("export.ndjson")
	_, _ = e.Write(bytes.Repeat([]byte(`{"kind":"row","table":"labels","row":{}}`+"\n"), 20_000))
	_ = w.Close()
	if bomb.Len() > 64<<10 {
		t.Fatalf("bomb fixture too large: %d", bomb.Len())
	}
	if code, out := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=x1&name=X", "application/zip", bomb.Bytes()); code != 422 ||
		!strings.Contains(string(out), "larger than this server accepts") {
		t.Fatalf("expanding archive: %d %s", code, out)
	}

	// Markdown hides references the reader cannot see, like every other read.
	openProject := createProjectFixture(t, owner, a, "open", "OPN", "Open")
	secretProject := createProjectFixture(t, owner, a, "secret", "SEC", "Secret")
	grantFixture(t, owner, openProject, memberID, "contributor")
	hidden, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(secretProject), "title": "Hidden"}, "", "h")
	ref := fieldObject{"type": "issueRef", "attrs": fieldObject{"id": hidden["id"], "key": "SEC-1"}}
	visible, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(openProject), "title": "Visible",
		"description": document(paragraph(richText("Duplicate of "), ref))}, "", "v")
	path := a + "/issues/" + visible["id"].(string) + "/markdown"
	if code, md := rawRequest(t, owner, "GET", path, "", nil); code != 200 || !strings.Contains(string(md), "SEC-1") {
		t.Fatalf("owner markdown: %d %s", code, md)
	}
	if code, md := rawRequest(t, member, "GET", path, "", nil); code != 200 || strings.Contains(string(md), "SEC") {
		t.Fatalf("member markdown leaks the hidden reference: %d %s", code, md)
	}

	// Milestone, parent and relations (ADR 0099); a relation to an unreadable issue is left out.
	ms, _ := issueRequest(t, owner, 201, "POST", openProject+"/milestones", fieldObject{"name": "Release 1.0"}, "", "")
	parent, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(openProject), "title": "Epic *one*"}, "", "p")
	blocker, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(openProject), "title": "Blocker"}, "", "b")
	child, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(openProject), "title": "Child",
		"parentId": parent["id"], "milestoneId": ms["id"]}, "", "c")
	childPath := a + "/issues/" + child["id"].(string)
	for i, rel := range []fieldObject{{"issueId": blocker["id"], "kind": "blocked-by"}, {"issueId": visible["id"], "kind": "relates"}, {"issueId": hidden["id"], "kind": "duplicates"}} {
		issueRequest(t, owner, 201, "POST", childPath+"/relations", rel, workspaceVersion(t, owner, childPath), "rel-"+strconv.Itoa(i))
	}
	code, md := rawRequest(t, member, "GET", childPath+"/markdown", "", nil)
	for _, want := range []string{"- **Milestone:** Release 1.0\n", "- **Parent:** OPN-2: Epic \\*one\\*\n", "\n## Relations\n\n",
		"- Blocked by OPN-3: Blocker\n", "- Related to OPN-1: Visible\n"} {
		if code != 200 || !strings.Contains(string(md), want) {
			t.Fatalf("member markdown lacks %q: %d %s", want, code, md)
		}
	}
	if strings.Contains(string(md), "SEC") || strings.Contains(string(md), "Hidden") || strings.Contains(string(md), "Duplicates") {
		t.Fatalf("member markdown shows a relation to an unreadable issue: %s", md)
	}
	if _, md := rawRequest(t, owner, "GET", childPath+"/markdown", "", nil); !strings.Contains(string(md), "- Duplicates SEC-1: Hidden\n") {
		t.Fatalf("owner markdown lacks the relation: %s", md)
	}
}

// exportRows returns the rows of one table in an archive's export.ndjson, in file order.
func exportRows(t *testing.T, archive []byte, table string) []map[string]any {
	t.Helper()
	var rows []map[string]any
	rezip(t, archive, func(name string, d []byte) []byte {
		if name == "export.ndjson" {
			for _, l := range bytes.Split(bytes.TrimSpace(d), []byte("\n")) {
				var line struct {
					Table string         `json:"table"`
					Row   map[string]any `json:"row"`
				}
				mustDecode(t, l, &line)
				if line.Table == table {
					rows = append(rows, line.Row)
				}
			}
		}
		return d
	}, nil)
	return rows
}

// reorderRows rewrites export.ndjson so the rows of each named table come in reverse order.
func reorderRows(t *testing.T, archive []byte, tables ...string) []byte {
	t.Helper()
	return rezip(t, archive, func(name string, d []byte) []byte {
		if name != "export.ndjson" {
			return d
		}
		lines := bytes.Split(bytes.TrimSpace(d), []byte("\n"))
		for _, table := range tables {
			var at []int
			for i, l := range lines {
				if bytes.Contains(l, []byte(`"table":"`+table+`"`)) {
					at = append(at, i)
				}
			}
			for i, j := 0, len(at)-1; i < j; i, j = i+1, j-1 {
				lines[at[i]], lines[at[j]] = lines[at[j]], lines[at[i]]
			}
		}
		return bytes.Join(lines, []byte("\n"))
	}, nil)
}

// A workspace archive lists parents before children however the rows lie on disk, and an
// archive that lists children first (made by an earlier build) still imports (A12-1).
func TestWorkspaceArchiveParentOrder(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	owner := f.owner
	a := f.issuePath[:strings.Index(f.issuePath, "/issues/")]
	project := createProjectFixture(t, owner, a, "tree", "TREE", "Tree")
	other := createProjectFixture(t, owner, a, "side", "SIDE", "Side")
	// Created leaf first, so id order is the reverse of the hierarchy: a chain of five levels.
	var chain []fieldObject
	var paths []string
	for i := range 5 {
		row, path := createGraphIssue(t, owner, a, project, "Level"+strconv.Itoa(4-i), nil)
		chain, paths = append(chain, row), append(paths, path)
	}
	for i := range 4 {
		issueRequest(t, owner, 200, "PATCH", paths[i], fieldObject{"parentId": fieldObject{"value": chain[i+1]["id"]}}, workspaceVersion(t, owner, paths[i]), "")
	}
	// The epic is edited after its sub-issues exist, as in the report.
	issueRequest(t, owner, 200, "PATCH", paths[4], fieldObject{"title": "Level0 (edited)"}, workspaceVersion(t, owner, paths[4]), "")
	sideIssue, _ := createGraphIssue(t, owner, a, other, "Elsewhere", nil)
	root, _ := issueRequest(t, owner, 201, "POST", paths[4]+"/comments", fieldObject{"body": document(paragraph(richText("Thread")))}, workspaceVersion(t, owner, paths[4]), "root")
	reply, _ := issueRequest(t, owner, 201, "POST", paths[4]+"/comments", fieldObject{"parentId": root["id"], "body": document(paragraph(richText("Reply")))}, workspaceVersion(t, owner, paths[4]), "reply")
	issueRequest(t, owner, 200, "PATCH", paths[4]+"/comments/"+root["id"].(string), fieldObject{"body": document(paragraph(richText("Thread (edited)")))}, `"1"`, "")

	code, archive := rawRequest(t, owner, "GET", a+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("archive export: %d %s", code, archive)
	}
	for _, table := range []string{"issues", "issue_comments"} {
		seen := map[any]bool{}
		for _, row := range exportRows(t, archive, table) {
			if p := row["parent_id"]; p != nil && !seen[p] {
				t.Fatalf("%s: %v comes before its parent %v", table, row["id"], p)
			}
			seen[row["id"]] = true
		}
	}

	imports := map[string][]byte{"exported": archive, "children first": reorderRows(t, archive, "issues", "issue_comments")}
	if rows := exportRows(t, imports["children first"], "issues"); rows[0]["parent_id"] == nil {
		t.Fatal("the reordered archive should start with a sub-issue")
	}
	for i, name := range []string{"exported", "children first"} {
		code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=tree-"+strconv.Itoa(i)+"&name=Tree", "application/zip", imports[name])
		if code != 201 {
			t.Fatalf("%s: import: %d %s", name, code, body)
		}
		var result struct {
			Workspace struct{ ID string } `json:"workspace"`
		}
		mustDecode(t, body, &result)
		b := "/api/v4/workspaces/" + result.Workspace.ID
		parent := ""
		for level := range 5 {
			got, _ := issueRequest(t, owner, 200, "GET", b+"/issues/by-key/TREE-"+strconv.Itoa(5-level), nil, "", "")
			if want := "Level" + strconv.Itoa(level); !strings.HasPrefix(got["title"].(string), want) ||
				(parent == "") != (got["parentId"] == nil) || parent != "" && got["parentId"] != parent {
				t.Fatalf("%s: level %d: %v (parent %q)", name, level, got, parent)
			}
			parent = got["id"].(string)
		}
		epic, _ := issueRequest(t, owner, 200, "GET", b+"/issues/by-key/TREE-5", nil, "", "")
		threads, _ := issueRequest(t, owner, 200, "GET", b+"/issues/"+epic["id"].(string)+"/comments", nil, "", "")
		if len(threads["items"].([]any)) != 1 {
			t.Fatalf("%s: comment threads: %v", name, threads)
		}
		copiedRoot := threads["items"].([]any)[0].(map[string]any)
		replies, _ := issueRequest(t, owner, 200, "GET", b+"/issues/"+epic["id"].(string)+"/comments?parentId="+copiedRoot["id"].(string), nil, "", "")
		if items := replies["items"].([]any); len(items) != 1 || copiedRoot["id"] == root["id"] ||
			items[0].(map[string]any)["parentId"] != copiedRoot["id"] || items[0].(map[string]any)["id"] == reply["id"] {
			t.Fatalf("%s: comment replies: %v", name, replies)
		}
	}

	// Waiting for a parent does not relax the checks: a parent that is not in the archive, in
	// another project, or a cycle still refuses the archive and creates nothing.
	workspaces, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	var foreignIssue string
	for _, o := range workspaces["items"].([]any) {
		if id := o.(map[string]any)["id"].(string); !strings.Contains(a, id) && foreignIssue == "" {
			w := "/api/v4/workspaces/" + id
			row, _ := createGraphIssue(t, owner, w, createProjectFixture(t, owner, w, "foreign", "FOREIGN", "Foreign"), "Foreign", nil)
			foreignIssue = row["id"].(string)
		}
	}
	if foreignIssue == "" {
		t.Fatal("no second workspace for the foreign parent")
	}
	sideID, leafIssue, midIssue, topIssue := sideIssue["id"].(string), chain[0]["id"].(string), chain[1]["id"].(string), chain[4]["id"].(string)
	setParent := func(of, parent string) []byte {
		return rezip(t, imports["children first"], func(name string, d []byte) []byte {
			if name != "export.ndjson" {
				return d
			}
			lines := bytes.Split(d, []byte("\n"))
			for i, l := range lines {
				if bytes.Contains(l, []byte(`"table":"issues"`)) && bytes.Contains(l, []byte(`"id":"`+of+`"`)) {
					lines[i] = regexp.MustCompile(`"parent_id":(null|"[0-9a-f-]{36}")`).ReplaceAll(l, []byte(`"parent_id":`+parent))
				}
			}
			return bytes.Join(lines, []byte("\n"))
		}, nil)
	}
	workspacesBefore, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	for name, payload := range map[string][]byte{
		"unknown parent":              setParent(leafIssue, `"0190d9a4-1c2b-7d3e-8f40-123456789abc"`),
		"parent in another workspace": setParent(leafIssue, `"`+foreignIssue+`"`),
		"parent in another project":   setParent(leafIssue, `"`+sideID+`"`),
		"cycle":                       setParent(topIssue, `"`+midIssue+`"`),
		"own parent":                  setParent(leafIssue, `"`+leafIssue+`"`),
		"comment reply without its thread": rezip(t, archive, func(name string, d []byte) []byte {
			if name == "export.ndjson" {
				return bytes.ReplaceAll(d, []byte(`"parent_id":"`+root["id"].(string)+`"`), []byte(`"parent_id":"`+reply["id"].(string)+`"`))
			}
			return d
		}, nil),
	} {
		code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=tree-bad&name=Bad", "application/zip", payload)
		if code != 422 {
			t.Errorf("%s: got %d %s", name, code, body)
		}
		// ADR 0116's wording, not a later table's constraint error (A12-3); a parent that is in
		// the archive but in another project is refused by the foreign key itself.
		if name != "parent in another project" && !strings.Contains(string(body), "refers to a parent the archive does not contain") {
			t.Errorf("%s: refusal names the wrong cause: %s", name, body)
		}
	}
	workspacesAfter, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	if len(workspacesAfter["items"].([]any)) != len(workspacesBefore["items"].([]any)) {
		t.Fatal("a refused import left a workspace behind")
	}
}

// relationSet lists every relation of every issue of a project as "key kind key", for comparing
// a workspace with its imported copy.
func relationSet(t *testing.T, c *client, workspace, prefix string, count int) []string {
	t.Helper()
	var out []string
	for n := 1; n <= count; n++ {
		key := prefix + "-" + strconv.Itoa(n)
		issue, _ := issueRequest(t, c, 200, "GET", workspace+"/issues/by-key/"+key, nil, "", "")
		page, _ := issueRequest(t, c, 200, "GET", workspace+"/issues/"+issue["id"].(string)+"/relations", nil, "", "")
		for _, item := range page["items"].([]any) {
			rel := item.(map[string]any)
			out = append(out, key+" "+rel["kind"].(string)+" "+rel["issue"].(map[string]any)["key"].(string))
		}
		if p := issue["parentId"]; p != nil {
			parent, _ := issueRequest(t, c, 200, "GET", workspace+"/issues/"+p.(string), nil, "", "")
			out = append(out, key+" parent "+parent["key"].(string))
		}
	}
	slices.Sort(out)
	return out
}

// An archive imports whatever the tree and the relations look like: a relates link stores its
// lower id first, and the export lists issues parents first, so a relates link whose older end
// is the deeper issue (every /seed workspace has one) used to fail with 23514 (A12-1). The same
// archive also imports twice on one server with a service identity in it (A16-1).
func TestWorkspaceArchiveRelationsAnyOrder(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	owner := f.owner
	a := f.issuePath[:strings.Index(f.issuePath, "/issues/")]
	issueRequest(t, owner, 201, "POST", a+"/service-identities", fieldObject{"name": "Importer bot"}, "", "")
	relate := func(from, to, kind, key string) {
		t.Helper()
		issueRequest(t, owner, 201, "POST", from+"/relations", fieldObject{"issueId": to[strings.LastIndex(to, "/")+1:], "kind": kind}, workspaceVersion(t, owner, from), key)
	}
	setParent := func(path, parent string) {
		t.Helper()
		issueRequest(t, owner, 200, "PATCH", path, fieldObject{"parentId": fieldObject{"value": parent[strings.LastIndex(parent, "/")+1:]}}, workspaceVersion(t, owner, path), "")
	}

	// The /seed plan (apps/web/src/seed.ts, Medium): epics first, every other issue under an
	// epic, and a relation every fifth issue to the one three later, which has no parent.
	seed := createProjectFixture(t, owner, a, "seeded", "SEED", "Seeded")
	const seedCount, epics = 36, 3
	var seedPaths []string
	for i := range seedCount {
		_, path := createGraphIssue(t, owner, a, seed, "Seed-"+strconv.Itoa(i), nil)
		seedPaths = append(seedPaths, path)
		if at := i - epics; at >= 0 && at%2 == 0 {
			setParent(path, seedPaths[at%epics])
		}
	}
	kinds := []string{"blocked-by", "relates", "duplicates"}
	for at, n := epics, 0; at+3 < seedCount && n < seedCount/6; at, n = at+5, n+1 {
		relate(seedPaths[at], seedPaths[at+3], kinds[n%len(kinds)], "seed-rel-"+strconv.Itoa(n))
	}

	// A random tree (fixed seed) whose depth has nothing to do with creation order, with
	// relations of every kind between random pairs; blocking runs one way through a random
	// order so it makes no cycle. One relates link is removed again: removed rows are exported.
	tree := createProjectFixture(t, owner, a, "random", "RAND", "Random")
	const treeCount = 40
	rng := mathrand.New(mathrand.NewPCG(116, 123))
	var treePaths []string
	for i := range treeCount {
		_, path := createGraphIssue(t, owner, a, tree, "Random-"+strconv.Itoa(i), nil)
		treePaths = append(treePaths, path)
	}
	order := rng.Perm(treeCount)
	for k := 1; k < treeCount; k++ {
		if rng.IntN(5) > 0 {
			setParent(treePaths[order[k]], treePaths[order[rng.IntN(k)]])
		}
	}
	rank := make([]int, treeCount)
	for k, i := range order {
		rank[i] = k
	}
	pairs := map[[2]int]bool{}
	allKinds := []string{"relates", "blocks", "blocked-by", "duplicates", "duplicated-by"}
	var lastRelates struct{ path, id string }
	for n := 0; n < 60; n++ {
		x, y := rng.IntN(treeCount), rng.IntN(treeCount)
		if x == y || pairs[[2]int{min(x, y), max(x, y)}] {
			continue
		}
		pairs[[2]int{min(x, y), max(x, y)}] = true
		kind := allKinds[n%len(allKinds)]
		if (kind == "blocks") != (rank[x] < rank[y]) && (kind == "blocks" || kind == "blocked-by") {
			x, y = y, x
		}
		key := "rand-rel-" + strconv.Itoa(n)
		row, _ := issueRequest(t, owner, 201, "POST", treePaths[x]+"/relations", fieldObject{"issueId": treePaths[y][strings.LastIndex(treePaths[y], "/")+1:], "kind": kind},
			workspaceVersion(t, owner, treePaths[x]), key)
		if kind == "relates" {
			lastRelates.path, lastRelates.id = treePaths[x], row["id"].(string)
		}
	}
	issueRequest(t, owner, 204, "DELETE", lastRelates.path+"/relations/"+lastRelates.id, nil, workspaceVersion(t, owner, lastRelates.path), "rand-unlink")

	// The exact case of the report: A, then B, then epic E; A under E; A relates B.
	small := createProjectFixture(t, owner, a, "small", "SMALL", "Small")
	_, pathA := createGraphIssue(t, owner, a, small, "Small-A", nil)
	_, pathB := createGraphIssue(t, owner, a, small, "Small-B", nil)
	_, pathE := createGraphIssue(t, owner, a, small, "Small-E", nil)
	setParent(pathA, pathE)
	relate(pathA, pathB, "relates", "small-rel")

	code, archive := rawRequest(t, owner, "GET", a+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("archive export: %d %s", code, archive)
	}
	want := map[string][]string{
		"SEED": relationSet(t, owner, a, "SEED", seedCount), "RAND": relationSet(t, owner, a, "RAND", treeCount), "SMALL": relationSet(t, owner, a, "SMALL", 3)}
	shuffled := rezip(t, archive, func(name string, d []byte) []byte {
		if name != "export.ndjson" {
			return d
		}
		lines := bytes.Split(bytes.TrimSpace(d), []byte("\n"))
		for _, table := range []string{"issues", "issue_relations"} {
			var at []int
			for i, l := range lines {
				if bytes.Contains(l, []byte(`"table":"`+table+`"`)) {
					at = append(at, i)
				}
			}
			moved := slices.Clone(at)
			rng.Shuffle(len(moved), func(i, j int) { moved[i], moved[j] = moved[j], moved[i] })
			rows := make([][]byte, len(at))
			for k, i := range moved {
				rows[k] = lines[i]
			}
			for k, i := range at {
				lines[i] = rows[k]
			}
		}
		return bytes.Join(lines, []byte("\n"))
	}, nil)
	for i, payload := range [][]byte{archive, archive, shuffled} {
		code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=rel-"+strconv.Itoa(i)+"&name=Relations", "application/zip", payload)
		if code != 201 {
			t.Fatalf("import %d: %d %s", i, code, body)
		}
		var result struct {
			Workspace struct{ ID string } `json:"workspace"`
		}
		mustDecode(t, body, &result)
		b := "/api/v4/workspaces/" + result.Workspace.ID
		for prefix, count := range map[string]int{"SEED": seedCount, "RAND": treeCount, "SMALL": 3} {
			if got := relationSet(t, owner, b, prefix, count); !slices.Equal(got, want[prefix]) {
				t.Fatalf("import %d, %s: relations and parents differ:\n got %v\nwant %v", i, prefix, got, want[prefix])
			}
		}
	}
}
