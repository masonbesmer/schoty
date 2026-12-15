# ADR 0100 — Backup retention keeps the last 24 hours

- Status — Proposed
- Date — 2026-12-14
- Amends — ADR 0029 (retention)

## Context

The pre-production QA run of 2026-12-14 found that a second backup on the same day prunes the first (A13-2): ADR 0029's retention keeps the newest archive of each day, so the pre-upgrade backup INSTALL asks for is deleted by **Back up now** after the upgrade, a CLI `create` or the scheduled run that day. INSTALL already explains this and offers `create --output` for a copy that retention never touches. The owner decided to implement option (b) of docs/evidence/v2.1/qa-2026-12-14/proposals.md as well.

## Decision

1. **Recent archives are kept (A13-2, option b).** Retention keeps every archive younger than 24 hours at the time it runs, in addition to the newest archive of each of the last `keep_daily` days and of each of the last `keep_weekly` ISO weeks and the archive just written. An archive's age is read from its name (`schoty-backup-YYYYMMDDTHHMMSSZ…`), as the day and week rules already do. Older archives follow the per-day and per-week rule unchanged, so at most one extra day of archives is stored. 24 hours rather than 48: it covers an upgrade checked the same day, and the INSTALL `--output` copy remains the way to keep a rollback archive longer.

## Consequences

- A backup target holds up to a day's worth of extra archives (every manual or CLI backup of the last 24 hours) besides the usual 7 daily and 4 weekly ones; size the volume for that.
- A pre-upgrade backup survives later backups for 24 hours; after that the next backup may prune it as before. INSTALL says so.
