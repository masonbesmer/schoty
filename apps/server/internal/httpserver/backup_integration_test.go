//go:build integration

package httpserver_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/backup"
	"schoty/internal/db"
	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"

	"filippo.io/age"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type backupFixture struct {
	d          *dbtest.DB
	owner      *client
	files      string
	masterKey  []byte
	issuePath  string
	assetPath  string
	assetBytes []byte
}

// seedBackupFixture builds an instance with two workspaces, an issue, a comment, a
// ready attachment, a deleting attachment, and a reservation without bytes.
func seedBackupFixture(t *testing.T) backupFixture {
	t.Helper()
	files := t.TempDir()
	storage, err := attachment.Open(files, 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, _, _ := bootMembershipServerWithStorage(t, storage)
	project := createProjectFixture(t, owner, workspace, "ops", "OPS", "Ops")
	_, path := createGraphIssue(t, owner, workspace, project, "Restorable", nil)
	issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText("Survives restore")))}, `"1"`, "c1")
	upload := func(name string, data []byte, key string) string {
		row, _ := issueRequest(t, owner, 201, "POST", path+"/attachments/initiate", attachmentInput(name, data), `"1"`, key)
		asset := path + "/attachments/" + row["id"].(string)
		uploadFixture(t, owner, asset, `"1"`, data, 200)
		issueRequest(t, owner, 200, "POST", asset+"/complete", nil, `"2"`, key+"-done")
		return asset
	}
	kept := make([]byte, 300_000)
	_, _ = rand.Read(kept)
	asset := upload("kept.bin", kept, "a1")
	removed := upload("removed.bin", []byte("removed later"), "a2")
	issueRequest(t, owner, 204, "DELETE", removed, nil, `"3"`, "")
	issueRequest(t, owner, 201, "POST", path+"/attachments/initiate", attachmentInput("pending.bin", []byte("never sent")), `"1"`, "a3")
	// A custom field value: its deferred foreign key once made restore fail (SQLSTATE 55006).
	if _, err := d.Owner.Exec(t.Context(), `WITH i AS (SELECT workspace_id, id FROM issues WHERE title = 'Restorable'),
	  f AS (INSERT INTO custom_field_defs (workspace_id, kind, definition) SELECT workspace_id, 'short-text', '{"kind":"short-text","name":"Customer"}' FROM i RETURNING workspace_id, id)
	  INSERT INTO issue_field_values (workspace_id, issue_id, field_id, kind, value) SELECT i.workspace_id, i.id, f.id, 'short-text', '{"text":"Acme"}' FROM i JOIN f USING (workspace_id)`); err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	return backupFixture{d: d, owner: owner, files: files, masterKey: key, issuePath: path, assetPath: asset, assetBytes: kept}
}

func (f backupFixture) source(recipients ...age.Recipient) backup.Source {
	return backup.Source{Owner: f.d.Owner, AttachmentRoot: f.files, MasterKey: f.masterKey, AppVersion: "test", Recipients: recipients}
}

func createArchive(t *testing.T, src backup.Source) ([]byte, *backup.Result) {
	t.Helper()
	var buf bytes.Buffer
	res, err := backup.Create(t.Context(), src, &buf)
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), res
}

func opener(b []byte) backup.Opener {
	return func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(b)), nil }
}

// tableDump returns every row of every archived table in a stable order.
func tableDump(t *testing.T, pool *pgxpool.Pool, m *backup.Manifest) map[string]string {
	t.Helper()
	out := map[string]string{}
	conn, err := pool.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	for _, tb := range m.Tables {
		cols := make([]string, len(tb.Columns))
		for i, c := range tb.Columns {
			cols[i] = pgx.Identifier{c}.Sanitize()
		}
		var buf bytes.Buffer
		list := strings.Join(cols, ", ")
		if _, err := conn.Conn().PgConn().CopyTo(t.Context(), &buf, "COPY (SELECT "+list+" FROM "+pgx.Identifier{tb.Name}.Sanitize()+" ORDER BY "+list+") TO STDOUT"); err != nil {
			t.Fatal(tb.Name, err)
		}
		out[tb.Name] = buf.String()
	}
	return out
}

