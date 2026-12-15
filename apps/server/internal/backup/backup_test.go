package backup

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestEntryNamesRejectAnythingUnwritten(t *testing.T) {
	workspace, id := uuid.New(), uuid.New()
	if _, o, i, ok := parseEntry(fileEntry(workspace, id)); !ok || o != workspace || i != id {
		t.Fatal("own file entry rejected")
	}
	if table, _, _, ok := parseEntry(tableEntry("issue_comments")); !ok || table != "issue_comments" {
		t.Fatal("own table entry rejected")
	}
	for _, name := range []string{
		"files/../../etc/passwd", "files/" + workspace.String() + "/../" + id.String() + ".blob",
		"files/" + workspace.String() + "/" + id.String() + ".blob/x", "files/" + workspace.String() + "/" + id.String(),
		"files/" + workspace.String() + "/" + uuid.New().String()[:35] + "X.blob", "files/" + workspace.String() + "x/" + id.String() + ".blob",
		"/files/" + workspace.String() + "/" + id.String() + ".blob", "db/../x.copy", "db/Users.copy", "db/a;drop.copy", "other.txt",
		"files/" + "urn:uuid:" + workspace.String() + "/" + id.String() + ".blob",
	} {
		if _, _, _, ok := parseEntry(name); ok {
			t.Errorf("accepted %q", name)
		}
	}
}

func TestPruneKeepsDailyAndWeekly(t *testing.T) {
	start := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC) // Tuesday
	var names []string
	for d := range 40 {
		names = append(names, ArchiveName(start.AddDate(0, 0, -d), d%2 == 0))
	}
	extra := ArchiveName(start.Add(-time.Hour), false) // earlier run on the newest day
	names = append(names, extra, "notes.txt")
	drop := prune(names, names[0], 7, 4, start.Add(25*time.Hour)) // nothing is younger than 24 h
	keep := map[string]bool{}
	for _, n := range names {
		if !slices.Contains(drop, n) {
			keep[n] = true
		}
	}
	// 7 newest days (Nov 25 - Dec 1) span ISO weeks 49 and 48; weeks 47 and 46 add
	// their newest archives (Nov 22, Nov 15). Unrecognized names are never touched.
	if len(keep) != 7+2+1 || !keep["notes.txt"] || keep[extra] || !keep[ArchiveName(start.AddDate(0, 0, -9), false)] || !keep[ArchiveName(start.AddDate(0, 0, -16), true)] {
		t.Fatalf("kept %d: %v", len(keep), keep)
	}
	for d := range 7 {
		if !keep[ArchiveName(start.AddDate(0, 0, -d), d%2 == 0)] {
			t.Fatalf("day %d pruned", d)
		}
	}
	if slices.Contains(prune([]string{extra, names[0]}, extra, 1, 1, start.Add(48*time.Hour)), extra) {
		t.Fatal("the archive just published must never be pruned")
	}
	// A13-2 (ADR 0100): archives younger than 24 h stay besides the per-day rule, so a
	// pre-upgrade backup survives a later backup the same day; older ones are pruned as before.
	preUpgrade := ArchiveName(start.Add(-time.Hour), false)
	scheduled := ArchiveName(start.Add(time.Hour), false)
	older := ArchiveName(start.Add(-23*time.Hour-time.Second), false) // 24 h and a second before scheduled
	drop = prune([]string{preUpgrade, scheduled, older, names[0]}, scheduled, 1, 1, start.Add(time.Hour))
	if slices.Contains(drop, preUpgrade) || slices.Contains(drop, names[0]) || !slices.Contains(drop, older) {
		t.Fatalf("recent archives: dropped %v", drop)
	}
}

