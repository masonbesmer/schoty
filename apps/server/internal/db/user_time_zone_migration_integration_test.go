//go:build integration

package db_test

import (
	"os"
	"strings"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Migration 00065 (ADR 0095) adds a nullable time_zone to user_preferences: existing rows keep
// their accent and get NULL (the device's zone), names longer than 64 are refused, Down drops it.
func TestUserTimeZoneMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 64); err != nil {
		t.Fatal(err)
	}
	var user string
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('tz@example.test', 'tz@example.test', 'tz', decode(lpad('7a', 64, '0'), 'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO user_preferences (user_id, accent) VALUES ($1, 'teal')`, user); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var accent string
	var zone *string
	if err := d.Owner.QueryRow(ctx, `SELECT accent, time_zone FROM user_preferences WHERE user_id = $1`, user).Scan(&accent, &zone); err != nil {
		t.Fatal(err)
	}
	if accent != "teal" || zone != nil {
		t.Fatalf("existing row: accent %q zone %v", accent, zone)
	}
	if _, err := d.Owner.Exec(ctx, `UPDATE user_preferences SET time_zone = 'Europe/Berlin' WHERE user_id = $1`, user); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", strings.Repeat("A", 65)} {
		if _, err := d.Owner.Exec(ctx, `UPDATE user_preferences SET time_zone = $2 WHERE user_id = $1`, user, bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
	if _, err := migrations.DownTo(ctx, 64); err != nil {
		t.Fatal(err)
	}
	var columns int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'user_preferences' AND column_name = 'time_zone'`).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	if columns != 0 {
		t.Fatal("Down must drop time_zone")
	}
}
