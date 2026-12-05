package db

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/pressly/goose/v3/lock"
)

// MinimumVersion is the oldest schema upgraded in place: the v0.1.0 schema (ADR 0062).
const MinimumVersion int64 = 18

// ErrRefused marks a database this binary will not migrate or serve. Nothing was changed.
var ErrRefused = errors.New("database refused")

func refused(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrRefused}, args...)...)
}

// Schema is the migration state of a database.
type Schema struct {
	Applied []int64 // applied Schoty migration versions, ascending
	Atlas   bool    // objects named by an Atlas build (v0.1.0 tag) remain
}

// Current is the highest applied version (0 for an empty database).
func (s Schema) Current() int64 {
	if len(s.Applied) == 0 {
		return 0
	}
	return s.Applied[len(s.Applied)-1]
}

// Known lists the embedded migration versions, ascending.
func Known() []int64 {
	entries, _ := fs.ReadDir(migrations, "migrations")
	var known []int64
	for _, e := range entries {
		var v int64
		if _, err := fmt.Sscanf(e.Name(), "%d_", &v); err == nil {
			known = append(known, v)
		}
	}
	slices.Sort(known)
	return known
}

// CheckUpgrade decides whether a binary with the known migrations may migrate and serve
// a database in state s. Each refusal names the cause and the next step.
func CheckUpgrade(s Schema, known []int64, minimum int64) error {
	if s.Atlas {
		return refused("this database was created by an Atlas build (role atlas_app, atlas.* settings); " +
			"take a backup, run `schoty admin migrate-atlas` once, then start the server again")
	}
	cur, latest := s.Current(), known[len(known)-1]
	if cur == 0 {
		return nil
	}
	if cur > latest {
		return refused("database schema %d is newer than this binary (%d): run the release that migrated it, or restore a backup taken before the upgrade", cur, latest)
	}
	for _, v := range s.Applied {
		if !slices.Contains(known, v) {
			return refused("database has migration %d, which this binary does not know: run the build that applied it, or restore a backup taken before the upgrade", v)
		}
	}
	for _, v := range known {
		if v < cur && !slices.Contains(s.Applied, v) {
			return refused("database schema %d is missing migration %d: it was not migrated by a Schoty release; restore a backup taken before the upgrade", cur, v)
		}
	}
	if cur < minimum {
		return refused("database schema %d is older than the oldest supported schema (%d, v0.1.0): it comes from a pre-release build; start a new installation", cur, minimum)
	}
	return nil
}

// atlasObjects counts objects in this database still named by an Atlas build: policies
// reading atlas.* settings or granted to atlas_app, atlas_* functions, and function
// bodies or column defaults mentioning atlas.
const atlasObjects = `SELECT
  (SELECT count(*) FROM pg_policies WHERE coalesce(qual, '') || coalesce(with_check, '') LIKE '%atlas.%' OR 'atlas_app' = ANY(roles))
+ (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND (p.proname LIKE 'atlas\_%' OR p.prosrc LIKE '%atlas%'))
+ (SELECT count(*) FROM pg_attrdef WHERE pg_get_expr(adbin, adrelid) LIKE '%atlas%')`

// ReadSchema reads the migration state without changing anything.
func ReadSchema(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}) (Schema, error) {
	var s Schema
	var atlas int
	var hasTable bool
	if err := q.QueryRow(ctx, atlasObjects).Scan(&atlas); err != nil {
		return s, fmt.Errorf("read schema: %w", err)
	}
	s.Atlas = atlas > 0
	if err := q.QueryRow(ctx, `SELECT to_regclass('goose_db_version') IS NOT NULL`).Scan(&hasTable); err != nil || !hasTable {
		return s, err
	}
	// The newest row per version decides whether it is applied (goose's history table).
	rows, err := q.Query(ctx, `SELECT version_id FROM (SELECT DISTINCT ON (version_id) version_id, is_applied
	  FROM goose_db_version ORDER BY version_id, id DESC) v WHERE is_applied AND version_id > 0 ORDER BY version_id`)
	if err != nil {
		return s, fmt.Errorf("read schema: %w", err)
	}
	s.Applied, err = pgx.CollectRows(rows, pgx.RowTo[int64])
	return s, err
}

