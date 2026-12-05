package db

import (
	"errors"
	"io/fs"
	"slices"
	"strings"
	"testing"
)

func TestCheckUpgrade(t *testing.T) {
	known := []int64{1, 2, 3, 4, 5, 6}
	for _, c := range []struct {
		name    string
		s       Schema
		message string // "" means allowed
	}{
		{"empty database", Schema{}, ""},
		{"current", Schema{Applied: known}, ""},
		{"behind, supported", Schema{Applied: []int64{1, 2, 3, 4}}, ""},
		{"at the minimum", Schema{Applied: []int64{1, 2, 3}}, ""},
		{"newer than the binary", Schema{Applied: []int64{1, 2, 3, 4, 5, 6, 7}}, "database schema 7 is newer than this binary (6): run the release that migrated it"},
		{"unknown version", Schema{Applied: []int64{1, 2, 3, 40, 5}}, "database has migration 40, which this binary does not know: run the build that applied it"},
		{"gap", Schema{Applied: []int64{1, 2, 4, 5}}, "database schema 5 is missing migration 3: it was not migrated by a Schoty release; restore a backup"},
		{"atlas", Schema{Applied: []int64{1, 2, 3}, Atlas: true}, "created by an Atlas build (role atlas_app, atlas.* settings); take a backup, run `schoty admin migrate-atlas` once"},
		{"atlas wins over newer", Schema{Applied: []int64{1, 2, 3, 4, 5, 6, 7}, Atlas: true}, "schoty admin migrate-atlas"},
		{"too old", Schema{Applied: []int64{1, 2}}, "database schema 2 is older than the oldest supported schema (3, v0.1.0): it comes from a pre-release build; start a new installation"},
	} {
		t.Run(c.name, func(t *testing.T) {
			err := CheckUpgrade(c.s, known, 3)
			switch {
			case c.message == "" && err != nil:
				t.Fatalf("refused: %v", err)
			case c.message != "" && (!errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), c.message)):
				t.Fatalf("got %v, want refusal containing %q", err, c.message)
			}
		})
	}
}

// The shipped migrations create none of the forms atlasObjects counts, so a current
// database is never taken for an Atlas one.
func TestAtlasPatternsAbsent(t *testing.T) {
	entries, err := fs.ReadDir(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		sql, err := fs.ReadFile(migrations, "migrations/"+e.Name())
		if err != nil {
			t.Fatal(err)
		}
		for _, form := range []string{"'atlas.", "atlas_app", "FUNCTION atlas_", "atlas-attachment:"} {
			if strings.Contains(string(sql), form) {
				t.Errorf("%s contains %q", e.Name(), form)
			}
		}
	}
}

func TestKnownMatchesEmbeddedMigrations(t *testing.T) {
	known := Known()
	if !slices.IsSorted(known) || known[0] != 1 || LatestVersion() != known[len(known)-1] || MinimumVersion > LatestVersion() {
		t.Fatalf("known %v, latest %d", known, LatestVersion())
	}
	// The shipped history has no gaps, so a fully migrated database passes its own check.
	if err := CheckUpgrade(Schema{Applied: known}, known, MinimumVersion); err != nil {
		t.Fatal(err)
	}
}
