//go:build integration

package httpserver_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/backup"
	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/outbox"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
)

// A 1×1 lossless WebP.
var webpPixel, _ = base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")

func encodedImage(t *testing.T, format string, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, w, h))
	var err error
	switch format {
	case "png":
		err = png.Encode(&buf, img)
	case "jpeg":
		err = jpeg.Encode(&buf, img, nil)
	case "gif":
		err = gif.Encode(&buf, img, nil)
	}
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// backgroundUpload posts data as the part named file, claiming a .png name and type.
func backgroundUpload(t *testing.T, c *client, view, tag string, data []byte, want int) map[string]any {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, _ := form.CreatePart(textproto.MIMEHeader{"Content-Disposition": {`form-data; name="file"; filename="board.png"`}, "Content-Type": {"image/png"}})
	_, _ = part.Write(data)
	_ = form.Close()
	req, _ := http.NewRequest("POST", c.srv.URL+view+"/background-image", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("Origin", origin)
	if c.cookie != "" {
		req.Header.Set("Cookie", c.cookie)
	}
	if c.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+c.bearer)
	}
	if tag != "" {
		req.Header.Set("If-Match", tag)
	}
	res, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	if res.StatusCode != want {
		t.Fatalf("upload to %s: %d %v, want %d", view, res.StatusCode, out, want)
	}
	if want == 200 && res.Header.Get("ETag") != strconv.Quote(jsonNumber(out["version"])) {
		t.Fatalf("upload ETag %q for version %v", res.Header.Get("ETag"), out["version"])
	}
	return out
}

func backgroundID(view map[string]any) string {
	id, _ := view["display"].(map[string]any)["backgroundImage"].(string)
	return id
}

