# ADR 0069 — No owner role in the serving process (Compose)

- Status — Accepted
- Date — 2026-12-05

## Context

The v0.9 security review found FS-1 (medium, docs/evidence/v0.9/security-review.md): `schoty serve` held the database owner role, a PostgreSQL superuser in the Compose install. It migrated on start, and it kept an owner pool so the River periodic tick could run scheduled and requested backups. ADR 0065 accepted the finding for v0.9. On 2026-12-05 the operator decided "Fix FS-1" for v1.0 (docs/23-v1.0.md). Row-level security binds `schoty_app` on the request path. Code running in the app process (an exploited dependency, a memory disclosure) could still use the owner credentials to read every tenant, or change anything.

Backups need a role that bypasses row-level security, because an archive is a snapshot of every tenant. Migrations need the owner role, because the owner owns the schema. The admin page already only inserts `queued` rows into `backup_runs`. Claiming a run is one transaction that takes queued rows, or inserts the due scheduled row under the one-active-run unique index.

## Decision

- **Migrations run in a one-shot `migrate` service.** It runs `schoty migrate` with the owner role, which also sets the app role's password, and then exits. `app` and `backup` depend on it with `service_completed_successfully`, so it runs on every `docker compose up`, before them. `restart: "no"`.
- **Backups run in a `backup` service, `schoty backup-worker`.** It holds the owner role, the master key, the attachment volume, the backup volume and the `SCHOTY_BACKUP_*` settings, including S3. It runs the existing `backup.Scheduler.Tick` at start and then once a minute, on a plain ticker without River. Stale running rows still become `interrupted` after 3 minutes without a heartbeat. The claim is transactional, so two workers, or a worker next to a server that runs backups itself, never run the same row. On SIGTERM a running backup is cancelled and recorded as `failed`. The worker refuses a schema that `migrate` has not brought to its version.
- **`app` holds no owner setting or secret.** Compose gives it neither `SCHOTY_DB_OWNER_USER` nor the `db_owner_password` secret, nor the backup volume or S3 settings. A new setting, `SCHOTY_BACKUP_RUNNER`, says who runs backups: `serve` (default) or `worker`. With `worker` the server opens no owner pool and registers no backup tick. The admin page reports backups available whenever a target is set, and the server still accepts **Back up now** and schedule changes, which the worker picks up. Without an owner role, `serve` refuses an unmigrated schema and tells the operator to run `schoty migrate` (in Compose the migrate service).
- **Native installs keep working unchanged.** With `SCHOTY_DB_OWNER_USER` and the default `serve` runner, the server still migrates on start and runs backups in-process. `schoty config check` reports `db_owner` as holding owner credentials, and INSTALL says so. Native operators can use the same split: `schoty migrate`, `schoty backup-worker`, and `schoty serve` with `SCHOTY_BACKUP_RUNNER=worker`.
- **Owner-role admin commands run in the services that hold the role.** These are `docker compose run --rm migrate admin upgrade check`, `… migrate admin migrate-atlas`, and `docker compose exec backup … admin backup create`. Offline verify and restore use `docker compose run --rm --no-deps backup admin backup …`. The backup service mounts the attachment volume writable, because restore writes attachments.

## Alternatives considered

- **A `NOSUPERUSER BYPASSRLS` backup role in `serve`, read-only.** Rejected. It still lets code in the app process read every tenant. That cross-tenant read is the exposure FS-1 describes. It would also need a third database role and secret, and the server would still need the owner role to migrate.
- **A sidecar worker and a one-shot migrate job (chosen).** It removes the owner credentials from the process that faces the network. It reuses the queue the admin page already writes. It adds no table, endpoint or field.
- **Keep River for the worker.** Rejected. River's leader election and periodic jobs are not needed for one row claimed transactionally, and a ticker keeps the worker small.

## Consequences

- In the Compose install, row-level security bounds code running in the `app` container. The owner role exists only in the short-lived `migrate` container and the `backup` container. The `backup` container listens on no port and runs no request code.
- Compose has two more services, and the backup worker uses one more idle process and a few database connections. During `docker compose up` after an upgrade, the old app keeps serving while `migrate` runs. The new app starts only after `migrate` succeeds.
- Owner-role commands move from `app` to `migrate` or `backup`. INSTALL, SUPPORT and every deploy script were updated. An operator on the v0.9 layout upgrades with `docker compose up -d`, and `make test-upgrade` checks that from the v0.9.0 compose file. Scripts that drive an older release detect its layout.
- If the `backup` service is stopped, requested runs stay queued and the admin page still shows backups as available. The scheduled run is taken when the worker starts again. Monitoring `schoty_backup_last_success_timestamp_seconds` catches a worker that is not running.
- ADR 0065's FS-1 row is fixed by this change.
