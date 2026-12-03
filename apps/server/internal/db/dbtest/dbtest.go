// Package dbtest provisions a fresh, migrated PostgreSQL database per test.
// It needs SCHOTY_TEST_DATABASE_URL pointing at a disposable superuser connection
// (see `make test-integration`); tests skip when it is unset.
package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"schoty/internal/db"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// appPassword is only valid inside the throwaway test container.
const appPassword = "schoty-test-app-only"

type DB struct {
	Owner *pgxpool.Pool // superuser: setup and assertions that must bypass RLS
	App   *pgxpool.Pool // schoty_app: what production code uses
}

func New(t *testing.T) *DB {
	t.Helper()
	owner, release := create(t)
	defer release()
	ctx := context.Background()
	if err := db.Migrate(ctx, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "ALTER ROLE schoty_app LOGIN PASSWORD '"+appPassword+"'"); err != nil {
		t.Fatal(err)
	}
	return &DB{Owner: owner, App: AppPool(t, owner)}
}

// Empty returns a superuser pool for a new database without any schema, such as a
// clean restore target.
func Empty(t *testing.T) *pgxpool.Pool {
	t.Helper()
	owner, release := create(t)
	release()
	return owner
}

// AppPool connects as schoty_app to the database owner points at.
func AppPool(t *testing.T, owner *pgxpool.Pool) *pgxpool.Pool {
	t.Helper()
	appCfg := owner.Config().Copy()
	appCfg.ConnConfig.User = "schoty_app"
	appCfg.ConnConfig.Password = appPassword
	app, err := pgxpool.NewWithConfig(context.Background(), appCfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	return app
}

// create makes a database and returns its owner pool plus a release for the
// cluster-wide migration lock, which the caller holds until release.
func create(t *testing.T) (*pgxpool.Pool, func()) {
	t.Helper()
	admin := os.Getenv("SCHOTY_TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("SCHOTY_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "schoty_test_" + hex.EncodeToString(b)

	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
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
	return owner, func() { _ = conn.Close(ctx) }
}
