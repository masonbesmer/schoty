# ADR 0100 — Backup retention keeps the last 24 hours; no scheduled backup before setup

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0029 (retention), ADR 0030 (scheduled runs)
- Amended by — ADR 0116 (§2: restored runs whose archive is not in the target do not fill the day's slot)

## Context

The pre-production QA run of 2026-12-14 found that a second backup on the same day prunes the first (A13-2): ADR 0029's retention keeps the newest archive of each day, so the pre-upgrade backup INSTALL asks for is deleted by **Back up now** after the upgrade, a CLI `create` or the scheduled run that day. INSTALL already explains this and offers `create --output` for a copy that retention never touches. It also found that a new installation backs up within a minute of its first start (A12-7): ADR 0030 runs the latest daily slot at or before now, so a fresh stack, or a restore target started before its restore, stores an archive of an empty instance. The owner decided to implement option (b) of docs/evidence/v2.1/qa-2026-12-14/proposals.md for both.

## Decision

1. **Recent archives are kept (A13-2, option b).** Retention keeps every archive younger than 24 hours at the time it runs, in addition to the newest archive of each of the last `keep_daily` days and of each of the last `keep_weekly` ISO weeks and the archive just written. An archive's age is read from its name (`schoty-backup-YYYYMMDDTHHMMSSZ…`), as the day and week rules already do. Older archives follow the per-day and per-week rule unchanged, so at most one extra day of archives is stored. 24 hours rather than 48: it covers an upgrade checked the same day, and the INSTALL `--output` copy remains the way to keep a rollback archive longer.
2. **No scheduled backup before setup (A12-7, option b).** The scheduler's claim (ADR 0030 step 2) starts a scheduled run only when `instance_settings.setup_completed_at` is set; before that a tick still takes queued manual runs (none can be queued without an administrator) and otherwise does nothing. Once setup is completed, the next tick runs the latest daily slot at or before now as before, so the first scheduled backup follows setup within a minute and holds the first administrator (and the starter workspace when seeded). The smaller rule was chosen over "only slots after setup": it needs no stored first-start time and no migration, and a backup right after setup is useful. A restored installation carries `setup_completed_at` from its archive, so its schedule resumes at once.

## Consequences

- A backup target holds up to a day's worth of extra archives (every manual or CLI backup of the last 24 hours) besides the usual 7 daily and 4 weekly ones; size the volume for that.
- A pre-upgrade backup survives later backups for 24 hours; after that the next backup may prune it as before. INSTALL says so.
- A fresh stack or a restore target no longer stores an archive of an empty instance; INSTALL's restore steps say so.