func TestDailySchedule(t *testing.T) {
	d := Daily{Hour: 2, Minute: 30}
	at := func(s string) time.Time { v, _ := time.Parse(time.RFC3339, s); return v }
	for now, want := range map[string]string{
		"2026-12-01T01:00:00Z":      "2026-12-01T02:30:00Z",
		"2026-12-01T02:30:00Z":      "2026-12-02T02:30:00Z",
		"2026-12-31T23:59:00Z":      "2027-01-01T02:30:00Z",
		"2026-12-01T03:00:00+02:00": "2026-12-01T02:30:00Z",
	} {
		if got := d.Next(at(now)); !got.Equal(at(want)) {
			t.Errorf("Next(%s) = %s, want %s", now, got, want)
		}
	}
}

// A new River job kind must be classified: restore deletes outbound queued jobs and keeps
// internal ones (V9 FS-2).
func TestEveryJobKindIsClassified(t *testing.T) {
	kind := regexp.MustCompile(`\) Kind\(\) string \{ return "([a-z_]+)" \}`)
	var found []string
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		src, err := os.ReadFile(path)
		for _, m := range kind.FindAllSubmatch(src, -1) {
			found = append(found, string(m[1]))
		}
		return err
	})
	if err != nil || len(found) < 10 {
		t.Fatalf("scan: %v, %d kinds", err, len(found))
	}
	for _, k := range found {
		if !slices.Contains(outboundJobKinds, k) && !slices.Contains(internalJobKinds, k) {
			t.Errorf("job kind %s is neither outbound nor internal for restore", k)
		}
	}
}

func TestAuthenticateNeedsKeyAndMAC(t *testing.T) {
	key, other := make([]byte, 32), make([]byte, 32)
	other[0] = 1
	m := Manifest{Format: 1, SchemaVersion: 50, MasterKeyCheck: masterKeyCheck(key)}
	if err := Authenticate(&m, key); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("no MAC: %v", err)
	}
	m.ManifestMAC = manifestMAC(key, m)
	if err := Authenticate(&m, key); err != nil {
		t.Fatalf("genuine: %v", err)
	}
	if err := Authenticate(&m, other); !errors.Is(err, ErrMasterKey) {
		t.Fatalf("other key: %v", err)
	}
	m.SchemaVersion++
	if err := Authenticate(&m, key); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("edited manifest: %v", err)
	}
}

// A12-2: temporary files of a backup killed mid-run are swept; those of a running backup,
// and anything else in the target, are kept.
func TestSweepLeftoversKeepsRunningBackups(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-time.Hour)
	file := func(name string, at time.Time) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
		return name
	}
	partial := file(".schoty-backup-20261214T194103Z.tar.gz.age.partial", old)
	spool := file("schoty-backup-2743963007.copy", old)
	keep := []string{
		file(".schoty-backup-20261214T194951Z.tar.gz.partial", time.Now()), // just created, not yet locked
		file("schoty-backup-20261214T190000Z.tar.gz", old),
		file(".other.partial", old),
		file("schoty-backup-1.copy", old), // locked below: a running backup
	}
	running, err := os.Open(filepath.Join(dir, keep[3]))
	if err != nil {
		t.Fatal(err)
	}
	defer running.Close()
	if err := lockFile(running); err != nil {
		t.Fatal(err)
	}
	removed, err := sweepLeftovers(dir, time.Now().Add(-leftoverAge))
	slices.Sort(removed)
	if err != nil || !slices.Equal(removed, []string{partial, spool}) {
		t.Fatalf("removed %v, %v", removed, err)
	}
	for _, name := range keep {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}

	// A local store holds its unpublished archive locked while writing it.
	name := "schoty-backup-20261214T200000Z.tar.gz"
	if err := localStore(dir).Put(t.Context(), name, func(w io.Writer) error {
		tmp := filepath.Join(dir, "."+name+".partial")
		if err := os.Chtimes(tmp, old, old); err != nil {
			return err
		}
		if removed, _ := sweepLeftovers(dir, time.Now()); slices.Contains(removed, "."+name+".partial") {
			return errors.New("swept the archive being written")
		}
		_, err := w.Write([]byte("archive"))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(b) != "archive" {
		t.Fatalf("published %q %v", b, err)
	}
}
