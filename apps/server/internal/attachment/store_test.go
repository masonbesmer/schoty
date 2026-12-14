package attachment

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

// A12-3: a .part file left by a process that died mid-upload does not block a retry; one
// that an upload in progress holds still does.
func TestStageReusesAbandonedPart(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	data := []byte("the whole attachment")
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	workspace, crashed, active := uuid.New(), uuid.New(), uuid.New()
	if err := os.Mkdir(filepath.Join(dir, workspace.String()), 0700); err != nil {
		t.Fatal(err)
	}
	part := func(id uuid.UUID) string { return filepath.Join(dir, workspace.String(), id.String()+".part") }

	// The killed upload's bytes, longer than the retry's: the retry must replace them.
	if err := os.WriteFile(part(crashed), bytes.Repeat([]byte("x"), 100), 0600); err != nil {
		t.Fatal(err)
	}
	staged, err := s.Stage(workspace, crashed, int64(len(data)), digest, bytes.NewReader(data))
	if err != nil {
		t.Fatalf("retry after a crash: %v", err)
	}
	// While staged, the reservation stays busy.
	if _, err := s.Stage(workspace, crashed, int64(len(data)), digest, bytes.NewReader(data)); !errors.Is(err, ErrBusy) {
		t.Fatalf("second upload while staged: %v", err)
	}
	if err := staged.Commit(); err != nil {
		t.Fatal(err)
	}
	f, err := s.Read(workspace, crashed, int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(f)
	f.Close()
	if !bytes.Equal(got, data) {
		t.Fatalf("stored %q", got)
	}

	// An upload in progress (another process) holds its .part locked.
	if err := os.WriteFile(part(active), []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	held, err := os.Open(part(active))
	if err != nil {
		t.Fatal(err)
	}
	if !lockFile(held) {
		t.Fatal("lock")
	}
	if _, err := s.Stage(workspace, active, int64(len(data)), digest, bytes.NewReader(data)); !errors.Is(err, ErrBusy) {
		t.Fatalf("upload in progress: %v", err)
	}
	held.Close()

	// Bytes that do not match the reservation are still refused, and leave nothing behind.
	if _, err := s.Stage(workspace, active, int64(len(data)), digest, bytes.NewReader([]byte("something else entirely"))); !errors.Is(err, ErrInvalidBytes) {
		t.Fatalf("wrong bytes: %v", err)
	}
	if _, err := os.Stat(part(active)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("part after refusal: %v", err)
	}
}
