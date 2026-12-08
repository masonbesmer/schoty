# ADR 0069 — No owner role in the serving process (Compose)

- Status — Accepted
- Date — 2026-12-05

## Context

The v0.9 security review found FS-1 (medium, docs/evidence/v0.9/security-review.md): `schoty serve` held the database owner role, a PostgreSQL superuser in the Compose install. It migrated on start, and it kept an owner pool so the River periodic tick could run scheduled and requested backups. ADR 0065 accepted the finding for v0.9. On 2026-12-05 the operator decided "Fix FS-1" for v1.0 (docs/23-v1.0.md).

Code running in the app process (an exploited dependency, a memory disclosure) gets whatever the process holds. Row-level security does not bound such code. `schoty_app` sets `schoty.org_id` itself for every transaction, so code in the app can already read and change every organization's data. What it could additionally do with the owner role is act as a superuser. It could change the schema, turn row-level security or `FORCE` off, create roles and change passwords, read `pg_authid`, and run `COPY … PROGRAM` or read and write server files. The app container also held the backup archives and the S3 credentials.

Backups need a role that bypasses row-level security, because an archive is a snapshot of every tenant. Migrations need the owner role, because the owner owns the schema. The admin page already only inserts `queued` rows into `backup_runs`. Claiming a run is one transaction that takes queued rows, or inserts the due scheduled row under the one-active-run unique index.

## Decision

- **Migrations run in a one-shot `migrate` service.** It runs `schoty migrate` with the owner role, which also sets the app role's password, and then exits. `app` and `backup` depend on it with `service_completed_successfully`, so it runs on every `docker compose up`, before them. `restart: "no"`.
- **Backups run in a `backup` service, `schoty backup-worker`.** It holds the owner role, the master key, the app role password (restore sets it again), the attachment volume (writable, because restore writes attachments), the backup volume and the `SCHOTY_BACKUP_*` settings, including S3.
  - It runs the existing `backup.Scheduler.Tick` at start and then once a minute, on a plain ticker without River. Each tick is bounded by the 6-hour run timeout.
  - Attachment files are opened non-blocking and must be regular files, so a FIFO planted under the attachment root fails the backup instead of hanging it.
  - Stale running rows still become `interrupted` after 3 minutes without a heartbeat. So does a running row whose heartbeat lies in the future, which no scheduler writes.
  - The worker records the run it claimed in `backup_worker.run_id`, in the claim transaction, and clears it when the run finishes. In worker mode, any other `running` row is interrupted on the next tick, whatever its heartbeat. The one-active-run index allows only one legitimate running row. The server's own scheduler (native `serve` runner) keeps the heartbeat rule only, since its pool cannot write `backup_worker`.
  - A backup waits at most 10 minutes for the backup barrier (`pg_try_advisory_lock`, retried each second), then fails with "backup barrier held by another session". Deleters hold the barrier only for their transaction, so any longer hold is another session.
  - The claim is transactional, so two workers never run the same row. A worker next to a native server that runs backups itself (`SCHOTY_BACKUP_RUNNER=serve`) is not supported: the worker interrupts the server's running backups, which it did not claim.
  - The worker's connections set `lock_timeout` to 30 seconds, and recording a run's result is bounded to one minute.
  - On SIGTERM a running backup is cancelled and recorded as `failed`.
  - Every 30 seconds it records `backup_worker.seen_at` (migration 00052, a one-row table the app role may only read). On SIGTERM it sets it to `-infinity`. The table is not archived, because it describes this installation's worker, not data.
  - Its connections use the application name `schoty-backup-worker`, and restore refuses while one is connected, as it does for the app role.
  - It refuses a schema that `migrate` has not brought to its version, and an `s3://` target without the endpoint, access key and secret file. The `admin backup` commands and `admin upgrade check` apply the same check when they open the target.
- **`app` holds no owner setting or secret.** Compose gives it neither `SCHOTY_DB_OWNER_USER` nor the `db_owner_password` secret, nor the backup volume or S3 settings. A new setting, `SCHOTY_BACKUP_RUNNER`, says who runs backups: `serve` (default) or `worker`.
  - With `worker`, the server opens no owner pool and registers no backup tick.
  - The admin page reports backups available while a target is set and the worker was seen within 3 minutes, compared with the database clock. Otherwise it says "has not run yet", "has stopped" or "not seen since …", and refuses new runs. Requested runs and schedule changes are picked up by the worker.
  - S3 settings that are set are validated in every process. Only a process that opens the store must have them all, so the app shows an `s3://` target without the credentials.
  - Without an owner role, `serve` refuses an unmigrated schema and tells the operator to run `schoty migrate` (in Compose the migrate service).
