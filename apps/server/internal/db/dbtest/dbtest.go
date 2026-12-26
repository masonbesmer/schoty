// Package dbtest provisions a fresh, migrated PostgreSQL database per test.
// It needs SCHOTY_TEST_DATABASE_URL pointing at a disposable superuser connection
// (see `task test-integration`); tests skip when it is unset.
//
// New clones each test database from a template database that is migrated once per
// cluster and named after db.MigrationsFingerprint (schoty_tmpl_<hash>), so a test pays
// for a CREATE DATABASE … TEMPLATE (about 0.1 s) instead of the whole migration chain
// (about 2.8 s; ADR 0202). SCHOTY_TEST_NO_TEMPLATE=1 restores the old path, migrating
// every test database from scratch, as a cross-check that both give the same schema.
// Empty, and every test that migrates a database itself, never use the template.
package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"sync"
	"testing"

	"schoty/internal/db"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// appPassword is only valid inside the throwaway test container.
const appPassword = "schoty-test-app-only"

// migrationLock serializes, across test packages (processes), everything that touches
// cluster-wide state: migrations (they create roles) and the app role's password.
const migrationLock = 727274

// templateReady is written as the template database's comment once it is complete, so a
// template left half-built by a crashed run is dropped and rebuilt.
const templateReady = "schoty dbtest template: ready"

type DB struct {
	Owner *pgxpool.Pool // superuser: setup and assertions that must bypass RLS
	App   *pgxpool.Pool // schoty_app: what production code uses
}

// UseTemplate reports whether New clones from the migrated template (the default) or
// migrates every database from scratch (SCHOTY_TEST_NO_TEMPLATE=1).
func UseTemplate() bool { return os.Getenv("SCHOTY_TEST_NO_TEMPLATE") != "1" }

func New(t *testing.T) *DB {
	t.Helper()
	if !UseTemplate() {
		return NewMigrated(t)
	}
	admin := adminURL(t)
	tmpl := template(t, admin)
	owner, release := create(t, admin, tmpl)
	defer release()
	setAppPassword(t, owner)
	return &DB{Owner: owner, App: AppPool(t, owner)}
}

// NewMigrated is New without the template: it migrates a new database from scratch.
func NewMigrated(t *testing.T) *DB {
	t.Helper()
	owner, release := create(t, adminURL(t), "")
	defer release()
	if err := db.Migrate(context.Background(), owner); err != nil {
		t.Fatal(err)
	}
	setAppPassword(t, owner)
	return &DB{Owner: owner, App: AppPool(t, owner)}
}

// Empty returns a superuser pool for a new database without any schema, such as a
// clean restore target.
func Empty(t *testing.T) *pgxpool.Pool {
	t.Helper()
	admin := adminURL(t)
	ensureRole(t, admin)
	owner, release := create(t, admin, "")
	release()
	return owner
}

var roleOnce sync.Once

// ensureRole makes sure schoty_app exists before a test migrates an Empty database itself,
// outside the lock: two first migrations running side by side (parallel tests) would both
// try to create the cluster-wide role. The template build creates it; without the template,
// one migrated database does.
func ensureRole(t *testing.T, admin string) {
	t.Helper()
	roleOnce.Do(func() {
		if UseTemplate() {
			template(t, admin)
		} else {
			NewMigrated(t)
		}
	})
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

func adminURL(t *testing.T) string {
	t.Helper()
	admin := os.Getenv("SCHOTY_TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("SCHOTY_TEST_DATABASE_URL not set")
	}
	return admin
}

// The role is cluster-wide. Set its password on every New (a few milliseconds, under the
// lock), so a test that changes it cannot break the tests after it.
func setAppPassword(t *testing.T, owner *pgxpool.Pool) {
	t.Helper()
	if _, err := owner.Exec(context.Background(), "ALTER ROLE schoty_app LOGIN PASSWORD '"+appPassword+"'"); err != nil {
		t.Fatal(err)
	}
}

var tmplOnce struct {
	sync.Once
	name string
	err  error
}

// template returns the name of the migrated template database, building it on first use
// in this cluster. Every test package (process) shares it.
func template(t *testing.T, admin string) string {
	t.Helper()
	tmplOnce.Do(func() { tmplOnce.name, tmplOnce.err = buildTemplate(context.Background(), admin) })
	if tmplOnce.err != nil {
		t.Fatalf("dbtest template: %v", tmplOnce.err)
	}
	return tmplOnce.name
}

func buildTemplate(ctx context.Context, admin string) (string, error) {
	fp, err := db.MigrationsFingerprint()
	if err != nil {
		return "", err
	}
	name := "schoty_tmpl_" + fp[:12]
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return "", err
	}
	defer func() { _ = conn.Close(ctx) }()
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", migrationLock); err != nil {
		return "", err
	}
	var exists bool
	var comment *string
	if err := conn.QueryRow(ctx, `SELECT EXISTS (SELECT FROM pg_database WHERE datname = $1),
		(SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = $1)`, name).Scan(&exists, &comment); err != nil {
		return "", err
	}
	if exists && comment != nil && *comment == templateReady {
		return name, nil // another package built it
	}
	if exists { // left half-built by a crashed run
		if _, err := conn.Exec(ctx, "ALTER DATABASE "+name+" IS_TEMPLATE false ALLOW_CONNECTIONS true"); err != nil {
			return "", err
		}
		if _, err := conn.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			return "", err
		}
	}
	if _, err := conn.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		return "", err
	}
	cfg, err := pgxpool.ParseConfig(admin)
	if err != nil {
		return "", err
	}
	cfg.ConnConfig.Database = name
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return "", err
	}
	err = db.Migrate(ctx, pool)
	pool.Close() // PostgreSQL refuses to clone a database anyone is connected to
	if err != nil {
		return "", fmt.Errorf("migrate %s: %w", name, err)
	}
	// Nobody may connect to the template from now on, and the ready mark comes last.
	for _, stmt := range []string{
		"ALTER DATABASE " + name + " IS_TEMPLATE true ALLOW_CONNECTIONS false",
		"COMMENT ON DATABASE " + name + " IS '" + templateReady + "'",
	} {
		if _, err := conn.Exec(ctx, stmt); err != nil {
			return "", err
		}
	}
	return name, nil
}

// create makes a database (a copy of template unless it is empty) and returns its owner
// pool plus a release for the cluster-wide migration lock, which the caller holds until
// release.
func create(t *testing.T, admin, template string) (*pgxpool.Pool, func()) {
	t.Helper()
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
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", migrationLock); err != nil {
		t.Fatal(err)
	}
	stmt := "CREATE DATABASE " + name
	if template != "" {
		stmt += " TEMPLATE " + template
	}
	if _, err := conn.Exec(ctx, stmt); err != nil {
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
