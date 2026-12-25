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

// ADR 0120 (A02-9): migration 00085 lets a session record the second step it finished with (totp,
// recovery_code) and still refuses any other value; rolling back turns those sessions into password sessions.
func TestSessionSecondStepMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	var user uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
		VALUES ('u@example.test','u@example.test','U',decode(repeat('44',32),'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	insert := func(method string) error {
		_, err := d.Owner.Exec(ctx, `INSERT INTO sessions (user_id, kind, auth_method, idle_expires_at, absolute_expires_at)
			VALUES ($1, 'native', $2, now() + interval '1 day', now() + interval '1 day')`, user, method)
		return err
	}
	if _, err := migrations.DownTo(ctx, 84); err != nil {
		t.Fatal(err)
	}
	if err := insert("totp"); err == nil {
		t.Fatal("totp accepted before the migration")
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"totp", "recovery_code", "invite", "setup"} {
		if err := insert(method); err != nil {
			t.Fatalf("%s refused: %v", method, err)
		}
	}
	if err := insert("telepathy"); err == nil {
		t.Fatal("an unknown method was accepted")
	}

	if _, err := migrations.DownTo(ctx, 84); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE auth_method IN ('totp', 'recovery_code')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after rollback: %d, %v", left, err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE auth_method = 'password'`).Scan(&left); err != nil || left != 2 {
		t.Fatalf("rolled-back sessions are password sessions: %d, %v", left, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}
