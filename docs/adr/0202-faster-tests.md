# ADR 0202 — Faster tests without weaker ones: template databases, shorter test-only waits, parallel CI jobs

- Status — Accepted (SHOT-1; the owner approved the plan on 2026-12-25)
- Date — 2026-12-25
- Amends — the test harness (`dbtest`, HANDOFF "Roles are cluster-wide"), the `ci` workflow

## Context

CI's single `backend-web` job took 20 to 21 minutes and the local integration run about 20 (SHOT-1's recon). Most of it was set-up,
not testing: `dbtest.New` migrated a new database through the whole chain (84 goose files and River's) for each of 289 tests, about
2.8 s each, while it held the cluster-wide advisory lock, so the test packages queued for one another's migrations. A few tests waited
for production timeouts (a 30 s `lock_timeout`, River's retry backoff, the adapter's 60 s start-timeout floor). And the CI job ran
every suite one after another. Every test and assertion had to stay.

## Decision

1. **Template databases.** `dbtest.New` clones each test database from `schoty_tmpl_<hash>`, where the hash
   (`db.MigrationsFingerprint`) covers every embedded migration file, River's migrations and the grants `Migrate` adds. The first
   package that needs it builds it under the existing advisory lock: create, `db.Migrate`, close every connection, then
   `IS_TEMPLATE true ALLOW_CONNECTIONS false` and, last, a "ready" comment. A template without the comment (a crashed build) is dropped
   and rebuilt. A clone costs a `CREATE DATABASE … TEMPLATE` (about 0.1 s) and the lock is held for milliseconds. The app role's
   password is still set on every `New` (roles are cluster-wide; a few milliseconds).
   - `Empty`, and every test that migrates, upgrades or restores a database itself, keep their own path.
   - `SCHOTY_TEST_NO_TEMPLATE=1` makes `New` migrate every database from scratch, as before, to cross-check.
   - `TestTemplateCloneMatchesMigratedDatabase` compares a clone with a freshly migrated database: versions, and one line per table,
     column, constraint, index, policy, function (with its body's hash), trigger, type, grant and default privilege.
   - Templates live only in the disposable, tmpfs PostgreSQL of `task test-integration`, which `compose down` discards.
2. **Shorter waits in tests only.** Production values and validation are unchanged; tests prove the production value and then use
   a short one.
   - Backup worker: `TestBackupWorkerLockTimeout` asserts that `db.ConnectApp` still gives the worker `lock_timeout = 30s`, then
     runs the worker with a copy of that config at `1s` and keeps the "lock timeout" assertion.
   - Outbox: `TestOutboxRiverRetryDeduplicatesAndDoesNotSkipLateEvent` gives River a short retry policy through the queue's existing
     config hook. `queueConfig` and `MaxAttempts` are unchanged.
   - Adapter start timeout: the 60 s floor of `selfHosted.startTimeoutSeconds` is the package variable `minStartTimeoutSeconds`.
     Only a build with the tag `schoty_test_short_timeouts` (`testfloor_schotytest.go`) lowers it, to 2 s, and only the adapter
     integration test's `TestMain` passes that tag, for `TestSelfHostedSessionThatNeverStarts` (now 3 s instead of 60 s). This cannot
     weaken a release: release builds (`task build`, `scripts/agent-dist.sh`, the `release-agent` workflow) never pass tags,
     `TestStartTimeoutFloor` checks that the default build rejects 59 and accepts 60, and `task lint` fails when the tag appears
     anywhere in `Taskfile.yml`, `scripts/`, `deploy/`, `.github/` or `packages/`.
3. **Parallel tests inside a package.** DB-backed integration tests that share no process state call `t.Parallel()`. Sixteen stay
   serial, each with a `// Serial (ADR 0202): why` line: they change process-wide state (`os.Stdout`, the query tracer every test
   server reads, every Argon2id slot), contend on purpose (advisory locks, the backup barrier, row and table locks) or assert a
   duration. Go runs serial tests before the parallel ones, never beside them. `dbtest.Empty` makes sure the cluster-wide app role
   exists before a parallel test migrates its own database, and the test PostgreSQL allows 400 connections.
4. **Parallel CI jobs.** `ci` runs `generate-lint`, `unit-build`, `integration`, `agent`, `smoke` (compose-smoke, then the restore
   drill on the same Docker host) and `scan` side by side. A last job keeps the name `backend-web`, the required check on `develop`:
   it runs `if: always()` and fails unless every other job's result is `success`, so a failed, cancelled or skipped job still blocks
   a merge. No ruleset change.

## Not done

- **ESLint's cache in CI.** The web lint is type-aware: a file's findings can change when a file it imports changes, and ESLint's
  cache only looks at the file itself, so a cached run could miss a finding. Not worth it for about a minute off a job that runs in
  parallel.
- **Docker layer cache for compose-smoke** (`type=gha`): it needs two more third-party actions and the `smoke` job is not the
  slowest; left out.
- **The browser suite** (`task test-e2e`, serial by design: one shared instance, chained projects, visual baselines) is its own
  issue, SHOT-3.

## Consequences

- CI's whole workflow took 20 to 21 minutes and now takes about 4 (run 51863004912: 3 min 51 s); `task test-integration` went from
  about 570 s to 121 s there. docs/STATUS.md has the details.

- A test that needs a database with a different schema still migrates its own (`Empty` plus `MigrateTo`); a change to the migrations,
  River or `Migrate`'s grants builds a new template automatically.
- The browser suite is unchanged.
