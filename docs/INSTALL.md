# Installing Atlas (pre-release)

Atlas is not released yet; this installs the current development build. Requirements: Docker with Compose v2, `openssl`, 1 GB RAM minimum (2 GB recommended, unmeasured).

```sh
git clone <your fork> atlas && cd atlas
./deploy/init-secrets.sh            # creates ./secrets (0700); never commit it
cp .env.example .env                # set ATLAS_BASE_URL
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/v1/ready
```

- Two services: `app` (port 8080 published) and `db` (not published). PostgreSQL data lives in `db-data` and attachment files live in `attachment-data`. Both volumes are needed for a consistent backup.
- The app migrates the schema on start as the owner role, then serves as `atlas_app`, which cannot bypass row-level security.
- **Back up `secrets/master_key` separately** from database backups. A restore needs this key and refuses any other. See "Backups" below.
- Metrics: `GET /metrics` with `Authorization: Bearer $(cat secrets/metrics_token)`.
- Production use needs HTTPS: a publicly trusted certificate, or a private CA installed on every client device (passkeys and the iOS app require it). Raw IP + plain HTTP is supported only for `localhost` development.
- Run `docker compose exec -T app /usr/local/bin/atlas admin setup-token` to generate a one-time token. Open `/setup` on the configured instance and enter the token and administrator details. Setup creates Workspace, the General team, and a private Starter project.
- An organization owner or admin can issue an invitation with `POST /api/v1/orgs/{org}/invites`. Share the organization ID and token out of band. The recipient opens `/invite` and enters them there. Existing accounts accept after signing in with the invited email. A password recovery token is entered at `/reset`.
- In Atlas for iOS, enter the address of your HTTPS Atlas server, then choose **Sign in with browser**. After sign-in, confirm the account on the consent page. The account picker can switch between saved accounts on different servers. The device must trust the server certificate.
- An instance upgraded from an already-configured version prior to migration 00004 can create its first organization with `POST /api/v1/orgs` as a recently authenticated instance administrator.

Attachments default to 25 MiB per file and 2 GiB per organization. Set `ATLAS_ATTACHMENT_MAX_BYTES` and `ATLAS_ATTACHMENT_QUOTA_BYTES` in bytes to change them. A native server uses `ATLAS_ATTACHMENT_ROOT` for its private file directory, with `./atlas-data/attachments` as the default.

## Backups

The app writes a daily archive at 02:00 UTC to the `backup-data` volume. It keeps the newest archive of each of the last 7 days and 4 ISO weeks. An archive holds a consistent database snapshot, every attachment it references, and a checksummed manifest. Users keep working while it runs. ADR 0029 has the details.

- **Run, list, and copy out:** `docker compose exec app /usr/local/bin/atlas admin backup create`, then `... admin backup list`, then `docker compose cp app:/var/lib/atlas-backups/<name> .`. Keep copies off this host.
- **Encrypt (recommended):** generate a key pair on another machine with `age-keygen -o atlas-backup.key` (from the [age](https://age-encryption.org) tools). Set `ATLAS_BACKUP_AGE_RECIPIENTS=age1...` (the printed public key) in `.env`, then run `docker compose up -d`. Keep the `.key` file and `secrets/master_key` offline and apart from the archives. Without both you cannot restore.
- **S3-compatible target:** set `ATLAS_BACKUP_TARGET=s3://bucket/prefix`, `ATLAS_BACKUP_S3_ENDPOINT=https://...`, and `ATLAS_BACKUP_S3_ACCESS_KEY_ID`. Put the secret key in a file and mount it as `/run/secrets/backup_s3_secret_key` with `ATLAS_BACKUP_S3_SECRET_KEY_FILE` pointing there (a `compose.override.yaml` with a `secrets:` entry). Plain-HTTP endpoints are accepted only on loopback.
- **Settings:** `ATLAS_BACKUP_SCHEDULE` (`daily@HH:MM` UTC or `off`), `ATLAS_BACKUP_KEEP_DAILY`, and `ATLAS_BACKUP_KEEP_WEEKLY`. Backups need the owner role (`ATLAS_DB_OWNER_USER`, set by Compose).
- **Space:** the target needs room for the archives you keep, plus temporary space for the largest table while a backup runs. Each backup is read back once before old archives are pruned.
- **Check an archive:** `docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" app admin backup verify --input /restore/<name> [--identity /restore/atlas-backup.key]`.

### Restore onto a clean installation

Restore is offline and only fills an installation that was never set up. It never overwrites data, so keep the old installation until the new one is checked.

1. On the new host, run `./deploy/init-secrets.sh`, then replace `secrets/master_key` with the original instance's key. Set `.env` as before.
2. Start only the database: `docker compose up -d --wait db`.
3. Put the archive (and the age key, if encrypted) in `./restore`, readable by the container (`chmod 644`).
4. Run `docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" app admin backup restore --input /restore/<name> --identity /restore/atlas-backup.key`.
5. Run `docker compose up -d --wait`, sign in, and check recent issues and attachments. Then delete the copied key from `./restore`.

Restore verifies every checksum and the master key before changing anything. It loads the database and attachments in one step that rolls back on any error, then applies newer migrations if this version is newer. Everyone must sign in again (`--keep-sessions` keeps sessions). Restore refuses to run while the app is connected to the database, when the database has accounts, or when the attachment volume is not empty. `make test-restore` runs this whole procedure on two disposable installations.

Verify an install end to end with `make compose-smoke`. It uses Python 3 to check the API response and keeps its containers and secrets in a disposable project.

Client auth checks use disposable Compose instances. Install the pinned Playwright browser with `pnpm --filter @atlas/web exec playwright install chromium`, then run `make test-e2e`. On Mac, `make test-ios-product` runs the iOS test suite against a separate disposable product instance. The default port is 18081. Set `ATLAS_AUTH_PORT` when running both targets concurrently.