func TestBackupRestoresCleanInstallation(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	id, _ := age.GenerateX25519Identity()
	archive, res := createArchive(t, f.source(id.Recipient()))
	if !res.Manifest.Encrypted || len(res.Manifest.Files) != 2 || bytes.Contains(archive, []byte("Survives restore")) {
		t.Fatalf("expected an encrypted archive with the ready and deleting objects, got %d files", len(res.Manifest.Files))
	}

	target := dbtest.Empty(t)
	files := filepath.Join(t.TempDir(), "attachments")
	m, err := backup.Restore(t.Context(), opener(archive), backup.Target{Owner: target, AppRole: "schoty_app", AttachmentRoot: files,
		MasterKey: f.masterKey, Identities: []age.Identity{id}, KeepSessions: true})
	if err != nil {
		t.Fatal(err)
	}
	before, after := tableDump(t, f.d.Owner, m), tableDump(t, target, m)
	for name, rows := range before {
		if after[name] != rows {
			t.Errorf("table %s differs after restore", name)
		}
	}
	if before["issue_comments"] == "" || before["users"] == "" || before["issue_field_values"] == "" {
		t.Fatal("fixture did not produce data")
	}
	for _, obj := range m.Files {
		rel := strings.TrimPrefix(obj.Path, "files/")
		want, _ := os.ReadFile(filepath.Join(f.files, rel))
		got, err := os.ReadFile(filepath.Join(files, rel))
		if err != nil || !bytes.Equal(want, got) {
			t.Fatalf("object %s differs: %v", rel, err)
		}
		if info, _ := os.Stat(filepath.Join(files, rel)); info.Mode().Perm() != 0600 {
			t.Fatalf("restored object mode %v", info.Mode().Perm())
		}
	}
	var seqSource, seqTarget int64
	_ = f.d.Owner.QueryRow(t.Context(), `SELECT last_value FROM outbox_events_seq_seq`).Scan(&seqSource)
	_ = target.QueryRow(t.Context(), `SELECT last_value FROM outbox_events_seq_seq`).Scan(&seqTarget)
	if seqSource == 0 || seqSource != seqTarget {
		t.Fatalf("identity sequence not restored: %d vs %d", seqSource, seqTarget)
	}

	// The restored instance serves the same session, issue, and bytes.
	restored := serveRestored(t, target, files)
	restored.cookie = f.owner.cookie
	issue, _ := issueRequest(t, restored, 200, "GET", f.issuePath, nil, "", "")
	if issue["title"] != "Restorable" {
		t.Fatalf("restored issue %v", issue["title"])
	}
	if _, got := downloadFixture(t, restored, f.assetPath+"/content", 200); !bytes.Equal(got, f.assetBytes) {
		t.Fatal("restored attachment bytes differ")
	}
	// New writes do not collide with restored keys or sequences.
	issueRequest(t, restored, 201, "POST", f.issuePath+"/comments", fieldObject{"body": document(paragraph(richText("After")))}, `"1"`, "after")

	// A second restore into the now-used target is refused before touching anything.
	_, err = backup.Restore(t.Context(), opener(archive), backup.Target{Owner: target, AppRole: "schoty_app",
		AttachmentRoot: t.TempDir(), MasterKey: f.masterKey, Identities: []age.Identity{id}})
	if !errors.Is(err, backup.ErrTargetRunning) {
		t.Fatalf("restore with a connected server: %v", err)
	}
}

func serveRestored(t *testing.T, owner *pgxpool.Pool, files string) *client {
	t.Helper()
	storage, err := attachment.Open(files, 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	app := dbtest.AppPool(t, owner)
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: app,
		Identity: identity.New(app), Sec: httpserver.Security{BaseURL: base}, Attachments: storage}))
	t.Cleanup(srv.Close)
	return &client{t: t, srv: srv}
}

func TestRestoreRevokesSessionsByDefault(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	archive, _ := createArchive(t, f.source())
	target := dbtest.Empty(t)
	files := t.TempDir()
	if _, err := backup.Restore(t.Context(), opener(archive), backup.Target{Owner: target, AppRole: "schoty_app",
		AttachmentRoot: files, MasterKey: f.masterKey}); err != nil {
		t.Fatal(err)
	}
	restored := serveRestored(t, target, files)
	restored.cookie = f.owner.cookie
	issueRequest(t, restored, 401, "GET", f.issuePath, nil, "", "")
	workspaceRequest(t, restored, 200, "POST", "/api/v4/auth/login", map[string]string{"email": "owner@example.com", "password": workspaceFixturePassword}, sameOrigin)
}

