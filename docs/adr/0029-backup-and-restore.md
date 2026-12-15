# ADR 0029 — Backup archives, consistency barrier, encryption, and restore

- Status — Accepted; retention amended by ADR 0100: every archive younger than 24 hours is kept as well
- Date — 2026-12-01

## Context

docs/09 asks for scheduled and CLI backups that capture the database, the attachment objects, and enough metadata to restore onto a clean installation, with optional encryption and S3-compatible or local targets. It proposes the simplest consistent snapshot: pause every write, upload, and job while copying. docs/12 lists the write pause and key recovery as open trade-offs. The runtime image is distroless, so there is no `pg_dump`.

## Decision

**Archive.** One stream: tar → gzip → optional age. Entries are `db/<table>.copy` (PostgreSQL `COPY` text for the non-generated columns, in foreign-key order), `files/<org>/<attachment>.blob`, and a trailing `manifest.json`. The manifest records the format, app version, Schoty and River schema versions, row counts, sizes and SHA-256 of every entry, sequence values, a master-key check value, and key recovery instructions. Readers accept only entry names the writer produces (canonical UUIDs, `[a-z_][a-z0-9_]*` table names, regular files), so nothing in an archive picks a path or a table name.

**Consistency without a write pause.** The dump reads every table from one `REPEATABLE READ READ ONLY` transaction, so the database side is a consistent snapshot while writes continue. Attachment objects are immutable: an upload renames its bytes into place before its row leaves `pending`, and only the cleanup job deletes them. The only race left is a deletion between the snapshot and the copy. The backup holds the advisory lock `db.BackupBarrier` exclusively from before the snapshot until the last object is copied. The cleanup job takes the same lock shared with `pg_try_advisory_xact_lock_shared` as the first statement of its transaction, and snoozes for a minute when a backup runs, so it never waits holding row locks. Every row in `staged`, `ready`, or `deleting` must have its object with the recorded size and SHA-256, or the backup fails. An object is never silently omitted. Sequences are read during the snapshot. They are not transactional, so the values are at least the snapshot's, which is safe.

This replaces docs/09's proposed global maintenance barrier. Users do not see a write interruption. The barrier delays only attachment cleanup.

**Database role.** Backup and restore use the owner role (`SCHOTY_DB_OWNER_USER`) with `SET LOCAL row_security = off`. A role that cannot bypass row-level security gets an error instead of a partial archive. The Compose owner is the PostgreSQL superuser. Credentials come only from the configured secret files. They are never placed on a command line or in the archive.

**Encryption.** Optional age X25519 encryption (`filippo.io/age` v1.3.2) to the public keys in `SCHOTY_BACKUP_AGE_RECIPIENTS`. The server holds only public keys, so a compromised host cannot decrypt old archives. Restore and verify take `--identity FILE`. age authenticates the ciphertext, so any tampering fails decryption. Unencrypted archives rely on gzip CRCs and the manifest checksums, which detect corruption but not deliberate tampering.

**Keys.** The archive contains neither the age identity nor the master key. `master_key_check` is an HMAC of a fixed label under the master key. Restore refuses a different master key, because sealed values (TOTP factors) would be unreadable. Operators must keep the master key and the age identity apart from the backups. Key rotation is not supported yet.

**Targets and retention.** `Store` has two implementations: a local directory and an S3-compatible bucket (`minio-go` v7.4.1). Local publish writes `.<name>.partial` with mode 0600, fsyncs it, and hard-links it to the final name. A link never replaces an existing archive. S3 publish is a multipart upload that aborts when the writer fails. After publishing, the job reads the object back and compares its size and SHA-256 with what it wrote. Only then does retention run: it keeps every archive younger than 24 hours (ADR 0100) and the newest archive of each of the last `SCHOTY_BACKUP_KEEP_DAILY` days (7) and the last `SCHOTY_BACKUP_KEEP_WEEKLY` ISO weeks (4). It also keeps the archive just written, and never touches names it did not produce. Plain-HTTP S3 endpoints are accepted only for loopback.

**Schedule.** `SCHOTY_BACKUP_SCHEDULE=daily@HH:MM` (UTC, default `daily@02:00`) registers a River periodic job, so only the elected leader enqueues it. It runs on its own queue with one worker, a six-hour timeout, and three attempts. Scheduled backups require the owner role. Configuration validation fails at startup if it is missing. Compose stores archives on the `backup-data` volume. `schoty admin backup create` without `--output` runs the same job on demand.

**Restore.** CLI-only and offline (`schoty admin backup restore`):
1. Verify the whole archive. Check the format and schema version against the binary, and the master key.
2. Refuse if any session of the runtime app role is connected (a server is running), the database has accounts, the target schema is newer than the archive, or the attachment directory is not empty. Check free space for the objects.
3. Migrate the empty database to exactly the archive's Schoty and River versions.
4. In one transaction: truncate the migration seed rows, disable user triggers (seeding triggers would duplicate rows), and stream the archive again. `COPY` each table and check its row count. Write each object with `O_EXCL` and mode 0600. Re-enable triggers, set sequences, and prove that the attachment rows and objects match exactly. Delete sessions and authorization codes unless `--keep-sessions` is set. Then commit. Foreign keys are enforced throughout.
5. Apply any newer migrations, then set the runtime role password from the new installation's secret.

The second pass must yield a byte-identical manifest. Any failure rolls back the transaction and removes the written objects. The migrated-but-empty database is still a valid target for a retry. The previous installation is never touched, which keeps it available for rollback.

## Consequences

- Backups need temporary space for the largest table (the local target directory, or the OS temp dir for S3) and network/disk bandwidth for the full archive twice: once to write and once to read back.
- A failed or partial restore leaves an empty migrated database, never a half-loaded one.
- Restore signs everyone out by default. Outstanding invitations and password-reset tokens are kept.
- River jobs (outbox dispatch, attachment cleanup) are restored and resume. When GitHub polling lands (P5-1), restore must pause it until the operator confirms (docs/09). Restored Git connections are paused; plugin installs are disabled with their pending deliveries dropped and webhook jobs deleted, and publications are revoked (V6-7 review F3, ADRs 0052 and 0053).
- `task test-restore` runs the clean-installation drill on two Compose projects. The integration tests compare every table and object after restore and cover the failure cases.
- Admin UI, backup status, and metrics are P5-4.
