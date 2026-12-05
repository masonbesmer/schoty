package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

// MigrateFromAnyVersion is Migrate without the minimum-version refusal, for tests that
// check a migration from the intermediate schema just before it (ADR 0062).
func MigrateFromAnyVersion(ctx context.Context, owner *pgxpool.Pool) error {
	return migrateTo(ctx, owner, 0, 0, 0)
}