// MigrateAtlas renames what an Atlas build (the v0.1.0 tag, before the project was
// renamed) created and the current tree names differently: the runtime role atlas_app,
// the atlas.* settings its row-level security policies read, the atlas_* search
// functions, the kinds of queued River jobs, and the atlas-attachment: image references
// stored in rich-text documents (ADR 0062). It runs in one transaction under the
// migration lock, changes nothing on a Schoty database, and refuses any other database.
func MigrateAtlas(ctx context.Context, owner *pgxpool.Pool) (changed bool, err error) {
	err = pgx.BeginFunc(ctx, owner, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lock.DefaultLockID); err != nil {
			return err
		}
		var atlasRole, schotyRole, history, bypass bool
		var atlas int
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = 'atlas_app'),
		  EXISTS (SELECT FROM pg_roles WHERE rolname = 'schoty_app'), to_regclass('goose_db_version') IS NOT NULL,
		  (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)`).
			Scan(&atlasRole, &schotyRole, &history, &bypass); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, atlasObjects).Scan(&atlas); err != nil {
			return err
		}
		switch {
		case history && atlas == 0 && schotyRole:
			return nil // already Schoty: nothing to do
		case !history || (atlas == 0 && !atlasRole):
			return refused("this is neither an Atlas nor a Schoty database (no migration history or app role); check SCHOTY_DB_NAME and SCHOTY_DB_HOST")
		}
		var others int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`).
			Scan(&others); err != nil {
			return err
		}
		switch {
		case others > 0:
			return refused("%d other connections to this database: stop the server (and anything else using the database), then run migrate-atlas again", others)
		case !bypass:
			return refused("SCHOTY_DB_OWNER_USER must bypass row-level security to rewrite stored documents")
		case atlasRole && schotyRole:
			return refused("both roles atlas_app and schoty_app exist; drop the unused one by hand, then run migrate-atlas again")
		case atlasRole:
			if _, err := tx.Exec(ctx, `ALTER ROLE atlas_app RENAME TO schoty_app`); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `DO $$
DECLARE p record; detail text;
BEGIN
  IF to_regclass('river_job') IS NOT NULL THEN
    -- unique_key was hashed from the old kind; cleared rather than recomputed.
    UPDATE river_job SET kind = 'schoty_' || substr(kind, 7), unique_key = NULL WHERE kind LIKE 'atlas\_%';
  END IF;
  FOR p IN SELECT c.table_schema, c.table_name, c.column_name FROM information_schema.columns c JOIN information_schema.tables t
      USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type = 'jsonb' AND c.is_generated = 'NEVER' LOOP
    BEGIN
      EXECUTE format('UPDATE %I.%I SET %I = replace(%I::text, %L, %L)::jsonb WHERE %I::text LIKE %L', p.table_schema, p.table_name,
        p.column_name, p.column_name, '"atlas-attachment:', '"schoty-attachment:', p.column_name, '%"atlas-attachment:%');
    EXCEPTION WHEN check_violation THEN -- the longer reference no longer fits a size limit
      GET STACKED DIAGNOSTICS detail = PG_EXCEPTION_DETAIL;
      RAISE EXCEPTION 'renaming atlas-attachment: references in %.% breaks % (%)', p.table_name, p.column_name, SQLERRM, detail;
    END;
  END LOOP;
  FOR p IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies
    WHERE coalesce(qual, '') || coalesce(with_check, '') LIKE '%''atlas.%' LOOP
    EXECUTE format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename)
      || coalesce(' USING (' || replace(p.qual, '''atlas.', '''schoty.') || ')', '')
      || coalesce(' WITH CHECK (' || replace(p.with_check, '''atlas.', '''schoty.') || ')', '');
  END LOOP;
  FOR p IN SELECT f.oid::regprocedure AS sig, f.proname FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
    WHERE n.nspname = 'public' AND f.proname LIKE 'atlas\_%' LOOP
    EXECUTE format('ALTER FUNCTION %s RENAME TO %I', p.sig, 'schoty_' || substr(p.proname, 7));
  END LOOP;
END $$`); err != nil {
			return fmt.Errorf("rename atlas objects: %w", err)
		}
		if err := tx.QueryRow(ctx, atlasObjects).Scan(&atlas); err != nil {
			return err
		}
		if atlas > 0 {
			return refused("%d Atlas-named objects are not known to migrate-atlas (rolled back); report them with `schoty admin upgrade check` output", atlas)
		}
		changed = true
		return nil
	})
	return changed, err
}
