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
	"github.com/pressly/goose/v3/lock"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate applies Schoty and River schema migrations using an owner connection
// (never the runtime app role) and grants the app role access to River tables.
func Migrate(ctx context.Context, owner *pgxpool.Pool) error { return MigrateTo(ctx, owner, 0, 0) }

// MigrateTo applies migrations up to the given Schoty and River versions (0 means latest).
// Restore uses it to recreate the exact schema an archive was taken from.
func MigrateTo(ctx context.Context, owner *pgxpool.Pool, schotyVersion int64, riverVersion int) error {
	return migrateTo(ctx, owner, schotyVersion, riverVersion, MinimumVersion)
}

// migrateTo refuses databases older than minimum (CheckUpgrade).
func migrateTo(ctx context.Context, owner *pgxpool.Pool, schotyVersion int64, riverVersion int, minimum int64) error {
	sqlDB := stdlib.OpenDBFromPool(owner)
	defer sqlDB.Close()
	locker, err := lock.NewPostgresSessionLocker() // one migrator at a time across replicas
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, mustSub(migrations, "migrations"), goose.WithSessionLocker(locker))
	if err != nil {
		return fmt.Errorf("goose provider: %w", err)
	}
	state, err := ReadSchema(ctx, owner)
	if err != nil {
		return err
	}
	if err := CheckUpgrade(state, Known(), minimum); err != nil {
		return err
	}
	if schotyVersion == 0 {
		_, err = provider.Up(ctx)
	} else {
		_, err = provider.UpTo(ctx, schotyVersion)
	}
	if err != nil {
		return fmt.Errorf("schoty migrations: %w", err)
	}
	migrator, err := rivermigrate.New(riverpgxv5.New(owner), nil)
	if err != nil {
		return err
	}
	if _, err := migrator.Migrate(ctx, rivermigrate.DirectionUp, &rivermigrate.MigrateOpts{TargetVersion: riverVersion}); err != nil {
		return fmt.Errorf("river migrations: %w", err)
	}
	return grantRiver(ctx, sqlDB)
}

func grantRiver(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, grantRiverSQL)
	return err
}

// grantRiverSQL is part of MigrationsFingerprint: Migrate runs it after every migration.
const grantRiverSQL = `DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'river\_%' LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO schoty_app', t);
  END LOOP;
  -- Only River's own functions: a Schoty function revoked from PUBLIC is granted to the
  -- app role by its migration, never by this blanket step (V9 AZ-2).
  FOR t IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname LIKE 'river\_%' LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || t || ' TO schoty_app';
  END LOOP;
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO schoty_app;
  GRANT SELECT ON goose_db_version TO schoty_app; -- readiness check
END $$`

// LatestVersion is the highest embedded migration version this binary expects.
func LatestVersion() int64 {
	known := Known()
	return known[len(known)-1]
}

