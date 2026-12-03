//go:build integration

package db_test

import (
	"strings"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"
)

// An older binary must not run against a schema a newer release migrated (docs/09).
func TestMigrateRefusesNewerSchema(t *testing.T) {
	d := dbtest.New(t)
	if err := db.Migrate(t.Context(), d.Owner); err != nil {
		t.Fatalf("re-running migrations at the latest version: %v", err)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO goose_db_version (version_id, is_applied) VALUES ($1, true)`, db.LatestVersion()+1); err != nil {
		t.Fatal(err)
	}
	err := db.Migrate(t.Context(), d.Owner)
	if err == nil || !strings.Contains(err.Error(), "is newer than this binary") {
		t.Fatalf("newer schema: %v", err)
	}
}
