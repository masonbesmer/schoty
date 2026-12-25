//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Migration 00076 (ADR 0110) indexes the authored text of live comments for search; Down drops the index and Up
// builds it again over existing comments.
func TestCommentSearchMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	index := func() int {
		t.Helper()
		var n int
		if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE tablename = 'issue_comments' AND indexname = 'issue_comments_search'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if index() != 1 {
		t.Fatal("Up must create issue_comments_search")
	}
	if _, err := migrations.DownTo(ctx, 75); err != nil {
		t.Fatal(err)
	}
	if index() != 0 {
		t.Fatal("Down must drop issue_comments_search")
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if index() != 1 {
		t.Fatal("Up again must create issue_comments_search")
	}
}
