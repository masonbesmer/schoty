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
	t.Parallel()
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

// Migrate grants the app role River's functions only; a function revoked from PUBLIC
// stays out of the app's reach unless its migration grants it (V9 AZ-2).
func TestMigrateGrantsOnlyRiverFunctions(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), `CREATE FUNCTION owner_only() RETURNS int LANGUAGE sql AS 'SELECT 1';
		REVOKE ALL ON FUNCTION owner_only() FROM PUBLIC`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(t.Context(), d.Owner); err != nil {
		t.Fatal(err)
	}
	var ownerOnly, river, granted bool
	if err := d.Owner.QueryRow(t.Context(), `SELECT has_function_privilege('schoty_app', 'owner_only()', 'EXECUTE'),
		bool_and(has_function_privilege('schoty_app', p.oid, 'EXECUTE')) FILTER (WHERE p.proname LIKE 'river\_%'),
		has_function_privilege('schoty_app', 'pending_notification_emails(integer)', 'EXECUTE')
		FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`).Scan(&ownerOnly, &river, &granted); err != nil {
		t.Fatal(err)
	}
	if ownerOnly || !river || !granted {
		t.Fatalf("owner-only %v, river %v, explicit grant %v", ownerOnly, river, granted)
	}
	if _, err := d.App.Exec(t.Context(), `SELECT owner_only()`); err == nil {
		t.Fatal("app role executed an owner-only function")
	}
}
