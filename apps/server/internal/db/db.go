// Package db owns schema migrations and tenant-scoped transactions.
package db

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate applies Atlas and River schema migrations using an owner connection
// (never the runtime app role) and grants the app role access to River tables.
func Migrate(ctx context.Context, owner *pgxpool.Pool) error {
	sqlDB := stdlib.OpenDBFromPool(owner)
	defer sqlDB.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, mustSub(migrations, "migrations"))
	if err != nil {
		return fmt.Errorf("goose provider: %w", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("atlas migrations: %w", err)
	}
	migrator, err := rivermigrate.New(riverpgxv5.New(owner), nil)
	if err != nil {
		return err
	}
	if _, err := migrator.Migrate(ctx, rivermigrate.DirectionUp, nil); err != nil {
		return fmt.Errorf("river migrations: %w", err)
	}
	return grantRiver(ctx, sqlDB)
}

func grantRiver(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'river\_%' LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO atlas_app', t);
  END LOOP;
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO atlas_app;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO atlas_app;
END $$`)
	return err
}

// ErrNoOrg is returned when a tenant transaction is requested without an organization.
var ErrNoOrg = errors.New("db: organization scope required")

// InOrgTx runs fn in a transaction whose row-level-security scope is org. The scope
// is transaction-local (set_config is_local=true), so it cannot leak to the next
// user of a pooled connection.
func InOrgTx(ctx context.Context, pool *pgxpool.Pool, org uuid.UUID, fn func(pgx.Tx) error) error {
	if org == uuid.Nil {
		return ErrNoOrg
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('atlas.org_id', $1, true)`, org.String()); err != nil {
			return err
		}
		return fn(tx)
	})
}
