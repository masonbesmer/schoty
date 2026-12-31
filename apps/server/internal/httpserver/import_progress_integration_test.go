//go:build integration

package httpserver_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
)

// sendRaw sends a request with its own headers and the client's session, safe to call from another goroutine.
func sendRaw(c *client, method, path string, body []byte, headers map[string]string) (int, []byte, error) {
	req, err := http.NewRequest(method, c.srv.URL+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Cookie", c.cookie)
	req.Header.Set("Origin", origin)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.srv.Client().Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	return res.StatusCode, raw, err
}

type progressReport struct {
	Kind, Phase, State string
	Done, Total        int
}

func readProgress(t *testing.T, c *client, path string) (int, progressReport) {
	t.Helper()
	code, raw, err := sendRaw(c, "GET", path, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var out progressReport
	if code == 200 {
		mustDecode(t, raw, &out)
	}
	return code, out
}

// A CSV import sent with a Progress-Key reports how far it has come while its one transaction runs (ADR 0211): the counts only
// grow and end at the file's rows, only the person who started it reads them, and a failed import ends failed with nothing kept.
func TestCSVImportProgress(t *testing.T) {
	t.Parallel()
	d, owner, a, b, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	colleague, colleagueID := registerWorkspaceMember(t, owner, a, "colleague@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "progress", "PRG", "Progress")
	grantFixture(t, owner, project, colleagueID, "contributor")
	grantFixture(t, owner, project, viewerID, "viewer")
	progress := func(key string) string { return a + "/imports/progress/" + key }

	var file strings.Builder
	file.WriteString("Title,Status\r\n")
	for i := range 400 {
		fmt.Fprintf(&file, "Issue %d,To do\r\n", i)
	}
	body, contentType := csvForm(t, file.String(), map[string]string{"mapping": `{"Title":"title","Status":"status"}`})
	type answer struct {
		code int
		raw  []byte
		err  error
	}
	finished := make(chan answer, 1)
	go func() {
		code, raw, err := sendRaw(owner, "POST", project+"/imports/csv", []byte(body), map[string]string{"Content-Type": contentType,
			"Idempotency-Key": "progress-import", "Progress-Key": "progress-import"})
		finished <- answer{code, raw, err}
	}()
	// Read it while it runs: every report has at least the count of the one before, and the file's row count once known.
	var seen []progressReport
	var result answer
	for done := false; !done; {
		select {
		case result = <-finished:
			done = true
		case <-time.After(20 * time.Millisecond):
			if code, report := readProgress(t, owner, progress("progress-import")); code == 200 {
				seen = append(seen, report)
			} else if code != 404 {
				t.Fatalf("progress while running: %d", code)
			}
		}
	}
	if result.err != nil || result.code != 200 {
		t.Fatalf("import: %d %s %v", result.code, result.raw, result.err)
	}
	for i, report := range seen {
		if report.Kind != "csv_import" || report.Total != 0 && report.Total != 400 || report.Done > report.Total ||
			i > 0 && (report.Done < seen[i-1].Done || report.Total < seen[i-1].Total) {
			t.Fatalf("report %d of %v", i, seen)
		}
	}
	code, last := readProgress(t, owner, progress("progress-import"))
	if code != 200 || last != (progressReport{Kind: "csv_import", Phase: "finishing", State: "succeeded", Done: 400, Total: 400}) {
		t.Fatalf("after the import: %d %+v (seen %d reports while it ran)", code, last, len(seen))
	}
	t.Logf("%d progress reports read while 400 rows were imported", len(seen))

	// Nobody else reads it: not a colleague of the same project, nor someone of another workspace, there or in their own.
	if code, _ := readProgress(t, colleague, progress("progress-import")); code != 404 {
		t.Fatalf("a colleague read another's progress: %d", code)
	}
	if code, _ := readProgress(t, outsider, progress("progress-import")); code != 404 {
		t.Fatalf("an outsider read the workspace's progress: %d", code)
	}
	if code, _ := readProgress(t, outsider, b+"/imports/progress/progress-import"); code != 404 {
		t.Fatalf("an outsider read it through their own workspace: %d", code)
	}

	// A preview reports too, and says it is one.
	body, contentType = csvForm(t, "Title\r\nOne\r\nTwo\r\n", map[string]string{"mapping": `{"Title":"title"}`})
	if code, raw, err := sendRaw(owner, "POST", project+"/imports/csv/preview", []byte(body), map[string]string{"Content-Type": contentType, "Progress-Key": "progress-preview"}); err != nil || code != 200 {
		t.Fatalf("preview: %d %s %v", code, raw, err)
	}
	if code, report := readProgress(t, owner, progress("progress-preview")); code != 200 || report.Kind != "csv_preview" || report.State != "succeeded" || report.Done != 2 || report.Total != 2 {
		t.Fatalf("preview progress: %d %+v", code, report)
	}

	// An import with a row that fails creates nothing and its progress ends failed.
	before := countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1`, leafID(project))
	body, contentType = csvForm(t, "Title,Status\r\nFine,To do\r\nBroken,No such status\r\n", map[string]string{"mapping": `{"Title":"title","Status":"status"}`})
	code, raw, err := sendRaw(owner, "POST", project+"/imports/csv", []byte(body), map[string]string{"Content-Type": contentType,
		"Idempotency-Key": "progress-failed", "Progress-Key": "progress-failed"})
	var failed struct{ Committed bool }
	if err != nil || code != 200 || json.Unmarshal(raw, &failed) != nil || failed.Committed {
		t.Fatalf("failed import: %d %s %v", code, raw, err)
	}
	if code, report := readProgress(t, owner, progress("progress-failed")); code != 200 || report.State != "failed" || report.Total != 2 {
		t.Fatalf("failed import's progress: %d %+v", code, report)
	}
	if after := countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1`, leafID(project)); after != before {
		t.Fatalf("a failed import left %d issues", after-before)
	}

	// Someone who may not import gets no progress recorded; a key that does not fit is refused before anything runs.
	body, contentType = csvForm(t, "Title\r\nOne\r\n", map[string]string{"mapping": `{"Title":"title"}`})
	if code, _, _ := sendRaw(viewer, "POST", project+"/imports/csv", []byte(body), map[string]string{"Content-Type": contentType,
		"Idempotency-Key": "viewer-import", "Progress-Key": "viewer-import"}); code != 403 {
		t.Fatalf("a viewer's import: %d", code)
	}
	if code, _ := readProgress(t, viewer, progress("viewer-import")); code != 404 {
		t.Fatalf("a refused import recorded progress: %d", code)
	}
	if code, _, _ := sendRaw(owner, "POST", project+"/imports/csv", []byte(body), map[string]string{"Content-Type": contentType,
		"Idempotency-Key": "bad-key", "Progress-Key": "not a key"}); code != 400 {
		t.Fatalf("a malformed Progress-Key: %d", code)
	}
	if n := countRows(t, d, `SELECT count(*) FROM import_progress`); n != 3 {
		t.Fatalf("%d progress rows, want 3", n)
	}
}

// A workspace import sent with a Progress-Key reports the archive's records and files (ADR 0211); only the instance
// administrator who started it reads it, and an import that fails ends failed and creates no workspace.
func TestWorkspaceImportProgress(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{Attachments: storage})
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	createProjectFixture(t, owner, a, "copied", "CPY", "Copied")
	code, archive := rawRequest(t, owner, "GET", a+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("export: %d %s", code, archive)
	}
	send := func(slug, key string) int {
		code, raw, err := sendRaw(owner, "POST", "/api/v4/workspaces/import?slug="+slug+"&name=Copy", archive,
			map[string]string{"Content-Type": "application/zip", "Progress-Key": key})
		if err != nil {
			t.Fatal(err)
		}
		if code >= 500 {
			t.Fatalf("import %s: %d %s", slug, code, raw)
		}
		return code
	}
	if code := send("copy", "workspace-copy"); code != 201 {
		t.Fatalf("import: %d", code)
	}
	code, report := readProgress(t, owner, "/api/v4/workspaces/import/progress/workspace-copy")
	if code != 200 || report.Kind != "workspace_import" || report.State != "succeeded" || report.Phase != "finishing" || report.Total == 0 || report.Done != report.Total {
		t.Fatalf("workspace import progress: %d %+v", code, report)
	}
	if code, _ := readProgress(t, member, "/api/v4/workspaces/import/progress/workspace-copy"); code != 404 {
		t.Fatalf("a member read an administrator's import: %d", code)
	}
	// The same address again: refused inside the import's transaction, so nothing is created and the progress ends failed.
	workspaces := countRows(t, d, `SELECT count(*) FROM workspaces`)
	if code := send("copy", "workspace-again"); code < 400 {
		t.Fatalf("second import with a taken slug: %d", code)
	}
	if code, report := readProgress(t, owner, "/api/v4/workspaces/import/progress/workspace-again"); code != 200 || report.State != "failed" {
		t.Fatalf("failed workspace import progress: %d %+v", code, report)
	}
	if n := countRows(t, d, `SELECT count(*) FROM workspaces`); n != workspaces {
		t.Fatalf("a failed import left %d workspaces", n-workspaces)
	}
	if code := send("copy-two", "not a key"); code != 400 {
		t.Fatalf("a malformed Progress-Key: %d", code)
	}
}