- **Native installs keep working unchanged.** With `SCHOTY_DB_OWNER_USER` and the default `serve` runner, the server still migrates on start and runs backups in-process. `schoty config check` reports `db_owner` as holding owner credentials, the server logs a warning when it has the owner role although the runner is `worker`, and INSTALL says so. Native operators can use the same split: `schoty migrate`, `schoty backup-worker`, and `schoty serve` with `SCHOTY_BACKUP_RUNNER=worker`.
- **Owner-role admin commands run in the services that hold the role.**
  - `docker compose run --rm --no-deps migrate` runs `migrate` and `admin migrate-atlas`.
  - The `backup` service runs `admin upgrade check`, which reports the backup target and free space, and every `admin backup` command. Online commands use `docker compose exec backup …`; offline verify and restore use `docker compose run --rm --no-deps backup …`.
- **The image is built by every Schoty service's `build:` entry.** Compose builds it once, as one image shared by the three services. Keeping `build:` only on `app` makes Compose try to pull the image for `migrate` and `backup` first, which prints "pull access denied" errors on every fresh install. So the review's suggestion to keep `build:` only on `app` (C2) was not taken.

## Alternatives considered

- **A `NOSUPERUSER BYPASSRLS` backup role in `serve`.** Rejected.
  - For reading tenants it gives the app nothing it lacks, since `schoty_app` can already choose any organization.
  - It would still need a third database role and secret.
  - Keeping backups in `serve` would also keep the backup volume and archives, and the S3 credentials, in the app container.
  - The server would still need the owner role to migrate.
- **A sidecar worker and a one-shot migrate job (chosen).** It removes the superuser credentials, the archives and the S3 credentials from the process that faces the network. It reuses the queue the admin page already writes. The only addition is one small table (`backup_worker`: last seen, claimed run); there is no new endpoint or field.
- **Keep River for the worker.** Rejected. River's leader election and periodic jobs are not needed for one row claimed transactionally, and a ticker keeps the worker small.

## Consequences

- In the Compose install, code running in the `app` container can still reach every organization's data through `schoty_app` (row-level security protects against application bugs, not against code in the process). It can no longer act as a database superuser or read backup archives or S3 credentials.
- The owner role exists only in the short-lived `migrate` container and the `backup` container. The `backup` container listens on no port and runs no request code.
- **Accepted:** code in the app can still write `backup_runs`, because the admin page queues runs through it. Such code can insert fake `succeeded`, `failed` or `queued` rows into the history shown on the admin page. It already controls what that page shows, so this is accepted. It cannot block backups: the worker interrupts any `running` row it did not claim, and the one-active-run index stops it from queuing beside a real run. It can delay a run by one tick by inserting a row just before the worker claims. It can also stall backups for as long as it holds a lock on `backup_runs` or a row in it; each tick then fails after the 30-second `lock_timeout` and the next tick tries again. Monitoring the age of the newest archive in the target catches this. Monitoring should check the archives in the target, not only the admin page.
- Compose has two more services, and the backup worker uses one more idle process and up to 4 database connections. On upgrade, Compose stops the old app before `migrate` runs. Schoty is unavailable until migrations finish and the new app is ready: about 1 s in `task test-upgrade` from v0.9.0, longer for migrations that rewrite large tables.
- Owner-role commands move from `app` to `migrate` or `backup`. INSTALL, SUPPORT, COMPATIBILITY and every deploy script were updated.
  - An operator on the v0.9 layout upgrades with `docker compose up -d` after moving any `app` overrides (INSTALL), and may rotate the owner password the old app held.
  - `task test-upgrade` checks the upgrade from the v0.9.0 compose file, including a backup requested through the API and run by the worker. Scripts that drive an older release detect its layout.
- If the `backup` service is stopped, requested runs stay queued, and after 3 minutes the admin page says the worker has not been seen. The scheduled run is taken when the worker starts again. `schoty_backup_last_success_timestamp_seconds` also shows it.
- ADR 0065's FS-1 row is fixed by this change.
