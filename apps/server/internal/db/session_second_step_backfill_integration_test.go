//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// ADR 0127 (A13-1): migration 00092 names the second step of sessions that finished it before 00085,
// from their mfa.verified audit row, and leaves every other session as it was.
func TestSessionSecondStepBackfillMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 91); err != nil {
		t.Fatal(err)
	}
	users := map[string]uuid.UUID{}
	for i, name := range []string{"u", "other"} {
		var id uuid.UUID
		if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
			VALUES ($1,$1,$1,decode(repeat($2,32),'hex')) RETURNING id`, name+"@example.test", []string{"45", "46"}[i]).Scan(&id); err != nil {
			t.Fatal(err)
		}
		users[name] = id
	}
	user := users["u"]
	session := func(secondFactor, revoked bool, audit string, actor uuid.UUID) uuid.UUID {
		t.Helper()
		var id uuid.UUID
		if err := d.Owner.QueryRow(ctx, `INSERT INTO sessions (user_id, kind, auth_method, second_factor, revoked_at, idle_expires_at, absolute_expires_at)
			VALUES ($1, 'native', 'password', $2, CASE WHEN $3::boolean THEN now() END, now() + interval '1 day', now() + interval '1 day') RETURNING id`,
			user, secondFactor, revoked).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if audit != "" {
			if _, err := d.Owner.Exec(ctx, `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, details)
				VALUES ($1, 'mfa.verified', 'session', $2, jsonb_build_object('method', $3::text))`, actor, id.String(), audit); err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	want := map[uuid.UUID]string{
		session(true, false, "totp", user):           "totp",
		session(true, false, "recovery_code", user):  "recovery_code",
		session(true, false, "", user):               "password", // turned on its first factor while signed in
		session(false, false, "totp", user):          "password", // no second factor: the row is not this sign-in's
		session(true, true, "totp", user):            "password", // revoked: left alone
		session(true, false, "totp", users["other"]): "password", // someone else's row
		session(true, false, "telepathy", user):      "password",
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	for id, method := range want {
		var got string
		if err := d.Owner.QueryRow(ctx, `SELECT auth_method FROM sessions WHERE id = $1`, id).Scan(&got); err != nil || got != method {
			t.Errorf("session %s: %q, %v; want %q", id, got, err, method)
		}
	}
	var forced bool
	if err := d.Owner.QueryRow(ctx, `SELECT relforcerowsecurity FROM pg_class WHERE relname = 'audit_events'`).Scan(&forced); err != nil || !forced {
		t.Fatalf("audit_events row-level security forced again: %v %v", forced, err)
	}
}
