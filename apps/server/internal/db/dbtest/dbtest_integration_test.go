//go:build integration

package dbtest

import (
	"context"
	"strings"
	"testing"

	"schoty/internal/db"

	"github.com/jackc/pgx/v5/pgxpool"
)

// A database cloned from the template is the database Migrate builds: same versions,
// tables, columns, constraints, indexes, policies, functions, triggers and grants
// (ADR 0202). This is what lets New skip the migrations.
func TestTemplateCloneMatchesMigratedDatabase(t *testing.T) {
	t.Parallel()
	if !UseTemplate() {
		t.Skip("SCHOTY_TEST_NO_TEMPLATE=1: New migrates every database")
	}
	clone, migrated := New(t), NewMigrated(t)
	ctx := t.Context()
	for _, d := range []*DB{clone, migrated} {
		v, err := db.SchemaVersion(ctx, d.App)
		if err != nil || v != db.LatestVersion() {
			t.Fatalf("schema version %d, %v; want %d", v, err, db.LatestVersion())
		}
		if _, err := db.RiverVersion(ctx, d.App); err != nil { // the app role reads River's tables
			t.Fatal(err)
		}
	}
	rc, _ := db.RiverVersion(ctx, clone.Owner)
	rm, _ := db.RiverVersion(ctx, migrated.Owner)
	if rc != rm || rc == 0 {
		t.Fatalf("river version: clone %d, migrated %d", rc, rm)
	}
	a, b := catalog(t, clone.Owner), catalog(t, migrated.Owner)
	if len(a) < 100 {
		t.Fatalf("catalog has %d entries; the query found too little to compare", len(a))
	}
	if strings.Join(a, "\n") != strings.Join(b, "\n") {
		seen := map[string]bool{}
		for _, s := range b {
			seen[s] = true
		}
		for _, s := range a {
			if !seen[s] {
				t.Errorf("only in clone: %s", s)
			}
			delete(seen, s)
		}
		for s := range seen {
			t.Errorf("only in migrated: %s", s)
		}
	}
	// The template is never left open for connections or as a regular database.
	var allow, isTemplate bool
	if err := clone.Owner.QueryRow(ctx, `SELECT datallowconn, datistemplate FROM pg_database WHERE datname = $1`, tmplOnce.name).Scan(&allow, &isTemplate); err != nil {
		t.Fatal(err)
	}
	if allow || !isTemplate {
		t.Fatalf("template %s: datallowconn %v, datistemplate %v", tmplOnce.name, allow, isTemplate)
	}
}

// catalog lists the schema of the public schema, one sorted line per object.
func catalog(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
SELECT * FROM (
  SELECT 'rel ' || c.relname || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity
         || ' acl=' || COALESCE(c.relacl::text, '')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
  UNION ALL
  SELECT 'col ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
         || ' notnull=' || a.attnotnull || ' default=' || COALESCE(pg_get_expr(d.adbin, d.adrelid), '')
         || ' acl=' || COALESCE(a.attacl::text, '')
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'con ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
  FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL
  SELECT 'idx ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
  SELECT 'pol ' || tablename || ' ' || policyname || ' ' || permissive || ' ' || array_to_string(roles, ',') || ' ' || cmd
         || ' using=' || COALESCE(qual, '') || ' check=' || COALESCE(with_check, '')
  FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  SELECT 'fn ' || p.oid::regprocedure || ' acl=' || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
  UNION ALL
  SELECT 'trg ' || tgrelid::regclass || ' ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL
  SELECT 'type ' || t.typname || ' ' || t.typtype::text FROM pg_type t
  WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd', 'c') AND t.typrelid = 0
  UNION ALL
  SELECT 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
  FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY t.typname
  UNION ALL
  SELECT 'schema-acl ' || COALESCE(nspacl::text, '') FROM pg_namespace WHERE nspname = 'public'
  UNION ALL
  SELECT 'goose ' || version_id || ' ' || is_applied FROM goose_db_version
  UNION ALL
  SELECT 'river ' || line || ' ' || version FROM river_migration
  UNION ALL
  SELECT 'default-acl ' || defaclobjtype::text || ' ' || COALESCE(defaclacl::text, '') FROM pg_default_acl
) s(line) ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}
