//go:build integration

package httpserver_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/outbox"
	"schoty/internal/tenancy"

	"github.com/riverqueue/river"
)

func document(nodes ...fieldObject) fieldObject {
	return fieldObject{"type": "doc", "schemaVersion": 1, "content": nodes}
}

func paragraph(nodes ...fieldObject) fieldObject {
	return fieldObject{"type": "paragraph", "content": nodes}
}
func richText(text string) fieldObject { return fieldObject{"type": "text", "text": text} }

func TestIssueCommentsRichTextActivity(t *testing.T) {
	t.Parallel()
	d, owner, workspace, otherWorkspace, ownerID := bootMembershipServer(t)
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "core", "CORE", "Core")
	private := createProjectFixture(t, owner, workspace, "private", "PRV", "Private")
	grantFixture(t, owner, project, guestID, "guest-commenter")
	grantFixture(t, owner, project, viewerID, "viewer")
	issue, path := createGraphIssue(t, owner, workspace, project, "Thread", nil)
	_, second := createGraphIssue(t, owner, workspace, project, "Neighbor", nil)
	hidden, _ := createGraphIssue(t, owner, workspace, private, "Confidential", nil)

	unsafe := document(paragraph(fieldObject{"type": "text", "text": "link", "marks": []fieldObject{{"type": "link", "attrs": fieldObject{"href": "javascript:alert(1)"}}}}))
	issueRequest(t, owner, 422, "POST", path+"/comments", fieldObject{"body": unsafe}, `"1"`, "unsafe")
	issueRequest(t, owner, 422, "PATCH", path, fieldObject{"description": document(fieldObject{"type": "image", "attrs": fieldObject{
		"src": "https://example.test/image.png", "onerror": "alert(1)"}})}, `"1"`, "")
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": ownerID, "label": "Forged label"}}
	ref := fieldObject{"type": "issueRef", "attrs": fieldObject{"id": hidden["id"], "key": "Forged key"}}
	issueRequest(t, guest, 422, "POST", path+"/comments", fieldObject{"body": document(paragraph(ref))}, `"1"`, "hidden-ref")
	issueRequest(t, viewer, 403, "POST", path+"/comments", fieldObject{"body": document(paragraph(mention))}, `"1"`, "viewer")
	body := document(
		fieldObject{"type": "heading", "attrs": fieldObject{"level": 2}, "content": []fieldObject{richText("Notes")}},
		paragraph(fieldObject{"type": "text", "text": "spec", "marks": []fieldObject{{"type": "link", "attrs": fieldObject{"href": "https://example.test/spec"}}}}, mention, ref),
		fieldObject{"type": "taskList", "content": []fieldObject{{"type": "taskItem", "attrs": fieldObject{"checked": true}, "content": []fieldObject{paragraph(richText("Checked"))}}}},
		fieldObject{"type": "table", "content": []fieldObject{{"type": "tableRow", "content": []fieldObject{{"type": "tableCell", "content": []fieldObject{paragraph(richText("Cell"))}}}}}},
	)
	input := fieldObject{"body": body}
	root, res := issueRequest(t, owner, 201, "POST", path+"/comments", input, `"1"`, "root")
	retry, _ := issueRequest(t, owner, 201, "POST", path+"/comments", input, `"1"`, "root")
	if retry["id"] != root["id"] || res.Header.Get("ETag") != `"1"` {
		t.Fatal("comment retry changed identity or version")
	}
	raw, _ := json.Marshal(root)
	for _, piece := range []string{"taskList", "tableCell", "https://example.test/spec", hidden["key"].(string)} {
		if !strings.Contains(string(raw), piece) {
			t.Fatalf("rich-text round trip lost %q", piece)
		}
	}
	if strings.Contains(string(raw), "Forged") {
		t.Fatal("server trusted client reference labels")
	}
	row, _ := issueRequest(t, owner, 200, "PATCH", path, fieldObject{"description": body}, `"1"`, "")
	if row["version"] != float64(2) {
		t.Fatal("rich description was not committed")
	}
	visible, _ := issueRequest(t, viewer, 200, "GET", path+"/comments", nil, "", "")
	display, _ := issueRequest(t, viewer, 200, "GET", path, nil, "", "")
	for _, projected := range []any{visible, display} {
		raw, _ = json.Marshal(projected)
		if strings.Contains(string(raw), hidden["id"].(string)) || strings.Contains(string(raw), hidden["key"].(string)) ||
			!strings.Contains(string(raw), "Unavailable reference") {
			t.Fatalf("nested document disclosed a private reference: %s", raw)
		}
	}
	replyBody := fieldObject{"parentId": root["id"], "body": document(paragraph(richText("Guest reply")))}
	issueRequest(t, guest, 404, "POST", second+"/comments", replyBody, `"1"`, "wrong-thread")
	reply, _ := issueRequest(t, guest, 201, "POST", path+"/comments", replyBody, `"2"`, "reply")
	replyPath := path + "/comments/" + reply["id"].(string)
	edit := fieldObject{"body": document(paragraph(richText("Edited")))}
	issueRequest(t, owner, 403, "PATCH", replyPath, edit, `"1"`, "")
	issueRequest(t, guest, 200, "PATCH", replyPath, edit, `"1"`, "")
	issueRequest(t, guest, 412, "PATCH", replyPath, edit, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", path+"/comments/"+root["id"].(string), nil, `"1"`, "")
	deleted, _ := issueRequest(t, viewer, 200, "GET", path+"/comments", nil, "", "")
	tombstone := deleted["items"].([]any)[0].(map[string]any)
	if tombstone["body"] != nil || tombstone["authorId"] != nil || tombstone["deletedAt"] == nil {
		t.Fatal("deleted thread root retained body or lost tombstone")
	}
	replies, _ := issueRequest(t, viewer, 200, "GET", path+"/comments?parentId="+root["id"].(string), nil, "", "")
	if len(replies["items"].([]any)) != 1 {
		t.Fatal("deleted root hid its surviving reply")
	}
	issueRequest(t, owner, 404, "GET", otherWorkspace+"/issues/"+issue["id"].(string)+"/activity", nil, "", "")
	activity, _ := issueRequest(t, viewer, 200, "GET", path+"/activity", nil, "", "")
	kinds := map[string]int{}
	for _, entry := range activity["items"].([]any) {
		kinds[entry.(map[string]any)["kind"].(string)]++
	}
	if kinds["issue.created"] != 1 || kinds["issue.updated"] != 1 || kinds["comment.created"] != 2 || kinds["comment.updated"] != 1 || kinds["comment.deleted"] != 1 {
		t.Fatalf("unexpected activity feed %v", kinds)
	}
	var mentions, revisions int
	if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM document_mentions WHERE issue_id=$1),
		(SELECT count(*) FROM comment_revisions WHERE issue_id=$1)`, issue["id"]).Scan(&mentions, &revisions); err != nil || mentions != 1 || revisions != 2 {
		t.Fatalf("mention/revision history mismatch: %d %d %v", mentions, revisions, err)
	}
}

func attachmentInput(name string, data []byte) fieldObject {
	hash := sha256.Sum256(data)
	return fieldObject{"name": name, "byteSize": len(data), "sha256": hex.EncodeToString(hash[:])}
}

func uploadFixture(t *testing.T, c *client, path, tag string, data []byte, expected int) map[string]any {
	t.Helper()
	row, _ := issueResponse(t, c, expected, "PUT", path+"/content", string(data), map[string]string{
		"Origin": origin, "Content-Type": "application/octet-stream", "If-Match": tag,
	})
	return row
}

func downloadFixture(t *testing.T, c *client, path string, want int) (http.Header, []byte) {
	t.Helper()
	req, err := http.NewRequest("GET", c.srv.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Cookie", c.cookie)
	res, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if body, err := io.ReadAll(res.Body); err == nil && res.StatusCode == want {
		return res.Header, body
	} else {
		t.Fatalf("download got status %d, want %d (%v)", res.StatusCode, want, err)
	}
	return nil, nil
}

func TestAttachmentQuotaConcurrentAndAuthorizedRetrieval(t *testing.T) {
	t.Parallel()
	const payloadSize = 1200000
	storage, err := attachment.Open(t.TempDir(), payloadSize, 2*payloadSize-1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, otherWorkspace, _ := bootMembershipServerWithStorage(t, storage)
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "files", "FILE", "Files")
	private := createProjectFixture(t, owner, workspace, "other", "OTHR", "Other")
	grant := grantFixture(t, owner, project, viewerID, "viewer")
	issue, path := createGraphIssue(t, owner, workspace, project, "Upload", nil)
	_, other := createGraphIssue(t, owner, workspace, private, "Other", nil)
	file := bytes.Repeat([]byte(" "), payloadSize)
	copy(file, []byte("<html><script>alert(1)</script></html>"))
	input := attachmentInput("active.html", file)
	initiate := path + "/attachments/initiate"
	issueRequest(t, owner, 422, "POST", initiate, attachmentInput("../escape", file), `"1"`, "invalid")
	// A text-direction override would show "\u202Egnp.exe" as "exe.png" (A05-6).
	issueRequest(t, owner, 422, "POST", initiate, attachmentInput("\u202Egnp.exe", file), `"1"`, "bidi")
	issueRequest(t, viewer, 403, "POST", initiate, input, `"1"`, "viewer")
	type reservation struct {
		code int
		body map[string]any
		key  string
	}
	var wg sync.WaitGroup
	results := make(chan reservation, 2)
	raw, _ := json.Marshal(input)
	for i := range 2 {
		wg.Go(func() {
			key := fmt.Sprintf("quota-%d", i)
			code, body, _ := owner.do("POST", initiate, string(raw), map[string]string{
				"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": key,
			})
			results <- reservation{code, body, key}
		})
	}
	wg.Wait()
	close(results)
	var kept reservation
	conflicts := 0
	for result := range results {
		if result.code == 201 {
			kept = result
		} else if result.code == 409 && result.body["code"] == "attachment_quota" {
			conflicts++
			// The refusal says how much space is left (A05-8).
			if detail, _ := result.body["detail"].(string); !strings.Contains(detail, "attachment quota is left") {
				t.Fatalf("quota refusal detail: %v", result.body)
			}
		}
	}
	if kept.body == nil || conflicts != 1 {
		t.Fatal("concurrent reservations exceeded the quota or both failed")
	}
	row, _ := issueRequest(t, owner, 201, "POST", initiate, input, `"1"`, kept.key)
	if row["id"] != kept.body["id"] {
		t.Fatal("reservation retry charged quota twice")
	}
	asset := path + "/attachments/" + row["id"].(string)
	// The uploader is named, so clients offer Delete only to the uploader or a manager (ADR 0075).
	if me, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/me", nil, nil); row["uploaderId"] == nil || row["uploaderId"] != me["id"] {
		t.Fatalf("uploader: %v", row["uploaderId"])
	}
	issueRequest(t, viewer, 404, "GET", asset, nil, "", "")
	downloadFixture(t, owner, asset+"/content", 404)
	issueRequest(t, owner, 409, "POST", asset+"/complete", nil, `"1"`, "early")
	bad := bytes.Clone(file)
	bad[0] = '?'
	uploadFixture(t, owner, asset, `"1"`, bad, 422)
	staged := uploadFixture(t, owner, asset, `"1"`, file, 200)
	if staged["state"] != "staged" || staged["version"] != float64(2) {
		t.Fatal("verified upload did not stage")
	}
	downloadFixture(t, viewer, asset+"/content", 404)
	issueRequest(t, owner, 200, "POST", asset+"/complete", nil, `"2"`, "complete")
	issueRequest(t, owner, 200, "POST", asset+"/complete", nil, `"2"`, "complete")
	header, actual := downloadFixture(t, viewer, asset+"/content?inline=true", 200)
	if !bytes.Equal(file, actual) || header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(header.Get("Content-Disposition"), "attachment") || header.Get("Cache-Control") != "private, no-store" ||
		header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("active content did not use a safe byte-exact download")
	}
	downloadFixture(t, owner, other+"/attachments/"+row["id"].(string)+"/content", 404)
	downloadFixture(t, owner, otherWorkspace+"/issues/"+issue["id"].(string)+"/attachments/"+row["id"].(string)+"/content", 404)
	workspaceRequest(t, owner, 204, "DELETE", project+"/grants/"+grant, nil, workspacePrecondition(workspaceVersion(t, owner, project)))
	downloadFixture(t, viewer, asset+"/content", 404)
	issueRequest(t, owner, 204, "DELETE", asset, nil, `"3"`, "")
	downloadFixture(t, owner, asset+"/content", 404)

	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), func(cfg *river.Config) {
		storage.Register(d.App, cfg)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = queue.Stop(context.Background()) })
	deadline := time.Now().Add(10 * time.Second)
	for {
		var state string
		if err := d.Owner.QueryRow(t.Context(), "SELECT state FROM issue_attachments WHERE id=$1", row["id"]).Scan(&state); err != nil {
			t.Fatal(err)
		}
		if state == "deleted" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("cleanup job did not release quota")
		}
		time.Sleep(50 * time.Millisecond)
	}

	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	imageRow, _ := issueRequest(t, owner, 201, "POST", initiate, attachmentInput("preview.png", imageBytes.Bytes()), `"1"`, "png")
	imageAsset := path + "/attachments/" + imageRow["id"].(string)
	uploadFixture(t, owner, imageAsset, `"1"`, imageBytes.Bytes(), 200)
	issueRequest(t, owner, 200, "POST", imageAsset+"/complete", nil, `"2"`, "complete-image")
	header, actual = downloadFixture(t, owner, imageAsset+"/content?inline=true", 200)
	if header.Get("Content-Type") != "image/png" || !strings.HasPrefix(header.Get("Content-Disposition"), "inline") || !bytes.Equal(actual, imageBytes.Bytes()) {
		t.Fatal("verified raster was not available inline")
	}
	imageDoc := document(fieldObject{"type": "image", "attrs": fieldObject{"src": "schoty-attachment:" + imageRow["id"].(string), "alt": "preview"}})
	// Another issue's image is refused, and the refusal says so (A05-14).
	refusal, _ := issueRequest(t, owner, 422, "PATCH", other, fieldObject{"description": imageDoc}, `"1"`, "")
	if fields, _ := refusal["fieldErrors"].([]any); len(fields) != 1 || !strings.Contains(fmt.Sprint(fields[0].(map[string]any)["message"]), "not attached to this issue") {
		t.Fatalf("refusal of another issue's image = %v", refusal)
	}
	// A list nested past the limit is refused with a reason that names the nesting (A05-22, ADR 0125).
	deep := fieldObject{"type": "paragraph", "content": []fieldObject{{"type": "text", "text": "deepest"}}}
	for range 35 {
		deep = fieldObject{"type": "bulletList", "content": []fieldObject{{"type": "listItem", "content": []fieldObject{{"type": "paragraph"}, deep}}}}
	}
	refusal, _ = issueRequest(t, owner, 422, "PATCH", other, fieldObject{"description": document(deep)}, `"1"`, "")
	if fields, _ := refusal["fieldErrors"].([]any); len(fields) != 1 || !strings.Contains(fmt.Sprint(fields[0].(map[string]any)["message"]), "nested more deeply") {
		t.Fatalf("refusal of a deep list = %v", refusal)
	}
	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"description": imageDoc}, `"1"`, "")
	issueRequest(t, owner, 204, "DELETE", imageAsset, nil, `"3"`, "")
	projected, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
	projectedRaw, _ := json.Marshal(projected)
	if strings.Contains(string(projectedRaw), imageRow["id"].(string)) {
		t.Fatal("deleted image still projected its attachment ID")
	}
	// Activity says which file was added or deleted (ADR 0177).
	feed, _ := issueRequest(t, owner, 200, "GET", path+"/activity", nil, "", "")
	var files []string
	for _, item := range feed["items"].([]any) {
		entry := item.(map[string]any)
		if kind := entry["kind"].(string); strings.HasPrefix(kind, "attachment.") {
			change := entry["changes"].([]any)[0].(map[string]any)
			files = append(files, fmt.Sprint(kind, " ", change["field"], " ", change["to"]))
		}
	}
	if want := []string{"attachment.created attachment active.html", "attachment.deleted attachment active.html",
		"attachment.created attachment preview.png", "attachment.deleted attachment preview.png"}; !slices.Equal(files, want) {
		t.Fatalf("attachment activity:\n got %v\nwant %v", files, want)
	}
	// An API client's non-canonical attributes are stored canonical (A05-19, ADR 0005).
	sent := document(fieldObject{"type": "paragraph", "attrs": fieldObject{"textAlign": "left"}, "content": []fieldObject{{"type": "text", "text": "left", "marks": []fieldObject{}}}},
		fieldObject{"type": "heading", "attrs": fieldObject{"level": 1, "textAlign": nil}, "content": []fieldObject{}})
	canonical, _ := issueRequest(t, owner, 200, "PATCH", path, fieldObject{"description": sent}, fmt.Sprintf(`"%v"`, projected["version"]), "")
	if raw, _ := json.Marshal(canonical["description"]); string(raw) != `{"content":[{"content":[{"text":"left","type":"text"}],"type":"paragraph"},{"type":"heading"}],"schemaVersion":1,"type":"doc"}` {
		t.Fatalf("stored description is not canonical: %s", raw)
	}
}

// Unfinished reservations are capped per uploader, and uploads are rate limited per
// caller, both with a 429 problem (V9 FS-3).
func TestAttachmentReservationAndUploadLimits(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 1<<30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, _, _ := bootMembershipServerWithStorage(t, storage)
	project := createProjectFixture(t, owner, workspace, "files", "FILE", "Files")
	_, path := createGraphIssue(t, owner, workspace, project, "Uploads", nil)
	initiate := path + "/attachments/initiate"
	// Concurrent reservations on different issues (each issue's lock serializes its own):
	// exactly the cap succeeds.
	const tries = tenancy.MaxPendingAttachments + 5
	type answer struct {
		code int
		body map[string]any
		key  string
		data []byte
		path string
	}
	paths := make([]string, tries)
	for i := range paths {
		_, paths[i] = createGraphIssue(t, owner, workspace, project, fmt.Sprintf("Uploads-%d", i), nil)
	}
	answers := make(chan answer, tries)
	var wg sync.WaitGroup
	for i := range tries {
		wg.Go(func() {
			key, data := fmt.Sprintf("r%d", i), []byte{byte(i)}
			raw, _ := json.Marshal(attachmentInput(key+".bin", data))
			code, body, _ := owner.do("POST", paths[i]+"/attachments/initiate", string(raw), map[string]string{"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": key})
			answers <- answer{code, body, key, data, paths[i]}
		})
	}
	wg.Wait()
	close(answers)
	var first answer
	refused := 0
	for a := range answers {
		switch {
		case a.code == 201:
			first = a
		case a.code == 429 && a.body["code"] == "too_many_pending_uploads":
			refused++
		default:
			t.Fatalf("concurrent reservation: %d %v", a.code, a.body)
		}
	}
	if refused != tries-tenancy.MaxPendingAttachments {
		t.Fatalf("%d reservations refused, want %d", refused, tries-tenancy.MaxPendingAttachments)
	}
	// A replay of a kept reservation still answers; finishing one frees a slot.
	issueRequest(t, owner, 201, "POST", first.path+"/attachments/initiate", attachmentInput(first.key+".bin", first.data), `"1"`, first.key)
	asset := first.path + "/attachments/" + first.body["id"].(string)
	uploadFixture(t, owner, asset, `"1"`, first.data, 200)
	issueRequest(t, owner, 200, "POST", asset+"/complete", nil, `"2"`, first.key+"-done")
	issueRequest(t, owner, 201, "POST", initiate, attachmentInput("freed.bin", []byte("freed")), `"1"`, "freed")
	if n := count(t, d, `SELECT count(*) FROM issue_attachments WHERE state IN ('pending', 'staged')`); n != tenancy.MaxPendingAttachments {
		t.Fatalf("pending reservations: %d", n)
	}

	// The per-caller budget: 60 initiates a minute, counted before the cap above.
	for i := 0; ; i++ {
		_, res := issueRequest(t, owner, 429, "POST", initiate, attachmentInput("x.bin", []byte("x")), `"1"`, fmt.Sprintf("x%d", i))
		if res.Header.Get("Retry-After") == "60" {
			if i < 30 {
				t.Fatalf("rate limited after %d more requests", i)
			}
			break
		}
		if i > 60 {
			t.Fatal("initiate is not rate limited")
		}
	}
}
