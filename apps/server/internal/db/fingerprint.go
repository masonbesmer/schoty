package db

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

// MigrationsFingerprint identifies the schema Migrate builds: the name and content of
// every embedded migration, River's migrations and the grants Migrate adds after them.
// The integration tests name their migrated template database after it (dbtest, ADR 0200),
// so any change to the migrations builds a new template instead of reusing a stale one.
func MigrationsFingerprint() (string, error) {
	h := sha256.New()
	entries, err := fs.ReadDir(migrations, "migrations")
	if err != nil {
		return "", err
	}
	for _, e := range entries { // ReadDir sorts by name
		b, err := fs.ReadFile(migrations, "migrations/"+e.Name())
		if err != nil {
			return "", err
		}
		fmt.Fprintf(h, "schoty %s %d\n", e.Name(), len(b))
		h.Write(b)
	}
	migrator, err := rivermigrate.New(riverpgxv5.New((*pgxpool.Pool)(nil)), nil)
	if err != nil {
		return "", err
	}
	for _, m := range migrator.AllVersions() {
		fmt.Fprintf(h, "river %d %d\n", m.Version, len(m.SQLUp))
		h.Write([]byte(m.SQLUp))
	}
	fmt.Fprintf(h, "grants %d\n", len(grantRiverSQL))
	h.Write([]byte(grantRiverSQL))
	return hex.EncodeToString(h.Sum(nil)), nil
}
