# Production configuration audit (read-only, via <production-host>, 2026-12-14)
Containers in Compose project `schoty`: schoty-app-1 (ghcr.io/masonbesmer/schoty:nightly, cmd serve), schoty-db-1 (postgres:18-alpine).
No `backup` container and no `migrate` container present (docker ps -a).
App environment names: SCHOTY_BASE_URL=https://schoty.latte.cx, SCHOTY_SEED_STARTER=false, SCHOTY_TRUSTED_PROXIES=<proxy-ip>,
SCHOTY_BACKUP_SCHEDULE=daily@02:00, SCHOTY_BACKUP_TARGET=/var/lib/schoty-backups, SCHOTY_DB_OWNER_USER=schoty_owner,
SCHOTY_DB_OWNER_PASSWORD_FILE (secret), SCHOTY_OIDC_* (issuer identity.latte.cx, groups claim, user/admin groups), log level info.
SCHOTY_BACKUP_RUNNER is NOT set on the app. Secrets mounted in app: db_owner_password, db_app_password, master_key, metrics_token, oidc_client_secret.
Volumes: schoty_app-data, schoty_attachment-data, schoty_backup-data, schoty_db-data.
`schoty admin backup list` (read): archives for 2026-12-10T15:40Z and daily at 02:00Z on 12-11, 12-12, 12-13, 12-14.
Conclusion: production IS taking daily backups, in-process in the app, which holds the database owner credentials.
That is the pre-ADR-0069 layout: the current compose.yaml moves backups to a `backup` service (SCHOTY_BACKUP_RUNNER=worker on the app)
and removes owner credentials from the app. Production's Compose file must be updated to the current layout at upgrade time,
or left on the old layout knowingly. Archives live only on a volume on the same host.
