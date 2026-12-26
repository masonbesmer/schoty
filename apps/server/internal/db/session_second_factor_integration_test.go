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

// V9-5a: migration 00051 backfills sessions.second_factor only where it is provable (a
// passkey sign-in, or a second-factor step in the audit trail of the same user), and rolls back.
func TestSessionSecondFactorMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 50); err != nil {
		t.Fatal(err)
	}
	var user, other uuid.UUID
	for i, id := range []*uuid.UUID{&user, &other} {
		if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
			VALUES ($1,$1,'U',decode(repeat($2,32),'hex')) RETURNING id`, []string{"u@example.test", "o@example.test"}[i], []string{"44", "55"}[i]).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	session := func(method string, revoked bool) uuid.UUID {
		var id uuid.UUID
		if err := d.Owner.QueryRow(ctx, `INSERT INTO sessions (user_id, kind, auth_method, idle_expires_at, absolute_expires_at, revoked_at)
			VALUES ($1, 'native', $2, now() + interval '1 day', now() + interval '1 day', CASE WHEN $3 THEN now() END) RETURNING id`, user, method, revoked).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	passkey, verified, forged, plain, revoked := session("passkey", false), session("password", false), session("password", false), session("oidc", false), session("passkey", true)
	audit := func(actor, target uuid.UUID) {
		if _, err := d.Owner.Exec(ctx, `INSERT INTO audit_events (actor_user_id, action, target_type, target_id) VALUES ($1, 'mfa.verified', 'session', $2)`,
			actor, target.String()); err != nil {
			t.Fatal(err)
		}
	}
	audit(user, verified)
	audit(other, forged) // another user's entry proves nothing
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	want := map[uuid.UUID]bool{passkey: true, verified: true, forged: false, plain: false, revoked: false}
	for id, expected := range want {
		var got bool
		if err := d.Owner.QueryRow(ctx, `SELECT second_factor FROM sessions WHERE id = $1`, id).Scan(&got); err != nil || got != expected {
			t.Fatalf("session %s: second_factor %v, want %v (%v)", id, got, expected, err)
		}
	}

	if _, err := migrations.DownTo(ctx, 50); err != nil {
		t.Fatal(err)
	}
	var columns int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name IN ('sessions', 'auth_codes') AND column_name = 'second_factor'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("after rollback: %d columns, %v", columns, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}
