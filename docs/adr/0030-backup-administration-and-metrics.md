# ADR 0030 — Backup administration, run history, and operational metrics

- Status — Accepted; amended by ADR 0100: no scheduled run before setup is completed
- Date — 2026-12-01

## Context

docs/09 asks for an admin schedule (default daily, 7 daily and 4 weekly), manual runs, status, and the last successful backup, with restore CLI-only. It also lists Prometheus metrics for job lag and retries, outbox lag, WebSocket clients, backup status, and storage quota. ADR 0029 scheduled backups with a fixed River periodic job built from `SCHOTY_BACKUP_SCHEDULE`, which an administrator cannot change at runtime, and it kept no run history.

## Decision

**Settings.** `instance_settings` gains `backup_enabled`, `backup_time` (HH:MM UTC), `backup_keep_daily`, and `backup_keep_weekly`. They are all NULL or all set (CHECK). While NULL, the configured defaults (`SCHOTY_BACKUP_SCHEDULE`, `_KEEP_DAILY`, `_KEEP_WEEKLY`) apply. The first save in the admin UI makes the database authoritative, and later environment changes no longer affect the schedule. The target, credentials, and age recipients stay in configuration and are never editable over HTTP.

**Run history.** `backup_runs` records each run: trigger (`scheduled`/`manual`), requester, state (`queued`, `running`, `succeeded`, `failed`, `interrupted`), archive name, size, table and object counts, error, and times. A partial unique index allows one queued or running run at a time, so a duplicate request gets 409 and two schedulers cannot both start a run.

**Scheduler.** One River periodic job (`schoty_backup_tick`) runs every minute, on start, on its own one-worker queue, with uniqueness over the non-final job states so ticks never pile up behind a long backup. Each tick:
1. Marks `running` rows whose heartbeat is older than three minutes as `interrupted` (the process that ran them stopped). A running backup refreshes `heartbeat_at` every 30 seconds.
2. Claims a queued manual run. Otherwise, if the schedule is on and setup is completed (ADR 0100), finds the latest daily slot at or before now and starts a scheduled run unless one already succeeded or is running for that slot. A failed slot is retried up to three times, at least 15 minutes apart. A slot missed while the server was down runs on the next tick. Enabling the schedule after today's slot therefore starts a backup within a minute.
3. Runs `backup.Job` with the current retention and records the result.

Manual runs start within a minute rather than immediately. That keeps the HTTP handler free of a queue client and makes the database the single source of what runs next.

**Restore.** A backup's own run is `running` in its snapshot. Restore marks restored `queued` or `running` rows `interrupted` with an explanation, so a restored instance is not blocked by a phantom active run.

**API and authorization.** `GET /admin/backups`, `PUT /admin/backups/settings`, and `POST /admin/backups/runs` require an active instance administrator, re-read on every request. Changing settings (including turning backups off) also requires recent authentication. Settings changes and manual requests are written to `audit_events` in the same transaction. Enabling the schedule or requesting a run on a server without a target or owner role returns 409 `backups_unavailable`. The status shows the target path or bucket but never credentials. Restore stays CLI-only.

**Metrics.** A scrape-time collector adds `schoty_backup_last_success_timestamp_seconds`, `schoty_backup_last_success_bytes`, `schoty_backup_last_run_failed`, `schoty_jobs{kind,state}` (non-completed River jobs), `schoty_jobs_oldest_wait_seconds{kind}` (outbox lag is `kind="schoty_outbox_dispatch"`), `schoty_realtime_clients`, `schoty_attachment_bytes`, `schoty_attachment_quota_bytes`, and `schoty_attachment_quota_max_used_ratio`. Labels are fixed job kinds and states only. Attachment usage across organizations comes from the `SECURITY DEFINER` function `attachment_usage_by_org()` (owner role, `row_security = off`, so a non-bypassing owner errors instead of under-counting). The app role may only execute it. Each query group has a two-second budget; a failed group is logged and omitted rather than failing the scrape.

## Consequences

- Backups created with `schoty admin backup create` are not recorded in `backup_runs` and do not appear as the last success.
- The status page and `schoty_backup_last_success_timestamp_seconds` reflect only this database. An operator who restores elsewhere sees the history as of the archive.
- Supersedes the schedule part of ADR 0029. Archive format, consistency, encryption, targets, retention rules, and restore are unchanged.
