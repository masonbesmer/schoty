// Package dbtest provisions a fresh, migrated PostgreSQL database per test.
// It needs ATLAS_TEST_DATABASE_URL pointing at a disposable superuser connection
// (see `make test-integration`); tests skip when it is unset.
package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"atlas/internal/db"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// appPassword is only valid inside the throwaway test container.
const appPassword = "atlas-test-app-only"

type DB struct {
	Owner *pgxpool.Pool // superuser: setup and assertions that must bypass RLS
	App   *pgxpool.Pool // atlas_app: what production code uses
}

func New(t *testing.T) *DB {
	t.Helper()
	admin := os.Getenv("ATLAS_TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("ATLAS_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "atlas_test_" + hex.EncodeToString(b)

	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	// Roles are cluster-wide: serialize migrations/role changes across parallel test
	// packages with an advisory lock in the shared admin database (held until return).
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock(727274)"); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		c, err := pgx.Connect(context.Background(), admin)
		if err == nil {
			_, _ = c.Exec(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)")
			_ = c.Close(context.Background())
		}
	})

	ownerCfg, err := pgxpool.ParseConfig(admin)
	if err != nil {
		t.Fatal(err)
	}
	ownerCfg.ConnConfig.Database = name
	owner, err := pgxpool.NewWithConfig(ctx, ownerCfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(owner.Close)
	if err := db.Migrate(ctx, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "ALTER ROLE atlas_app LOGIN PASSWORD '"+appPassword+"'"); err != nil {
		t.Fatal(err)
	}

	appCfg := ownerCfg.Copy()
	appCfg.ConnConfig.User = "atlas_app"
	appCfg.ConnConfig.Password = appPassword
	app, err := pgxpool.NewWithConfig(ctx, appCfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	return &DB{Owner: owner, App: app}
}
