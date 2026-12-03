//go:build integration

package db_test

import (
	"context"
	"errors"
	"slices"
	"sort"
	"sync"
	"testing"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"
	"schoty/internal/rank"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

type fixture struct {
	orgA, orgB, projA, projB uuid.UUID
}

func seed(t *testing.T, d *dbtest.DB) fixture {
	t.Helper()
	ctx := context.Background()
	var f fixture
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(d.Owner.QueryRow(ctx, `INSERT INTO organizations (slug, name) VALUES ('org-a','A') RETURNING id`).Scan(&f.orgA))
	must(d.Owner.QueryRow(ctx, `INSERT INTO organizations (slug, name) VALUES ('org-b','B') RETURNING id`).Scan(&f.orgB))
	var teamA, teamB uuid.UUID
	must(d.Owner.QueryRow(ctx, `INSERT INTO teams (org_id, slug, name) VALUES ($1,'engineering','Engineering') RETURNING id`, f.orgA).Scan(&teamA))
	must(d.Owner.QueryRow(ctx, `INSERT INTO teams (org_id, slug, name) VALUES ($1,'operations','Operations') RETURNING id`, f.orgB).Scan(&teamB))
	must(d.Owner.QueryRow(ctx, `INSERT INTO projects (org_id, owning_team_id, slug, key, name) VALUES ($1,$2,'eng','ENG','Eng') RETURNING id`, f.orgA, teamA).Scan(&f.projA))
	must(d.Owner.QueryRow(ctx, `INSERT INTO projects (org_id, owning_team_id, slug, key, name) VALUES ($1,$2,'ops','OPS','Ops') RETURNING id`, f.orgB, teamB).Scan(&f.projB))
	_, err := d.Owner.Exec(ctx, `INSERT INTO project_counters (org_id, project_id) VALUES ($1,$2),($3,$4)`, f.orgA, f.projA, f.orgB, f.projB)
	must(err)
	return f
}

func pgCode(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

func createIssue(ctx context.Context, tx pgx.Tx, org, project uuid.UUID, title string) (uuid.UUID, int64, error) {
	var n int64
	if err := tx.QueryRow(ctx, `UPDATE project_counters SET next_number = next_number + 1
		WHERE project_id = $1 RETURNING next_number - 1`, project).Scan(&n); err != nil {
		return uuid.Nil, 0, err
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO issues (org_id, project_id, number, title) VALUES ($1,$2,$3,$4) RETURNING id`,
		org, project, n, title).Scan(&id)
	return id, n, err
}

func TestCrossOrgForeignKeyRejected(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	// Owner bypasses RLS: the composite FK alone must reject org B pointing at org A's project.
	_, err := d.Owner.Exec(context.Background(),
		`INSERT INTO issues (org_id, project_id, number, title) VALUES ($1,$2,1,'x')`, f.orgB, f.projA)
	if pgCode(err) != "23503" {
		t.Fatalf("want foreign_key_violation, got %v", err)
	}
}

func TestRowLevelSecurityScopesAndDoesNotLeakAcrossPooledConns(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()

	// One connection forces reuse, proving the transaction-local scope is cleared.
	cfg := d.App.Config().Copy()
	cfg.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	for _, o := range []struct{ org, proj uuid.UUID }{{f.orgA, f.projA}, {f.orgB, f.projB}} {
		if err := db.InOrgTx(ctx, pool, o.org, func(tx pgx.Tx) error {
			_, _, err := createIssue(ctx, tx, o.org, o.proj, "t")
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	count := func(org uuid.UUID) (n int) {
		if err := db.InOrgTx(ctx, pool, org, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM issues`).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count(f.orgA) != 1 || count(f.orgB) != 1 {
		t.Fatal("each org must see exactly its own issue")
	}
	var unscoped int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM issues`).Scan(&unscoped); err != nil {
		t.Fatal(err)
	}
	if unscoped != 0 {
		t.Fatalf("unscoped query on reused connection saw %d rows", unscoped)
	}
	var orgs int
	if err := db.InOrgTx(ctx, pool, f.orgA, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM organizations`).Scan(&orgs)
	}); err != nil || orgs != 1 {
		t.Fatalf("scoped org lookup saw %d organizations (err %v), want 1", orgs, err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM organizations`).Scan(&orgs); err != nil || orgs != 0 {
		t.Fatalf("unscoped org lookup saw %d organizations (err %v), want 0", orgs, err)
	}
	// WITH CHECK: scoped to A, writing a row for B is refused.
	err = db.InOrgTx(ctx, pool, f.orgA, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO issues (org_id, project_id, number, title) VALUES ($1,$2,99,'x')`, f.orgB, f.projB)
		return err
	})
	if pgCode(err) != "42501" {
		t.Fatalf("want RLS violation, got %v", err)
	}
	if !errors.Is(db.InOrgTx(ctx, pool, uuid.Nil, func(pgx.Tx) error { return nil }), db.ErrNoOrg) {
		t.Fatal("nil org must be refused")
	}
}

type dispatchOutboxArgs struct{ Seq int64 }

func (dispatchOutboxArgs) Kind() string { return "outbox_dispatch" }