// RiverVersion reads the applied River schema version (0 when River is not installed).
func RiverVersion(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (int, error) {
	var v int
	err := q.QueryRow(ctx, `SELECT COALESCE((SELECT max(version) FROM river_migration WHERE line = 'main'), 0)`).Scan(&v)
	return v, err
}

// BackupBarrier is the advisory lock key that orders attachment-file deletion against
// backups: deleters hold it shared for their transaction, a backup holds it exclusively
// while it snapshots the database and copies files (ADR 0029).
const BackupBarrier int64 = 0x41544c4142414b // "ATLABAK"

// TryHoldBackupBarrier keeps backups from starting until tx ends, or reports false
// while one runs. Hold it before removing an object a committed row may reference.
func TryHoldBackupBarrier(ctx context.Context, tx pgx.Tx) (bool, error) {
	var held bool
	err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock_shared($1)`, BackupBarrier).Scan(&held)
	return held, err
}

// SchemaVersion reads the applied Schoty schema version (app role has SELECT only).
func SchemaVersion(ctx context.Context, pool *pgxpool.Pool) (int64, error) {
	var v int64
	err := pool.QueryRow(ctx, `SELECT COALESCE(max(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&v)
	return v, err
}

// SetAppRolePassword enables login for the runtime role. Quoting is done server-side
// by format(%I, %L); the password never appears in client-built SQL or logs.
func SetAppRolePassword(ctx context.Context, owner *pgxpool.Pool, role, password string) error {
	var stmt string
	if err := owner.QueryRow(ctx, `SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', $1::text, $2::text)`, role, password).Scan(&stmt); err != nil {
		return err
	}
	_, err := owner.Exec(ctx, stmt)
	return err
}

// WorkerApplicationName marks the backup worker's connections, so restore can refuse
// while it runs.
const WorkerApplicationName = "schoty-backup-worker"

// Connect opens a pool; the password is set on the parsed config, never in a DSN string.
func Connect(ctx context.Context, host, port, name, sslmode, user, password string, maxConns int32) (*pgxpool.Pool, error) {
	return ConnectApp(ctx, "schoty", host, port, name, sslmode, user, password, maxConns)
}

// ConnectApp is Connect with another application_name.
func ConnectApp(ctx context.Context, app, host, port, name, sslmode, user, password string, maxConns int32) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(fmt.Sprintf("host=%s port=%s dbname=%s sslmode=%s", host, port, name, sslmode))
	if err != nil {
		return nil, err
	}
	cfg.ConnConfig.User = user
	cfg.ConnConfig.Password = password
	cfg.ConnConfig.RuntimeParams["application_name"] = app
	if app == WorkerApplicationName {
		// The app role can lock backup_runs; a worker waits at most this long per statement.
		cfg.ConnConfig.RuntimeParams["lock_timeout"] = "30s"
	}
	if maxConns > 0 {
		cfg.MaxConns = maxConns
	}
	return pgxpool.NewWithConfig(ctx, cfg)
}

// ErrNoWorkspace is returned when a tenant transaction is requested without a workspace.
var ErrNoWorkspace = errors.New("db: workspace scope required")

// ErrNotFound is tenancy.ErrNotFound: a workspace that is missing or soft-deleted.
var ErrNotFound = errors.New("tenancy: not found")

// ErrWorkspaceDeleted is returned when scoping to a soft-deleted workspace; it is ErrNotFound,
// so every caller answers 404 as for a workspace the caller cannot see.
var ErrWorkspaceDeleted = fmt.Errorf("%w (workspace deleted)", ErrNotFound)

// Beginner starts transactions: a pool, or one connection a caller holds.
type Beginner interface {
	Begin(context.Context) (pgx.Tx, error)
}

// InWorkspaceTx runs fn in a transaction whose row-level-security scope is workspace. The scope
// is transaction-local (set_config is_local=true), so it cannot leak to the next
// user of a pooled connection.
func InWorkspaceTx(ctx context.Context, pool Beginner, workspace uuid.UUID, fn func(pgx.Tx) error) error {
	if workspace == uuid.Nil {
		return ErrNoWorkspace
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := ScopeWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		return fn(tx)
	})
}

// ScopeWorkspace applies a tenant scope to an existing transaction, such as instance setup.
func ScopeWorkspace(ctx context.Context, tx pgx.Tx, workspace uuid.UUID) error {
	if workspace == uuid.Nil {
		return ErrNoWorkspace
	}
	// A soft-deleted workspace (ADR 0081) cannot be scoped, so none of its rows are visible.
	if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', $1, true)`, workspace.String()); err != nil {
		return err
	}
	var deleted bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM workspaces WHERE id = $1 AND deleted_at IS NOT NULL)`, workspace).Scan(&deleted); err != nil {
		return err
	}
	if deleted {
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', '', true)`); err != nil {
			return err
		}
		return ErrWorkspaceDeleted
	}
	return nil
}

// ScopeAnyWorkspace scopes to a workspace even when it is soft-deleted: only for restoring it.
func ScopeAnyWorkspace(ctx context.Context, tx pgx.Tx, workspace uuid.UUID) error {
	if workspace == uuid.Nil {
		return ErrNoWorkspace
	}
	_, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', $1, true)`, workspace.String())
	return err
}