// V8-2 board background images (ADR 0061).
func TestViewBackgroundImages(t *testing.T) {
	files := t.TempDir()
	storage, err := attachment.Open(files, 6<<20, 6<<20+600_000)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, otherWorkspace, _ := bootServer(t, httpserver.Deps{Attachments: storage, PublicBoards: true})
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Roadmap", "scope": "workspace", "query": fieldObject{}}, "", "roadmap")
	view := workspace + "/views/" + created["id"].(string)
	state := func(id string) string {
		var s string
		if err := d.Owner.QueryRow(t.Context(), `SELECT state FROM issue_attachments WHERE id = $1`, id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	object := func(id string) string { return filepath.Join(files, leafID(workspace), id+".blob") }

	// Version preconditions, then an editor uploads a PNG.
	pngBytes := encodedImage(t, "png", 4096, 4096)
	backgroundUpload(t, owner, view, "", pngBytes, 428)
	backgroundUpload(t, owner, view, `"9"`, pngBytes, 412)
	uploaded := backgroundUpload(t, owner, view, `"1"`, pngBytes, 200)
	first := backgroundID(uploaded)
	if uploaded["version"] != float64(2) || first == "" || state(first) != "ready" {
		t.Fatalf("PNG upload: %v", uploaded)
	}
	var events, audits int
	if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM outbox_events WHERE type = 'view.updated' AND resource_id = $1 AND version = 2),
		(SELECT count(*) FROM audit_events WHERE action = 'view.updated' AND target_id = $1::text)`, created["id"]).Scan(&events, &audits); err != nil || events != 1 || audits != 1 {
		t.Fatalf("view.updated event %d, audit %d: %v", events, audits, err)
	}

	// A reader of the view gets the bytes; other workspaces and unreadable views 404.
	header, got := downloadFixture(t, member, view+"/background-image", 200)
	sum := sha256.Sum256(pngBytes)
	if !bytes.Equal(got, pngBytes) || header.Get("Content-Type") != "image/png" || header.Get("X-Content-Type-Options") != "nosniff" ||
		header.Get("Content-Disposition") != "inline" || header.Get("Cache-Control") != "private, no-store" || header.Get("Content-Security-Policy") != "default-src 'none'; sandbox" || header.Get("ETag") != strconv.Quote(hex.EncodeToString(sum[:])) {
		t.Fatalf("served image: %v", header)
	}
	downloadFixture(t, owner, otherWorkspace+"/views/"+created["id"].(string)+"/background-image", 404)
	personal, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Mine", "scope": "personal", "query": fieldObject{}}, "", "mine")
	mine := workspace + "/views/" + personal["id"].(string)
	mineImage := backgroundID(backgroundUpload(t, owner, mine, `"1"`, webpPixel, 200))
	downloadFixture(t, member, mine+"/background-image", 404)
	backgroundUpload(t, member, mine, `"2"`, webpPixel, 404)
	// Readers who may not edit: 403.
	backgroundUpload(t, member, view, `"2"`, pngBytes, 403)
	issueRequest(t, member, 403, "DELETE", view+"/background-image", nil, `"2"`, "")
	// API tokens cannot use the endpoints.
	token, _ := issueRequest(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "cli", "scopes": []string{"issues:read", "issues:write"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	if refused := backgroundUpload(t, bearer, view, `"2"`, pngBytes, 403); refused["code"] != "token_not_allowed" {
		t.Fatalf("token upload: %v", refused)
	}

	// Type by content only, dimensions and bytes bounded; nothing changes.
	bigPNG := append(bytes.Clone(encodedImage(t, "png", 1, 1)), make([]byte, 5<<20)...)
	for name, data := range map[string][]byte{
		"svg":           []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>`),
		"html as .png":  []byte("<!doctype html><html><script>alert(1)</script></html>"),
		"gif":           encodedImage(t, "gif", 4, 4),
		"4097 wide":     encodedImage(t, "png", 4097, 1),
		"4097 high":     encodedImage(t, "png", 1, 4097),
		"over 5 MiB":    bigPNG,
		"truncated PNG": pngBytes[:20],
	} {
		want, code := 422, "invalid_background_image"
		if name == "over 5 MiB" {
			want, code = 413, "background_image_too_large"
		}
		if refused := backgroundUpload(t, owner, view, `"2"`, data, want); refused["code"] != code {
			t.Fatalf("%s: %v", name, refused)
		}
	}
	if again, _ := issueRequest(t, owner, 200, "GET", view, nil, "", ""); again["version"] != float64(2) || backgroundID(again) != first {
		t.Fatalf("refused uploads changed the view: %v", again)
	}

	// Replacing: JPEG, then WebP; the old rows are released for cleanup.
	second := backgroundID(backgroundUpload(t, owner, view, `"2"`, encodedImage(t, "jpeg", 8, 8), 200))
	if header, _ := downloadFixture(t, member, view+"/background-image", 200); header.Get("Content-Type") != "image/jpeg" || state(first) != "deleting" {
		t.Fatalf("JPEG replace: %v, first %s", header, state(first))
	}
	webp := backgroundUpload(t, owner, view, `"3"`, webpPixel, 200)
	third := backgroundID(webp)
	if header, got := downloadFixture(t, member, view+"/background-image", 200); header.Get("Content-Type") != "image/webp" || !bytes.Equal(got, webpPixel) || state(second) != "deleting" {
		t.Fatalf("WebP replace: %v", header)
	}

	// Saving the view keeps the image; it cannot be forged, combined with a preset or created.
	save := func(display fieldObject, want int, tag string) map[string]any {
		row, _ := issueRequest(t, owner, want, "PUT", view, fieldObject{"name": "Roadmap 2", "scope": "workspace", "query": fieldObject{}, "display": display}, tag, "")
		return row
	}
	board := fieldObject{"layout": "board", "grouping": "none", "columns": []string{}}
	with := func(extra fieldObject) fieldObject {
		out := fieldObject{}
		for k, v := range board {
			out[k] = v
		}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}
	save(with(fieldObject{"background": "dawn"}), 422, `"4"`)
	save(with(fieldObject{"backgroundImage": first}), 422, `"4"`)
	save(with(fieldObject{"backgroundImage": third, "background": "sky"}), 422, `"4"`)
	if kept := save(board, 200, `"4"`); backgroundID(kept) != third || kept["version"] != float64(5) {
		t.Fatalf("save without the id: %v", kept)
	}
	if kept := save(with(fieldObject{"backgroundImage": third}), 200, `"5"`); backgroundID(kept) != third {
		t.Fatalf("save with the id: %v", kept)
	}
	issueRequest(t, owner, 422, "POST", workspace+"/views", fieldObject{"name": "Forged", "scope": "workspace", "query": fieldObject{}, "display": with(fieldObject{"backgroundImage": third})}, "", "forged")
	if copied, _ := issueRequest(t, owner, 201, "POST", view+"/duplicate", nil, "", "copy"); backgroundID(copied) != "" {
		t.Fatalf("duplicate kept the image: %v", copied)
	}
	// Uploading to a view with a preset replaces the preset.
	preset, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Preset", "scope": "workspace", "query": fieldObject{}, "display": with(fieldObject{"background": "sky"})}, "", "preset")
	presetView := workspace + "/views/" + preset["id"].(string)
	if swapped := backgroundUpload(t, owner, presetView, `"1"`, webpPixel, 200); swapped["display"].(map[string]any)["background"] != nil || backgroundID(swapped) == "" {
		t.Fatalf("preset not replaced: %v", swapped)
	}
	cleared, _ := issueRequest(t, owner, 200, "DELETE", presetView+"/background-image", nil, `"2"`, "")
	if backgroundID(cleared) != "" || cleared["version"] != float64(3) {
		t.Fatalf("delete: %v", cleared)
	}
	downloadFixture(t, member, presetView+"/background-image", 404)
	issueRequest(t, owner, 404, "DELETE", presetView+"/background-image", nil, `"3"`, "")
	// A display naming another view's image (only by editing the database) serves nothing.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE saved_views SET display = display || jsonb_build_object('backgroundImage', $2::text) WHERE id = $1`,
		preset["id"], mineImage); err != nil {
		t.Fatal(err)
	}
	downloadFixture(t, member, presetView+"/background-image", 404)

	// Public boards show no image.
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	project := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Public"}, "", "public")
	workspaceRequest(t, owner, 200, "PATCH", workspace, map[string]string{"name": "Primary", "publicBoards": "admins"}, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	pub, _ := issueRequest(t, owner, 201, "POST", project+"/publications", fieldObject{"name": "Public", "layout": "board", "fields": []string{"status"}, "issueIds": []any{issue["id"]}}, "", "")
	if code, _, raw, _ := publicGet(t, owner.srv, "/api/v2/public/boards/"+strings.TrimPrefix(pub["url"].(string), origin+"/p/"), "198.51.100.1", ""); code != 200 ||
		strings.Contains(raw, third) || strings.Contains(raw, "background") {
		t.Fatalf("public board: %d %s", code, raw)
	}

	// A view image is not an issue attachment: not reachable through issue routes or documents.
	issuePath := workspace + "/issues/" + issue["id"].(string)
	issueRequest(t, owner, 404, "GET", issuePath+"/attachments/"+third, nil, "", "")
	downloadFixture(t, owner, issuePath+"/attachments/"+third+"/content?inline=true", 404)
	issueRequest(t, owner, 404, "DELETE", issuePath+"/attachments/"+third, nil, `"1"`, "")
	issueRequest(t, owner, 422, "PATCH", issuePath, fieldObject{"description": document(fieldObject{"type": "image",
		"attrs": fieldObject{"src": "schoty-attachment:" + third, "alt": "board"}})}, `"1"`, "")
	if state(third) != "ready" {
		t.Fatal("issue routes touched the view image")
	}

	// A project view: readers 200, readers who may not edit 403, no project access 404; guests
	// do not read workspace views.
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	grantFixture(t, owner, project, "userId", readerID, "contributor")
	guest, _ := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	projectView, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Project", "scope": "project", "scopeId": leafID(project), "query": fieldObject{}}, "", "project-view")
	projectPath := workspace + "/views/" + projectView["id"].(string)
	projectImage := backgroundID(backgroundUpload(t, owner, projectPath, `"1"`, webpPixel, 200))
	downloadFixture(t, reader, projectPath+"/background-image", 200)
	// Only image types are served, whatever the row says.
	setMedia := func(media string) {
		if _, err := d.Owner.Exec(t.Context(), `UPDATE issue_attachments SET media_type = $2 WHERE id = $1`, projectImage, media); err != nil {
			t.Fatal(err)
		}
	}
	setMedia("text/html")
	downloadFixture(t, reader, projectPath+"/background-image", 404)
	setMedia("image/webp")
	backgroundUpload(t, reader, projectPath, `"2"`, webpPixel, 403)
	downloadFixture(t, member, projectPath+"/background-image", 404)
	backgroundUpload(t, member, projectPath, `"2"`, webpPixel, 404)
	downloadFixture(t, guest, view+"/background-image", 404)

	// Workspace archive: images of the workspace and project views travel, the personal one does not.
	code, archive := rawRequest(t, owner, "GET", workspace+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("archive export: %d", code)
	}
	code, body := rawRequest(t, owner, "POST", "/api/v2/workspaces/import?slug=imported&name=Imported", "application/zip", archive)
	if code != 201 {
		t.Fatalf("import: %d %s", code, body)
	}
	var result struct {
		Workspace struct{ ID string } `json:"workspace"`
		Rows      map[string]int      `json:"rows"`
	}
	mustDecode(t, body, &result)
	// Archives whose view image row is malformed or whose bytes are not an image are refused.
	html := []byte("<!doctype html><script>alert(1)</script>")
	htmlSum := sha256.Sum256(html)
	editRow := func(edit func(line string) string, file []byte) []byte {
		return rezip(t, archive, func(name string, data []byte) []byte {
			if name == "export.ndjson" {
				lines := strings.Split(string(data), "\n")
				for i, line := range lines {
					if strings.Contains(line, `"table":"issue_attachments"`) && strings.Contains(line, third) {
						lines[i] = edit(line)
					}
				}
				return []byte(strings.Join(lines, "\n"))
			}
			if name == "attachments/"+third && file != nil {
				return file
			}
			return data
		}, nil)
	}
	for name, bad := range map[string][]byte{
		"both owners": editRow(func(l string) string {
			return regexp.MustCompile(`"issue_id": ?null`).ReplaceAllString(l, `"issue_id":"`+issue["id"].(string)+`"`)
		}, nil),
		"unknown view": editRow(func(l string) string { return strings.Replace(l, created["id"].(string), uuid.NewString(), 1) }, nil),
		"not an image": editRow(func(l string) string {
			l = regexp.MustCompile(`"byte_size": ?\d+`).ReplaceAllString(l, `"byte_size":`+strconv.Itoa(len(html)))
			return regexp.MustCompile(`"sha256": ?"[0-9a-f]{64}"`).ReplaceAllString(l, `"sha256":"`+hex.EncodeToString(htmlSum[:])+`"`)
		}, html),
	} {
		if code, body := rawRequest(t, owner, "POST", "/api/v2/workspaces/import?slug=bad-"+strings.ReplaceAll(name, " ", "-")+"&name=Bad", "application/zip", bad); code != 422 {
			t.Errorf("%s: %d %s", name, code, body)
		}
	}
	imported := "/api/v2/workspaces/" + result.Workspace.ID
	views, _ := issueRequest(t, owner, 200, "GET", imported+"/views", nil, "", "")
	var copyPath, copyImage string
	for _, v := range views["items"].([]any) {
		if v := v.(map[string]any); v["name"] == "Roadmap 2" {
			copyPath, copyImage = imported+"/views/"+v["id"].(string), backgroundID(v)
		}
	}
	if result.Rows["issue_attachments"] != 2 || copyPath == "" || copyImage == "" || copyImage == third {
		t.Fatalf("imported views %v, rows %v", views, result.Rows)
	}
	if _, got := downloadFixture(t, owner, copyPath+"/background-image", 200); !bytes.Equal(got, webpPixel) {
		t.Fatal("imported image bytes differ")
	}

	// Backup and restore keep it.
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	backupArchive, _ := createArchive(t, backup.Source{Owner: d.Owner, AttachmentRoot: files, MasterKey: key, AppVersion: "test"})
	target := dbtest.Empty(t)
	restoredFiles := filepath.Join(t.TempDir(), "attachments")
	if _, err := backup.Restore(t.Context(), opener(backupArchive), backup.Target{Owner: target, AppRole: "schoty_app", AttachmentRoot: restoredFiles,
		MasterKey: key, KeepSessions: true}); err != nil {
		t.Fatal(err)
	}
	restored := serveRestored(t, target, restoredFiles)
	restored.cookie = owner.cookie
	if _, got := downloadFixture(t, restored, view+"/background-image", 200); !bytes.Equal(got, webpPixel) {
		t.Fatal("restored image bytes differ")
	}

	// Quota: a reservation fills it, the next upload is refused.
	reserve := attachmentInput("big.bin", make([]byte, 1))
	reserve["byteSize"] = 6 << 20
	issueRequest(t, owner, 201, "POST", issuePath+"/attachments/initiate", reserve, `"1"`, "reserve")
	noise := image.NewRGBA(image.Rect(0, 0, 600, 400))
	_, _ = rand.Read(noise.Pix)
	var noisy bytes.Buffer
	_ = png.Encode(&noisy, noise)
	if refused := backgroundUpload(t, owner, view, `"6"`, noisy.Bytes(), 409); refused["code"] != "attachment_quota" {
		t.Fatalf("quota: %v", refused)
	}

	// After commit the cleanup job removes replaced objects, and the view's deletion its image.
	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), func(cfg *river.Config) { storage.Register(d.App, cfg) })
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = queue.Stop(context.Background()) })
	removed := func(ids ...string) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for _, id := range ids {
			for state(id) != "deleted" {
				if time.Now().After(deadline) {
					t.Fatalf("object %s not cleaned up (%s)", id, state(id))
				}
				time.Sleep(50 * time.Millisecond)
			}
			if _, err := os.Stat(object(id)); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("object %s still on disk: %v", id, err)
			}
		}
	}
	removed(first, second)
	if _, err := os.Stat(object(third)); err != nil {
		t.Fatalf("current image removed: %v", err)
	}
	issueRequest(t, owner, 204, "DELETE", view, nil, `"6"`, "")
	removed(third)
	downloadFixture(t, owner, view+"/background-image", 404)
}