func TestRollbackEmitsNoEventsOrJobs(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()
	jobs, err := river.NewClient(riverpgxv5.New(d.App), &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	write := func(fail bool) error {
		return db.InOrgTx(ctx, d.App, f.orgA, func(tx pgx.Tx) error {
			id, _, err := createIssue(ctx, tx, f.orgA, f.projA, "evented")
			if err != nil {
				return err
			}
			var seq int64
			if err := tx.QueryRow(ctx, `INSERT INTO outbox_events (org_id, type, resource_type, resource_id, version)
				VALUES ($1,'issue.created','issue',$2,1) RETURNING seq`, f.orgA, id).Scan(&seq); err != nil {
				return err
			}
			if _, err := jobs.InsertTx(ctx, tx, dispatchOutboxArgs{Seq: seq}, nil); err != nil {
				return err
			}
			if fail {
				return errors.New("simulated failure after writes")
			}
			return nil
		})
	}
	counts := func() (issues, events, queued int) {
		_ = d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM issues), (SELECT count(*) FROM outbox_events),
			(SELECT count(*) FROM river_job WHERE kind = 'outbox_dispatch')`).Scan(&issues, &events, &queued)
		return
	}
	if err := write(true); err == nil {
		t.Fatal("expected failure")
	}
	if i, e, j := counts(); i+e+j != 0 {
		t.Fatalf("rollback leaked rows: issues=%d events=%d jobs=%d", i, e, j)
	}
	if err := write(false); err != nil {
		t.Fatal(err)
	}
	if i, e, j := counts(); i != 1 || e != 1 || j != 1 {
		t.Fatalf("commit: issues=%d events=%d jobs=%d", i, e, j)
	}
	// The counter rolled back too: the committed issue got number 1.
	var n int64
	_ = d.Owner.QueryRow(ctx, `SELECT number FROM issues`).Scan(&n)
	if n != 1 {
		t.Fatalf("number = %d, want 1", n)
	}
}

func TestConcurrentKeyAllocationIsUnique(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()
	const N = 50
	nums := make(chan int64, N)
	var wg sync.WaitGroup
	for range N {
		wg.Go(func() {
			err := db.InOrgTx(ctx, d.App, f.orgA, func(tx pgx.Tx) error {
				_, n, err := createIssue(ctx, tx, f.orgA, f.projA, "c")
				nums <- n
				return err
			})
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	close(nums)
	var got []int64
	for n := range nums {
		got = append(got, n)
	}
	slices.Sort(got)
	for i, n := range got {
		if n != int64(i+1) {
			t.Fatalf("numbers not contiguous/unique: %v", got)
		}
	}
}

// Concurrent "insert after card X" on one board: the view row lock serializes rank
// computation, so every key is unique and the final order is consistent.
func TestConcurrentRankInsertsUnique(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()
	var view, anchor uuid.UUID
	err := db.InOrgTx(ctx, d.App, f.orgA, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO saved_views (org_id, name) VALUES ($1,'Board') RETURNING id`, f.orgA).Scan(&view); err != nil {
			return err
		}
		var err error
		if anchor, _, err = createIssue(ctx, tx, f.orgA, f.projA, "anchor"); err != nil {
			return err
		}
		k, _ := rank.Between("", "")
		_, err = tx.Exec(ctx, `INSERT INTO board_ranks (org_id, view_id, issue_id, rank) VALUES ($1,$2,$3,$4)`, f.orgA, view, anchor, k)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	const N = 30
	var wg sync.WaitGroup
	for range N {
		wg.Go(func() {
			err := db.InOrgTx(ctx, d.App, f.orgA, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `SELECT 1 FROM saved_views WHERE id = $1 FOR UPDATE`, view); err != nil {
					return err
				}
				id, _, err := createIssue(ctx, tx, f.orgA, f.projA, "card")
				if err != nil {
					return err
				}
				var after, before string
				if err := tx.QueryRow(ctx, `SELECT rank FROM board_ranks WHERE view_id=$1 AND issue_id=$2`, view, anchor).Scan(&after); err != nil {
					return err
				}
				err = tx.QueryRow(ctx, `SELECT rank FROM board_ranks WHERE view_id=$1 AND rank > $2 ORDER BY rank LIMIT 1`, view, after).Scan(&before)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
				k, err := rank.Between(after, before)
				if err != nil {
					return err
				}
				_, err = tx.Exec(ctx, `INSERT INTO board_ranks (org_id, view_id, issue_id, rank) VALUES ($1,$2,$3,$4)`, f.orgA, view, id, k)
				return err
			})
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	rows, err := d.Owner.Query(ctx, `SELECT rank FROM board_ranks WHERE view_id=$1 ORDER BY rank`, view)
	if err != nil {
		t.Fatal(err)
	}
	ranks, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if len(ranks) != N+1 || !sort.StringsAreSorted(ranks) {
		t.Fatalf("got %d ranks, sorted=%v", len(ranks), sort.StringsAreSorted(ranks))
	}
}

// Perf smoke (not a benchmark gate): 10k issues, RLS-scoped first page p95.
func TestPerfSmokeListPage(t *testing.T) {
	if testing.Short() {
		t.Skip("perf smoke")
	}
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()
	if _, err := d.Owner.Exec(ctx, `INSERT INTO issues (org_id, project_id, number, title)
		SELECT $1, $2, g, 'Issue ' || g FROM generate_series(1, 10000) g`, f.orgA, f.projA); err != nil {
		t.Fatal(err)
	}
	_, _ = d.Owner.Exec(ctx, `ANALYZE issues`)
	var durs []time.Duration
	for range 200 {
		start := time.Now()
		err := db.InOrgTx(ctx, d.App, f.orgA, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT id, number, title FROM issues
				WHERE org_id=$1 AND project_id=$2 AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT 50`, f.orgA, f.projA)
			if err != nil {
				return err
			}
			rows.Close()
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		durs = append(durs, time.Since(start))
	}
	slices.Sort(durs)
	p95 := durs[len(durs)*95/100]
	t.Logf("10k issues, scoped list page of 50: p50=%v p95=%v (local Docker, not reference hardware)", durs[len(durs)/2], p95)
	if p95 > 200*time.Millisecond {
		t.Fatalf("p95 %v exceeds 200ms target", p95)
	}
}