func TestBackupAndRestoreFailSafely(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	id, _ := age.GenerateX25519Identity()
	other, _ := age.GenerateX25519Identity()
	plain, _ := createArchive(t, f.source())
	sealed, _ := createArchive(t, f.source(id.Recipient()))

	if _, err := backup.Verify(opener(sealed), nil); !errors.Is(err, backup.ErrEncrypted) {
		t.Fatalf("encrypted archive without identity: %v", err)
	}
	if _, err := backup.Verify(opener(sealed), []age.Identity{other}); err == nil {
		t.Fatal("wrong identity accepted")
	}
	if _, err := backup.Verify(opener(sealed), []age.Identity{id}); err != nil {
		t.Fatal(err)
	}
	flipped := bytes.Clone(plain)
	flipped[len(flipped)/2] ^= 0xff
	tamperedSealed := bytes.Clone(sealed)
	tamperedSealed[len(tamperedSealed)/2] ^= 0xff
	for name, bad := range map[string][]byte{"flipped": flipped, "truncated": plain[:len(plain)*2/3], "sealed": tamperedSealed} {
		if _, err := backup.Verify(opener(bad), []age.Identity{id}); err == nil {
			t.Fatalf("%s archive verified", name)
		}
	}

	restore := func(archive backup.Opener, key []byte) (*pgxpool.Pool, string, error) {
		target, files := dbtest.Empty(t), t.TempDir()
		_, err := backup.Restore(t.Context(), archive, backup.Target{Owner: target, AppRole: "schoty_app",
			AttachmentRoot: files, MasterKey: key, Identities: []age.Identity{id}})
		return target, files, err
	}
	untouched := func(name string, target *pgxpool.Pool, files string) {
		t.Helper()
		var users bool
		if err := target.QueryRow(t.Context(), `SELECT to_regclass('public.users') IS NOT NULL`).Scan(&users); err != nil {
			t.Fatal(err)
		}
		if users {
			var n int
			_ = target.QueryRow(t.Context(), `SELECT count(*) FROM users`).Scan(&n)
			if n != 0 {
				t.Fatalf("%s: failed restore left %d users", name, n)
			}
		}
		if entries, _ := os.ReadDir(files); len(entries) != 0 {
			t.Fatalf("%s: failed restore left %d attachment entries", name, len(entries))
		}
	}
	wrongKey := bytes.Clone(f.masterKey)
	wrongKey[0] ^= 1
	if target, files, err := restore(opener(plain), wrongKey); !errors.Is(err, backup.ErrMasterKey) {
		t.Fatalf("wrong master key: %v", err)
	} else {
		untouched("master key", target, files)
	}
	if target, files, err := restore(opener(flipped), f.masterKey); err == nil {
		t.Fatal("corrupt archive restored")
	} else {
		untouched("corrupt", target, files)
	}

	// The archive changes between the verify and apply passes: the load rolls back,
	// written objects are removed, and the same target accepts a good archive after.
	issueRequest(t, f.owner, 201, "POST", f.issuePath+"/comments", fieldObject{"body": document(paragraph(richText("Later")))}, `"1"`, "later")
	newer, _ := createArchive(t, f.source())
	calls := 0
	swapping := func() (io.ReadCloser, error) {
		calls++
		if calls == 1 {
			return io.NopCloser(bytes.NewReader(plain)), nil
		}
		return io.NopCloser(bytes.NewReader(newer)), nil
	}
	target, files, err := restore(swapping, f.masterKey)
	if !errors.Is(err, backup.ErrCorrupt) {
		t.Fatalf("archive swapped mid-restore: %v", err)
	}
	untouched("swapped", target, files)
	if _, err := backup.Restore(t.Context(), opener(newer), backup.Target{Owner: target, AppRole: "schoty_app",
		AttachmentRoot: files, MasterKey: f.masterKey}); err != nil {
		t.Fatalf("retry after a failed restore: %v", err)
	}

	// Never silently omit: a missing object fails the backup.
	var name string
	if err := f.d.Owner.QueryRow(t.Context(), `SELECT workspace_id || '/' || id || '.blob' FROM issue_attachments WHERE state = 'ready' LIMIT 1`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(f.files, name)); err != nil {
		t.Fatal(err)
	}
	if _, err := backup.Create(t.Context(), f.source(), io.Discard); err == nil || !strings.Contains(err.Error(), "attachment") {
		t.Fatalf("backup without an object: %v", err)
	}
}

func TestBackupBarrierDefersAttachmentDeletion(t *testing.T) {
	// Serial (ADR 0202): holds the backup barrier on purpose.
	d := dbtest.New(t)
	ctx := context.Background()
	conn, err := d.Owner.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, db.BackupBarrier); err != nil {
		t.Fatal(err)
	}
	try := func() bool {
		var held bool
		if err := pgx.BeginFunc(ctx, d.App, func(tx pgx.Tx) (err error) {
			held, err = db.TryHoldBackupBarrier(ctx, tx)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return held
	}
	if try() {
		t.Fatal("deletion proceeded during a backup")
	}
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_unlock($1)`, db.BackupBarrier); err != nil {
		t.Fatal(err)
	}
	if !try() {
		t.Fatal("deletion still blocked after the backup")
	}
}

// A non-regular file in place of an attachment (a FIFO would block a plain open) fails the
// backup at once instead of hanging it (V10-1 S3).
func TestBackupRefusesNonRegularAttachment(t *testing.T) {
	t.Parallel()
	f := seedBackupFixture(t)
	id := f.assetPath[strings.LastIndex(f.assetPath, "/")+1:]
	matches, err := filepath.Glob(filepath.Join(f.files, "*", id+".blob"))
	if err != nil || len(matches) != 1 {
		t.Fatalf("attachment file: %v %v", matches, err)
	}
	if err := os.Remove(matches[0]); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(matches[0], 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	_, err = backup.Create(ctx, f.source(), io.Discard)
	if err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Fatalf("FIFO attachment: %v", err)
	}
}
