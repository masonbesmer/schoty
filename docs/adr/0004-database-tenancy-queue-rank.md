# ADR 0004 — tenant isolation, job queue, outbox and ranking
Status: accepted (2026-11-29). Evidence: `task test-integration` (P0-7), apps/server/internal/db/poc_integration_test.go.

## Decisions
1. **Composite FKs + RLS, both.** Tenant tables carry `org_id`; parents are referenced by `(org_id, id)`. RLS policies (`ENABLE` + `FORCE`) compare `org_id` with the transaction-local setting `schoty.org_id`, set only by `db.InOrgTx` via `set_config(..., true)`. Runtime role `schoty_app` is `NOSUPERUSER NOBYPASSRLS` and not the table owner; migrations run as owner. Proven: cross-org FK insert fails (23503) even as superuser; a reused pooled connection without scope sees 0 rows; writing another org's row under scope fails (42501).
2. **Queue: River v0.51.2** (MPL-2.0, used unmodified; compatible with Apache-2.0 distribution). `InsertTx` enqueues in the caller's transaction. River tables are not RLS-scoped; job args must carry `org_id` and workers re-enter `InOrgTx` and recheck authorization. Proven: rollback leaves 0 issues, 0 outbox rows, 0 jobs and does not consume a project number.
3. **Outbox:** `outbox_events` row in the same transaction as the change, global `seq` internal only (clients get opaque per-scope cursors, docs/04). A dispatcher job reads by `(org_id, seq)`. Cross-org dispatch design (per-org loop vs dedicated role) is decided in P1-4.
4. **Rank:** base-62 fractional keys (`internal/rank`, rocicorp algorithm without integer part), `COLLATE "C"`, `UNIQUE (view_id, rank)`, computed under a `FOR UPDATE` lock on the view row. Proven with 30 concurrent inserts at one position. Key growth: 1,000 front inserts stay < 200 bytes; a rebalance job is deferred until measured need.
5. **Issue numbers:** `UPDATE project_counters ... RETURNING` row lock; 50 concurrent creates got 1..50.
6. **IDs:** PostgreSQL 18 `uuidv7()` defaults.
7. **Migration location (deviation from docs/01 layout):** `apps/server/internal/db/migrations` instead of root `database/migrations`, because `go:embed` cannot read outside the Go module and the binary must embed migrations. sqlc queries will live beside them.

## Measured (not reference hardware)
Apple Silicon host, Docker Desktop VM 10 CPU/8 GB, PostgreSQL 18.7 on tmpfs: RLS-scoped page of 50 from 10,000 issues p50 3.0 ms, p95 3.2 ms (200 iterations).
