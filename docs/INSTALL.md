# Installing Schoty (pre-release)

See also [COMPATIBILITY.md](COMPATIBILITY.md) (supported upgrade paths, API and client versions, browsers, PostgreSQL) and [SUPPORT.md](SUPPORT.md) (reporting problems, diagnostics without secrets).

Schoty is not released yet; this installs the current development build. Requirements: Docker with Compose v2 on Linux or macOS (AMD64 or ARM64), `openssl`, 1 GB RAM minimum and 2 GB recommended (see "Resource use" in docs/STATUS.md for measured numbers).

```sh
git clone <your fork> schoty && cd schoty
./deploy/init-secrets.sh            # creates ./secrets (0700); never commit it
cp .env.example .env                # set SCHOTY_BASE_URL
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/v1/ready
```

To run the signed release image from `ghcr.io/masonbesmer/schoty` instead of building it, check out the release tag (`git checkout v1.0.1`), add `SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:1.0.1` to `.env`, verify it (see "Images, architectures, and offline installs"), and start with `docker compose pull && docker compose up -d --no-build --wait`.

- Four services: `db` (not published), `migrate` (applies migrations and exits on every `docker compose up`), `app` (port 8080 published) and `backup` (runs queued and scheduled backups). PostgreSQL data lives in `db-data` and attachment files live in `attachment-data`. Both volumes are needed for a consistent backup.
- Only `migrate` and `backup` get the owner role (`SCHOTY_DB_OWNER_USER` and the `db_owner_password` secret), a PostgreSQL superuser in Compose. The `app` service has neither, nor the backup volume or S3 credentials; it connects only as `schoty_app` and, with `SCHOTY_BACKUP_RUNNER=worker`, only queues backups for the `backup` service (ADR 0069). Row-level security keeps a bug in a request from reaching another organization's data. It is not a boundary against code running in the app container: `schoty_app` chooses the organization for each transaction itself, so such code can read and change every organization's data. What it cannot do any more is act as a superuser: no schema changes, no turning row-level security off, no role or password changes, no server-side file or program access, and no access to backup archives. Commands that need the owner role run as `docker compose run --rm --no-deps migrate …` (`migrate`, `admin migrate-atlas`) or in the `backup` service (`admin upgrade check` and every `admin backup` command: `docker compose exec backup /usr/local/bin/schoty admin backup …`, or offline `docker compose run --rm --no-deps backup admin backup …`).
- A native server (without Compose) given `SCHOTY_DB_OWNER_USER` migrates on start and, with the default `SCHOTY_BACKUP_RUNNER=serve`, runs backups in the same process: it then holds owner credentials as v0.9 did (`schoty config check` says so under `db_owner`; with `SCHOTY_BACKUP_RUNNER=worker` it also logs a warning at start). To avoid that, run `schoty migrate` and `schoty backup-worker` as separate processes with the owner role and start `schoty serve` without it and with `SCHOTY_BACKUP_RUNNER=worker`.
- **Back up `secrets/master_key` separately** from database backups. A restore needs this key and refuses any other. See "Backups" below.
- Metrics: `GET /metrics` with `Authorization: Bearer $(cat secrets/metrics_token)`.
- Production use needs HTTPS: a publicly trusted certificate, or a private CA installed on every client device (passkeys and the iOS app require it). Raw IP + plain HTTP is supported only for `localhost` development.
- Run `docker compose exec -T app /usr/local/bin/schoty admin setup-token` to generate a one-time token. Open `/setup` on the configured instance and enter the token and administrator details. Setup creates Workspace, the General team, and a private Starter project.
- An organization owner or admin can issue an invitation with `POST /api/v1/orgs/{org}/invites`. Share the organization ID and token out of band. The recipient opens `/invite` and enters them there. Existing accounts accept after signing in with the invited email. A password recovery token is entered at `/reset`.
- In Schoty for iOS, enter the address of your HTTPS Schoty server, then choose **Sign in with browser**. After sign-in, confirm the account on the consent page. The account picker can switch between saved accounts on different servers. The device must trust the server certificate.
- An instance upgraded from an already-configured version prior to migration 00004 can create its first organization with `POST /api/v1/orgs` as a recently authenticated instance administrator.

Attachments default to 25 MiB per file and 2 GiB per organization. Set `SCHOTY_ATTACHMENT_MAX_BYTES` and `SCHOTY_ATTACHMENT_QUOTA_BYTES` in bytes to change them. The per-file limit is public on `GET /instance` (ADR 0075); the web issue view shows it and refuses a larger file before uploading. Uploads beyond the quota are refused, also under concurrent uploads. Organization owners and admins see usage under **Settings › Data**; files being deleted count until cleanup removes them. A native server uses `SCHOTY_ATTACHMENT_ROOT` for its private file directory, with `./schoty-data/attachments` as the default.

The server keeps at most `SCHOTY_DB_MAX_CONNS` database connections (default 50, 1–1000; `schoty config check` shows `db_max_conns`). Its background workers use up to 26 at once (8 of them plugin webhooks, which keep theirs while the request runs); the rest serve requests. Raise it for heavy request traffic, but keep it below the database's `max_connections` (PostgreSQL's default is 100) minus other clients such as backups and a second server.

## HTTPS and reverse proxies

Schoty can terminate TLS itself (`SCHOTY_TLS_CERT_FILE`, `SCHOTY_TLS_KEY_FILE`) or run behind a proxy. Behind a proxy, set `SCHOTY_BASE_URL` to the public `https://` address (its host is the passkey RP ID) and `SCHOTY_TRUSTED_PROXIES` to the proxy's address or CIDR, so client IPs for rate limits and audit come from `X-Forwarded-For`. A minimal Caddy configuration, with Caddy's internal CA for a LAN name (install its root certificate on every client):

```caddyfile
schoty.home.arpa {
    tls internal
    reverse_proxy 127.0.0.1:8080
}
```

The event stream uses WebSockets on `/api/v1/events`; Caddy forwards them by default. Other proxies must allow the `Upgrade` header and long-lived connections. Keep port 8080 reachable only from the proxy (for example `SCHOTY_PORT=127.0.0.1:8080`).

When `SCHOTY_BASE_URL` is `https://`, every response carries `Strict-Transport-Security: max-age=31536000` (one year, this host only), so browsers that have visited once refuse plain HTTP to that name; an `http://` base URL (loopback development) gets none. A proxy may also set or override the header (for example to add `includeSubDomains`), but only once every name it covers serves HTTPS.

## Images, architectures, and offline installs

Every release from v1.0.0 on is published to `ghcr.io/masonbesmer/schoty` for `linux/amd64` and `linux/arm64` by the `publish-image` workflow (ADR 0070). Tags: `X.Y.Z` for each release, `X.Y` for the newest release of that minor line, `latest` for the newest release. Pin `X.Y.Z`, or better its digest, and keep the checkout (which supplies `compose.yaml` and `deploy/init-secrets.sh`) at the same tag. In `.env`:

```sh
SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:1.0.1
```

Then `docker compose pull` and `docker compose up -d --no-build --wait`. Without `SCHOTY_IMAGE`, Compose builds `schoty:local` from the checkout as before.

Each image is signed with cosign keyless signing through GitHub's OIDC token; the certificate names this repository's `publish-image` workflow and the ref it ran from (the release tag, or `main` for a release published by hand). Verify before running it, with [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) v3 or later (signatures and attestations are stored in the Sigstore bundle format, which cosign v2 does not read by default):

```sh
cosign verify ghcr.io/masonbesmer/schoty:1.0.1 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/masonbesmer/schoty/\.github/workflows/publish-image\.yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$'
```

It prints the verified image digest (`"docker-manifest-digest"`); pin it with `SCHOTY_IMAGE=ghcr.io/masonbesmer/schoty:1.0.1@sha256:…`. Each platform image also carries two signed attestations from the same workflow: its SPDX SBOM and the BuildKit SLSA provenance. Check them on the platform image's digest:

```sh
digest=$(docker buildx imagetools inspect --raw ghcr.io/masonbesmer/schoty:1.0.1 \
  | jq -r '.manifests[] | select(.platform.architecture == "arm64") | .digest')   # or amd64
for type in spdxjson slsaprovenance1; do
  cosign verify-attestation --type "$type" ghcr.io/masonbesmer/schoty@"$digest" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/masonbesmer/schoty/\.github/workflows/publish-image\.yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$' >/dev/null
done
```

To build instead, `deploy/Dockerfile` builds for `linux/amd64` and `linux/arm64`. To build both and load one into Docker:

```sh
docker buildx build --platform linux/amd64,linux/arm64 -f deploy/Dockerfile -t schoty:local .   # build check
docker buildx build --platform linux/arm64 -f deploy/Dockerfile -t schoty:local --load .        # for this host
```

`task image-oci` builds both platforms with SBOM and provenance into an OCI archive with `SHA256SUMS`, without pushing (the `image` workflow keeps it as an artifact).

The image has no shell, makes no outbound requests, and needs no CDN or license server. For a host without internet access, pull (and verify) or build on another machine, then copy both images: `docker save ghcr.io/masonbesmer/schoty:1.0.1 postgres:18-alpine | gzip > schoty-images.tar.gz` (by tag, not digest: a loaded image keeps its tag but not its registry digest; or `schoty:local`), and on the target `docker load < schoty-images.tar.gz` followed by `docker compose up -d --no-build --wait` with `SCHOTY_IMAGE` set to that tag in `.env`.

## Upgrades

Schoty never updates itself. To upgrade:

1. Take a backup and copy it off the host (**Settings › Backups › Back up now**, or `schoty admin backup create`), and confirm it with `admin backup verify`.
2. Update the checkout (or load the new image), then run `docker compose up -d --build --wait`. With a published image, check out the new release tag, set `SCHOTY_IMAGE` to the new version, verify it, and run `docker compose pull && docker compose up -d --no-build --wait`. Compose stops the old app, the `migrate` service migrates the schema under a database lock, and the new app and the backup worker start only after it exits successfully. Schoty is unavailable from the old app's stop until the new app is ready: a few seconds when no migration rewrites a large table (about 1 s in `task test-upgrade` from v0.9.0), longer when one does (see the release notes). If `migrate` fails, `docker compose logs migrate` says why and the new app is not started. Then check `docker compose ps -a` (`migrate` exited with code 0, `app` healthy, `backup` running) and `docker compose logs migrate backup`.

   Installs from v0.9 and earlier change with the same command from one `app` service holding the owner role to this layout. If a `compose.override.yaml` adds settings or secrets to `app`, move them first: the S3 secret and any `SCHOTY_BACKUP_S3_*` or other backup setting go to `backup`; the owner role (`SCHOTY_DB_OWNER_USER`, the owner password secret) goes to `migrate` and `backup` only; database connection settings (`SCHOTY_DB_HOST`, `SCHOTY_DB_NAME`, `SCHOTY_DB_SSLMODE` and the like) go to `migrate`, `app` and `backup`. `docker compose config` shows the result.

   Optionally, rotate the owner password afterwards, since containers of v0.9 and earlier held it in the app: `openssl rand -base64 33 | tr -d '/+=\n' > secrets/db_owner_password.new`, then `printf "ALTER ROLE schoty_owner PASSWORD '%s';\n" "$(cat secrets/db_owner_password.new)" | docker compose exec -T db psql -U schoty_owner -d schoty` (the password goes through standard input, not a command line), then `mv secrets/db_owner_password.new secrets/db_owner_password` and `docker compose up -d --force-recreate backup`. The `db` service reads its password file only when it creates a new database, so it needs no restart.
3. Sign in and check recent issues and attachments.

Before step 2, `docker compose run --rm --no-deps backup admin upgrade check` with the new image (on v0.9 and earlier, run it the same way after updating the checkout and `docker compose build`; Compose creates a one-off `backup` container for it) prints, without writing, the current and target schema, the pending migrations, whether the jump is supported, the free space in the backup directory and the age of the last verified backup. The server refuses, changing nothing, a schema newer than itself, migrations it does not know, a gap in the applied migrations, a schema older than v0.1.0, and a database created by an Atlas build (the `v0.1.0` tag, `ATLAS_*` settings): for that one, after the backup, rename the settings to `SCHOTY_*`, set `SCHOTY_DB_OWNER_USER=atlas_owner` on the `migrate` and `backup` services and `SCHOTY_DB_NAME=atlas` on `migrate`, `app` and `backup` in a `compose.override.yaml` (the `db` service keeps `POSTGRES_USER`, `POSTGRES_DB` and its healthcheck user), keep the Compose project name with `COMPOSE_PROJECT_NAME=atlas` (the Atlas `compose.yaml` was `name: atlas`; under `schoty` Compose would start on new, empty volumes), stop the app, and run `docker compose run --rm --no-deps migrate admin migrate-atlas` once with the new image (ADR 0062). Everyone signs in again afterwards. Archives named `atlas-backup-*` restore only with the Atlas image and are not pruned by retention: take a new backup after the upgrade and delete them by hand once it is verified. Organization exports made by the Atlas build keep `atlas-attachment:` image references.

Migrations only move forward. An older image refuses a database a newer release migrated ("database schema N is newer than this binary"). To roll back, restore the pre-upgrade backup onto a clean installation of the older version (see "Restore onto a clean installation"); do not point an older image at upgraded data. A backup from an older version also restores into a newer one: restore recreates the archive's schema, loads it, and then applies the newer migrations. `task test-upgrade` checks all three paths from the previous version; `task test-upgrade-matrix` checks the upgrade from every release, `task test-rollback` a failed upgrade rolled back by restoring the pre-upgrade backup with the previous image, and `task test-restore-cross-arch` a backup made on `linux/arm64` restored on `linux/amd64` and back. Release notes name migrations that rewrite large tables: v0.8's `00049` rewrites `issues` (adds generated checklist columns) under an exclusive lock, in time proportional to the number of issues.

## Backups

The `backup` service writes a daily archive at 02:00 UTC to the `backup-data` volume. It keeps the newest archive of each of the last 7 days and 4 ISO weeks. An archive holds a consistent database snapshot, every attachment it references, and a checksummed manifest. Users keep working while it runs. ADRs 0029 and 0030 have the details.

Instance administrators manage backups under **Settings › Backups**: the last successful backup, the next scheduled one, recent runs with errors, **Back up now** (the `backup` service starts it within a minute; the page says when the backup worker has not run for 3 minutes, and then refuses new runs), and the daily time and retention. Once saved there, those settings replace `SCHOTY_BACKUP_SCHEDULE`, `_KEEP_DAILY`, and `_KEEP_WEEKLY`. The target, S3 credentials, and encryption keys stay in configuration. Monitor `schoty_backup_last_success_timestamp_seconds` and `schoty_backup_last_run_failed` on `/metrics`. Restore is CLI-only.

- **Run, list, and copy out:** `docker compose exec backup /usr/local/bin/schoty admin backup create`, then `... admin backup list`, then `docker compose cp backup:/var/lib/schoty-backups/<name> .`. Keep copies off this host.
- **Encrypt (recommended):** generate a key pair on another machine with `age-keygen -o schoty-backup.key` (from the [age](https://age-encryption.org) tools). Set `SCHOTY_BACKUP_AGE_RECIPIENTS=age1...` (the printed public key) in `.env`, then run `docker compose up -d`. Keep the `.key` file and `secrets/master_key` offline and apart from the archives. Without both you cannot restore.
- **S3-compatible target:** set `SCHOTY_BACKUP_TARGET=s3://bucket/prefix`, `SCHOTY_BACKUP_S3_ENDPOINT=https://...`, and `SCHOTY_BACKUP_S3_ACCESS_KEY_ID`. Put the secret key in a file and mount it into the `backup` service as `/run/secrets/backup_s3_secret_key` with `SCHOTY_BACKUP_S3_SECRET_KEY_FILE` pointing there (a `compose.override.yaml` with a `secrets:` entry). The app needs neither the S3 settings nor the key. Plain-HTTP endpoints are accepted only on loopback.
- **Defaults:** `SCHOTY_BACKUP_SCHEDULE` (`daily@HH:MM` UTC or `off`), `SCHOTY_BACKUP_KEEP_DAILY`, and `SCHOTY_BACKUP_KEEP_WEEKLY` apply until an administrator saves settings in the web app. Backups need the owner role, which only the `backup` service has. `SCHOTY_BACKUP_RUNNER` (`serve` by default, `worker` in Compose) tells the app who runs them: with `worker` the app only queues runs and the admin page reports backups available while a target is set and the worker has run within the last 3 minutes; with `serve` the app runs them itself and needs `SCHOTY_DB_OWNER_USER`. If the `backup` service is stopped, requested runs stay queued and the scheduled one is taken when it starts again. Archives made with `schoty admin backup create` are not shown in the run history.
- **Space:** the target needs room for the archives you keep, plus temporary space for the largest table while a backup runs. Each backup is read back once before old archives are pruned.
- **Check an archive:** `docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" backup admin backup verify --input /restore/<name> [--identity /restore/schoty-backup.key]`. It checks every checksum and the archive's authentication by the master key (its master key check and manifest MAC), and prints `"authenticated": true` or `false`. An archive it cannot authenticate (another instance's key, no or a wrong MAC) fails with a nonzero exit; an archive made before 2026-12-02, which has no MAC, passes with `"authenticated": false` only with `--allow-unauthenticated-archive`, as for restore.

### Restore onto a clean installation

Restore is offline and only fills an installation that was never set up. It never overwrites data, so keep the old installation until the new one is checked.

1. On the new host, run `./deploy/init-secrets.sh`, then replace `secrets/master_key` with the original instance's key. Set `.env` as before.
2. Start only the database: `docker compose up -d --wait db`.
3. Put the archive (and the age key, if encrypted) in `./restore`, readable by the container (`chmod 644`).
4. Run `docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" backup admin backup restore --input /restore/<name> --identity /restore/schoty-backup.key`.
5. Run `docker compose up -d --wait`, sign in, and check recent issues and attachments. Then delete the copied key from `./restore`.

Restore verifies every checksum, the master key, and the manifest's authentication (an HMAC under the master key) before changing anything. Archives made before 2026-12-02 have no manifest authentication; restore one only if you know it is genuine, by adding `--allow-unauthenticated-archive`. It loads the database and attachments in one step that rolls back on any error, then applies newer migrations if this version is newer. Everyone must sign in again (`--keep-sessions` keeps sessions). Restored GitHub and GitLab connections stay paused, every plugin is disabled (its pending webhooks are dropped; an organization admin enables it again under **Settings › Plugins**), every public board is revoked (a publisher reactivates it under the project's **Public boards**; its URL is unchanged), every enabled automation rule is disabled (shown as disabled manually; a project admin enables it again in the project's automation settings, which also reschedules it), and every active recurring issue is paused (shown as paused manually; resuming it in the project's recurrences schedules from that moment, without catching up). Queued automation runs are canceled, notification email not yet sent is dropped, and queued push and Live Activity updates are deleted; notifications stay in the inbox. So nothing restored or queued in the archive sends a webhook, email or push, or publishes, until someone turns it back on. New activity in the restored copy (a mention, an assignment) notifies as usual when email or push is configured; leave `SCHOTY_SMTP_URL` and the APNs settings unset on a drill or staging copy. Restore refuses to run while the app or the backup worker is connected to the database (stop both: `docker compose stop app backup`), when the database has accounts, or when the attachment volume is not empty. `task test-restore` runs this whole procedure on two disposable installations.

## Single sign-on (OIDC)

Schoty can use one OpenID Connect provider, such as Authentik, alongside passwords and passkeys. It never creates accounts or matches them by email: each person signs in to Schoty first and links the provider under **Account › Single sign-on** (this needs their password again). After that, **Continue with <provider>** on the sign-in page works.

1. In the provider, create a confidential OAuth2/OpenID client using the authorization code grant (Authentik 2026.8 and later: allow the `authorization_code` grant type), RS256-signed ID tokens, the scopes `openid`, `profile`, and `email`, and the redirect URI `<SCHOTY_BASE_URL>/api/v1/auth/oidc/callback` with exact matching.
2. Put the client secret in a file and mount it (for example a `compose.override.yaml` `secrets:` entry), then set `SCHOTY_OIDC_ISSUER` (the provider's https issuer URL, e.g. `https://auth.example.lan/application/o/schoty/`), `SCHOTY_OIDC_CLIENT_ID`, `SCHOTY_OIDC_CLIENT_SECRET_FILE`, and optionally `SCHOTY_OIDC_DISPLAY_NAME`.
3. The Schoty container must trust the provider's certificate. For a private CA, mount a bundle containing the public roots plus your CA and set `SSL_CERT_FILE` to it (the variable replaces the image's bundle, and GitHub still needs the public roots).

`task test-oidc` runs this whole setup against a disposable Authentik (deploy/oidc/).

## Notification email (optional)

Schoty shows notifications in its inbox without any setup. To also send email, point it at an SMTP server:

1. Set `SCHOTY_SMTP_URL` to `smtps://user@smtp.example.lan` (implicit TLS, port 465 by default) or `smtp://user@smtp.example.lan` (port 587, STARTTLS required). Plain SMTP without TLS is accepted only for a relay on `localhost`. The certificate must be trusted by the container (see `SSL_CERT_FILE` above for a private CA).
2. Set `SCHOTY_SMTP_FROM` to the sender, for example `Schoty <schoty@example.lan>`.
3. Put the SMTP password in a file, mount it, and set `SCHOTY_SMTP_PASSWORD_FILE`. Passwords in the URL are refused.

People choose per kind (assigned, mentioned, comments, status changes) whether they want email under **Inbox › Notification settings**; assignments and mentions are on by default. Under **Settings › Notifications** each person also sets a level per project: *participating* (default: issues they are assigned to or created), *all activity* (every new issue, comment and status change they can read) or *mute* (only mentions, assignments and agent approval requests), and can **Watch** single issues to follow their comments, status changes and approvals. Messages contain the actor's name, the issue key and title, and a link: never descriptions or comments. Before sending, Schoty checks again that the person can still see the issue. `schoty config check` shows whether SMTP is configured without printing the password.

## Push notifications (optional, APNs)

Push sends iOS notifications and agent-run Live Activity updates directly to Apple Push Notification service (APNs) with your own Apple Developer credentials. There is no hosted relay: it is deferred (docs/12), so push works only for an app build signed by the team that owns the key, such as your own build of the iOS app. Without these settings push is off: the server refuses device registration (`409 push_not_configured`), `GET /api/v1/instance` reports `pushEnabled: false`, and in-app notifications and email are unaffected.

1. In the Apple Developer portal create an APNs auth key (Keys › +, enable Apple Push Notifications service) and download the `.p8` file once. Note its 10-character key ID and your 10-character team ID.
2. Store the `.p8` file like other secrets: outside Git, readable only by the container user (for example `chmod 600`), mounted read-only. Set `SCHOTY_APNS_KEY_FILE` to its path inside the container. The key is never accepted inline, logged or printed.
3. Set `SCHOTY_APNS_KEY_ID` and `SCHOTY_APNS_TEAM_ID`.
4. Set `SCHOTY_APNS_TOPICS` to the bundle IDs of your app builds, comma-separated. The iOS app's bundle ID is `$(SCHOTY_BUNDLE_ID_PREFIX).schoty` from `apps/ios/Config/Shared.xcconfig` (or your `Signing.local.xcconfig`), the same for Debug and Release builds: with the prefix `com.example` list `com.example.schoty`. Only these bundle IDs can register devices (others get `422 push_topic_not_allowed`); Live Activity topics are derived from them by the server.

Set all four or none; a partial or unreadable configuration, or a malformed bundle ID, stops the server at startup. `schoty config check` shows whether APNs is configured, the key ID and the bundle IDs, never the key. The server needs outbound HTTPS (HTTP/2, port 443) to `api.push.apple.com` and `api.sandbox.push.apple.com`.

Sandbox or production is chosen per device, not per server: the app registers each token with the environment of its build (development builds `sandbox`, TestFlight and App Store builds `production`) and its bundle ID as the topic. One key serves both environments and every bundle ID of the team listed in `SCHOTY_APNS_TOPICS`.

Pushes contain no issue text, names or links: a localized alert by kind, the unread count as the badge, and opaque identifiers the app uses to fetch the notification after sign-in. Before each push the server checks again that the person can still see the issue and still wants push for that kind (**Inbox › Notification settings**; assignments, mentions and approvals are on by default; push needs the in-app channel of the kind on). Tokens that APNs reports as unregistered or not matching their environment or bundle ID are deleted; signing out of the session that registered a token or disabling the account deletes it at once, and a sweep every 15 minutes deletes tokens whose session expired. Each person keeps at most 20 devices; older registrations are replaced.

If APNs refuses the server's credentials (wrong key, key ID, team, or a listed bundle ID outside the team), the server logs an error naming the APNs reason, keeps retrying for a while, and `/metrics` shows `schoty_push_provider_auth_failure_timestamp_seconds{reason="…"}`. Fix the variables and restart. A refusal for a registration whose bundle ID is no longer in `SCHOTY_APNS_TOPICS` only deletes that registration. Delivering to real Apple devices needs the operator's credentials and a signed app; it has not been verified in this pre-release.

## iOS widgets and the App Group

Schoty for iOS includes a widget extension, `SchotyWidgets`, with two widgets: **My work** and **Upcoming deadlines**. The app writes a small snapshot (key, title and due date of each listed issue, plus when it was taken) to an App Group shared with the extension; the extension never contacts the server and the App Group never holds credentials. A widget is labelled stale when the snapshot is more than an hour old, and the snapshot is cleared on sign-out and when switching accounts.

- The App Group is `group.$(SCHOTY_BUNDLE_ID_PREFIX).schoty` and the extension's bundle ID is `$(SCHOTY_BUNDLE_ID_PREFIX).schoty.widgets`, both derived from the prefix in `apps/ios/Config/Shared.xcconfig`. To build for a device, copy `Signing.local.xcconfig.example` to `Signing.local.xcconfig` and set your prefix and `DEVELOPMENT_TEAM`.
- Both the app and the extension need the App Groups capability with that group. Automatic signing registers the group and both bundle IDs for your team; with manual signing create them in the Apple Developer portal and include the group in both provisioning profiles. A build whose app and extension do not share the group shows empty widgets.
- **Shortcuts and Siri (App Intents).** The app offers three actions in the Shortcuts app and to Siri: open My work, open an issue by key, and create an issue (project key and title, optional description) after a confirmation. They act on the account and organization last opened in the app, need the device to be unlocked, and keep credentials in the Keychain; an issue key the account cannot read gives the same "not found or not available" answer as one that does not exist. No action edits, moves or deletes.
- Push is turned on per device in the app's account settings (**Turn on push notifications**); the app asks for permission only then. An agent run's **Live Activity** is started from the run view and updates on the device; with APNs configured (above) it also updates by push and ends when the run finishes.

## Moving an organization between servers

Backups copy a whole instance. To move one organization, an owner or admin chooses **Settings › Data › Download archive**: a ZIP with the organization's data and every attachment file (no credentials). On the target server, an instance administrator opens **Settings › Backups and import**, uploads the archive, and names the new organization. Both servers must run the same Schoty version (the archive records its schema version).

- Every record gets a new identity, so the same archive can be imported more than once.
- Members are matched to existing accounts by email and keep their role. People without an account get a disabled account without a password; the import report lists them so you can invite them or reset their password. Review the member list afterwards.
- GitHub repositories and links are not imported (their credentials stay on the source server); connect GitHub again. Recurring issues arrive paused.
- Uploads larger than `SCHOTY_IMPORT_MAX_BYTES` (default 2 GiB) are refused, and attachments count against the usual per-file and organization limits. A damaged or altered archive is refused as a whole.

Any issue can also be downloaded as Markdown from its detail panel.

## GitHub and GitLab

Organization owners and admins connect Git hosts under **Settings › Git**. Schoty reads from them; it writes only to create a branch when an administrator turns that on for a connection.

1. GitHub: create a fine-grained personal access token limited to the repositories you want, with read-only **Contents**, **Pull requests**, and **Commit statuses** (Metadata is added automatically). A GitHub App installation with the same read permissions also works. GitLab: create a personal, group, or project access token with the `read_api` scope (Reporter role or higher on the projects).
2. Under **Git connections**, choose the provider, paste the token and choose **Add connection**. For GitHub Enterprise Server enter its API URL (`https://ghe.example.lan/api/v3`); for self-managed GitLab, `https://gitlab.example.lan/api/v4`. The webhook URL and secret are shown once.
3. Under **Repositories**, add `owner/repo` (GitHub) or `group/subgroup/project` (GitLab), then tick the projects whose issues it should link to.

The same steps are available over the API (`/api/v1/orgs/{org}/git/…`, see the OpenAPI contract).

Each issue then shows a **Git** section on the web and in the iOS app, with linked pull requests (merge requests on GitLab) and commits, their state, CI result, and when Schoty last checked; **Refresh** re-reads them now. On the web, contributors can also link a pull request number or commit SHA by hand or unlink it (the host is not changed). Schoty polls every 5 minutes, which works on a LAN with no inbound access. Pull requests and commits whose branch, title, body, or message contain an issue key of a mapped project (for example `ENG-12`) link to that issue, with their state and CI status. If the host can reach Schoty over HTTPS, add a webhook to `https://<your Schoty>` plus the connection's `webhookPath`:
- GitHub (repository or organization webhook): content type `application/json`, the saved secret, events pull requests, pushes, statuses, and check runs.
- GitLab (project or group webhook): the saved secret as **Secret token**, triggers push events, merge request events, and job events.

After a restore, connections are paused until an administrator chooses **Resume** under Settings › Git.

**Private hosts.** A Git host that resolves to a private, loopback, or link-local address is refused unless the server operator lists its host name in `SCHOTY_GIT_PRIVATE_HOSTS` (comma-separated); organization admins cannot change this. The list applies to the whole instance: every organization's admins can then connect to the hosts on it (the same holds for `SCHOTY_AI_PRIVATE_HOSTS` and `SCHOTY_PLUGIN_PRIVATE_HOSTS`), so list only hosts every organization may reach. If the host's certificate comes from a private certificate authority, mount the CA certificate (PEM, may contain several) and set `SCHOTY_GIT_CA_FILE` to its path; it is added to the system roots for Git hosts only, and certificate verification is never turned off. `schoty config check` reports an unreadable bundle.

## Automation

Project administrators build rules under **Settings › Projects › Automations**: a trigger (issue created, updated, status changed, assigned; pull request state; CI result; a schedule; an incoming webhook), conditions, actions (update, move, comment, create, notify, send a webhook), and delays. A rule runs as the person who last published or enabled it, only while they can administer the project, and every change goes through the same checks as a person's edit. Rules stop after 8 automation steps cause each other, and an organization starts at most 1,000 runs per hour. **Dry run** shows what a rule would do to an issue without changing anything. Rules can be exported and imported as JSON.

Webhook actions and the incoming webhook trigger need the instance master key (it seals each rule's signing secret). Outgoing webhooks go to public https addresses only (never private addresses, even ones in `SCHOTY_GIT_PRIVATE_HOSTS`, and never this server). Each request carries `X-Schoty-Delivery`, `X-Schoty-Timestamp` (Unix seconds), and `X-Schoty-Signature: sha256=<hex HMAC-SHA256 with the rule's secret over "outbound." + timestamp + "." + delivery + "." + body>`; receivers should check the signature and drop repeated delivery ids. Incoming webhooks are signed the same way with the prefix `inbound.`, must send a timestamp within 5 minutes and a unique delivery id, and may send `{"issueKey": "ENG-12"}` to act on an issue of the rule's project.

## Schedule and dashboards

Any saved view of issues can be shown as a **Calendar** (month or week) or a **Timeline** (bars from start to due date, milestones and `blocks` arrows; zoom by week, month or quarter). A range shows at most 400 days and 2,000 issues and says when it is cut short; only projects the person can read appear. Moving an issue's dates, by dragging or with the date fields, first previews every change: successors it blocks move later to keep their order and length, and issues that would need to move but cannot (done or canceled, in another project, missing dates, or on a cycle) are listed as conflicts and left alone. Apply changes all of them or none; a preview older than 10 minutes or overtaken by another edit is refused. The iOS app has an Agenda and a read-only Timeline, and reschedules from an issue's dates with the same preview.

**Dashboards** (left navigation) hold up to 24 widgets on a grid: a saved view's issues or count (optionally grouped), its next days as a calendar, or My work. Personal dashboards are private; project dashboards need a project manager to edit and organization dashboards an organization admin, as for saved views. Each widget is evaluated with the viewer's access, so a widget on a view the viewer cannot read says the viewer has no access instead of showing data. Boards can use a preset **Board background** from the view's settings, or an uploaded image (PNG, JPEG or WebP, at most 5 MiB and 4096×4096 pixels, checked by content; it counts against the organization's attachment quota, is readable by whoever can read the view, and is not shown on public boards). Choosing a preset removes the image. iOS shows dashboards read-only and boards with their background.

**Checklists and references.** Cards, list rows and iOS rows show checklist progress (done/total of the description's task items). An issue reference in a description or comment shows the referenced issue's key, title and status to people who can read it, and a neutral "Unavailable reference" to everyone else, without telling apart a hidden, trashed or deleted issue. Issue detail lists **Referenced by**: the readable issues that reference it. Upgrading to v0.8 rewrites the `issues` table once (migration `00049`), which takes time proportional to the number of issues; plan the upgrade window accordingly.

## Public boards

Public boards are off. To allow them, the operator sets `SCHOTY_PUBLIC_BOARDS=true` (in `.env` for Compose; `schoty config check` shows `public_boards`), and an organization owner or admin chooses who may publish in the organization settings: `off` (default), `admins` (organization owners and admins) or `managers` (also project managers). While the instance setting is off, publication endpoints answer `409 public_boards_disabled` and every public URL answers 404.

A publication shows the title and an explicitly chosen set of fields (key, status, priority, labels, start and due date, assignee display names) of an explicit list of up to 500 issues of one project, as a board by status or a list. Descriptions, comments, attachments, custom fields, relations, Git links, history, emails and avatars are never published. The public URL `/p/{token}` is shown once when the publication is created or its token rotated; the server keeps only a hash. An optional slug gives a second URL `/p/s/{slug}`. Every request rechecks the publication: revoking, deleting or rotating it, moving or trashing an issue, archiving the project, the publisher losing the right to publish or being refused by the organization's two-factor requirement, and the organization setting turning `off` all take effect on the next request. Public responses set no cookies, are not cached, send `X-Robots-Tag: noindex, nofollow` unless the publication is marked indexable, and are limited to 60 requests a minute per client address (behind a reverse proxy, set `SCHOTY_TRUSTED_PROXIES` so the limit applies per visitor rather than to the proxy). Schoty's request logs show `{token}` or `{slug}` instead of the value, but a reverse proxy's access log records the full `/p/{token}` and `/api/v1/public/boards/{token}` URLs: exclude those paths from it or treat those logs as holding live public links (rotate a token if they leak). Organization owners and admins can still list, revoke and delete publications while either setting is off. Publications are not exported; publish again after moving an organization.

## Plugins

Plugins are external services that Schoty calls with signed webhooks and that call the Schoty API with their own token; no plugin code runs in Schoty or in the browser. They need the instance master key (`SCHOTY_MASTER_KEY_FILE`); without it plugin operations answer `409 plugins_unavailable`. An organization owner or admin pastes the plugin's manifest (`packages/api-contract/plugin-manifest.schema.json`), reviews the publisher, endpoint host, requested scopes and events, chooses the projects and whether the plugin may only read (`viewer`) or also change issues (`contributor`), and installs it after confirming their password. The plugin's API token and webhook secret are shown once. Each install has its own service identity that reaches only the chosen projects, even organization-visible ones, and only with the manifest's scopes. Disabling a plugin stops its token and webhooks at once; uninstalling revokes the token, disables the identity and deletes the secret, configuration and delivery log. Plugins are not exported; install them again after moving an organization. Plugin authors: `packages/plugin-sdk/README.md` is the author guide (manifest, install review, scopes, events, webhook verification, retries, endpoint rules), and `examples/plugin-hello` is a working example.

Webhooks carry ids only and are signed with `Schoty-Webhook-Signature: v1=` and the base64 HMAC-SHA256 of `id.timestamp.body` under the secret; they are retried with backoff for 429, 5xx and network errors (8 attempts), never follow redirects and always verify TLS (system roots plus `SCHOTY_GIT_CA_FILE`). Endpoints must be `https` on a public address. To allow plugin services on a private network, list their host names or IP addresses, comma-separated and without scheme or port, in `SCHOTY_PLUGIN_PRIVATE_HOSTS` (`schoty config check` shows `plugin_private_hosts`); they still need https with a trusted certificate. A plugin does not receive webhooks for changes made with its own token. If an endpoint falls behind by 1,000 undelivered webhooks, further events for that plugin are recorded as dropped (reason "backlog full" in its delivery log, and an audit entry at most once an hour) until it catches up.

## Audit log

Organization owners and admins read the organization's audit log under **Settings › Audit log** (or `GET /api/v1/orgs/{org}/audit-events`), filtered by actor, action prefix, target type and time range, 50 entries per page. Instance administrators can also choose instance events there (`GET /api/v1/admin/audit-events`). Entries are shown as stored, already redacted; the organization view omits client IP addresses. API tokens cannot read the audit log. ADR 0054 has the details.

## AI providers

Organization owners and admins add model providers under **Settings › AI providers**: OpenAI, Anthropic, Google Gemini, Ollama, or any OpenAI-compatible server (vLLM, LM Studio, LiteLLM and similar). Enter the API root as the base URL (`https://api.openai.com`, `https://api.anthropic.com`, `https://generativelanguage.googleapis.com`, `http://ollama.lan:11434`); Schoty appends `/v1/chat/completions`, `/v1/messages`, or `/v1beta/models/{model}:generateContent`. Set the model name, the price per million input and output tokens in minor units of the currency (cents for USD; 0 for a local model), a price version for your records, and which issue fields may be sent (title, description, labels, status, comments). The API key is encrypted with the instance master key and never shown again. Adding or deleting a provider, or changing its URL or key, asks for your password again.

Members then see **AI assist** on an issue they can read: **Summarize** and **Suggest subtasks**, choosing a provider and which of its allowed fields to send. Results are shown, not saved; each suggested subtask can be created as a child issue. Issue text is sent as quoted data with an instruction not to follow instructions inside it. API tokens cannot use AI assist.

**Budgets.** Under **Settings › Budgets**, cap spend (in minor units) and/or tokens per month (UTC) or in total, for the organization, a project, a member, or an agent (service identity). Every request reserves its estimate against all budgets that apply and is refused if any would be exceeded; the reservation is settled with the provider's reported usage. A provider that reports no usage keeps the estimate, and its cost is recorded as unknown, not zero.

**Ollama and other LAN model servers.** Providers must be https on a public address unless the server operator lists the host in `SCHOTY_AI_PRIVATE_HOSTS` (comma-separated host names or IP addresses, no scheme or port; in `.env` for Compose). Listed hosts may use plain http and resolve to private or loopback addresses; organization admins cannot change the list. For Ollama on the Docker host, set `SCHOTY_AI_PRIVATE_HOSTS=host.docker.internal` (add `extra_hosts: ["host.docker.internal:host-gateway"]` to the app service on Linux) and use the base URL `http://host.docker.internal:11434` with kind Ollama and a model you pulled (`ollama pull gemma3:12b`); Ollama must listen beyond loopback (`OLLAMA_HOST=0.0.0.0`). A provider behind a private certificate authority uses `SCHOTY_GIT_CA_FILE`. Certificate verification is never turned off and redirects are not followed. `task test-ollama-live` checks both prompts against a local Ollama (`SCHOTY_LIVE_OLLAMA_URL`, `SCHOTY_LIVE_OLLAMA_MODEL`).

## Agents

Agents are external programs that act as a service identity through an API token with the `agent` scope; Schoty never runs them (ADR 0046). An organization admin creates a service identity, grants it contributor access to the projects it may work in, creates an agent-scoped token for it, and adds an agent profile (Organization settings › Agent profiles) with its capabilities, repositories, concurrency and whether runs need a start approval. Project managers publish pipelines (Project settings › Pipelines). The agent polls `GET /api/v1/orgs/{org}/agent-runs?state=ready`, claims a run, heartbeats every `SCHOTY_AGENT_HEARTBEAT_SECONDS` (default 60) and loses the lease after `SCHOTY_AGENT_LEASE_SECONDS` without one (default 180, at least twice the heartbeat). A run whose lease expires becomes `unknown` and is never dispatched again on its own: a person requeues or cancels it. Revoking the token or disabling the identity stops the agent at its next request.

People follow runs on the **Agents** page (left navigation): runs in the projects they can read, filtered by state, project or agent, with the requester, issue, pull request and a "No heartbeat" badge when an agent holding a lease stops reporting. A run's page shows its stage graph (also as a list), the event log, usage against the reserved estimate (cost "unknown" when the agent reported none), its approvals, and Cancel or Requeue for project contributors. **Approvals** lists pending start and stage approvals and agents' questions, with a count in the navigation; the payload is shown as JSON text. A question (ADR 0077) is shown as plain text with an **Answer** field: **Send answer** lets the agent continue with it, **Stop the run** fails the run. The run's page lists its questions and answers. An automation rule can run as a service identity (Run as, chosen by an organization admin in the rule editor).

## Agent adapter

`schoty-agent` (`apps/agent`, built by `task build` as `bin/schoty-agent`) is the reference adapter that takes an issue to a pull request (ADR 0048). It runs on your machine, not in the Schoty server: it polls the runs ready for its agent profile, claims one, heartbeats, and for each pipeline stage runs a harness command (Claude Code by default) in a fresh `git worktree` of a clone you provide, then commits, pushes a branch named by the V3-3 template, opens a pull request through the GitHub or GitLab API, reports events, the PR link and usage, asks for stage approvals where the pipeline has them, and completes the run.

Set up an agent as in "Agents" above: a service identity with contributor access to the project, an agent profile with the capabilities your pipeline needs (add the repository to the profile if the project has a Git mapping), and a token with only the `agent` scope. Write the token to a file only you can read. Create a provider token that can push nothing and only open pull requests (GitHub fine-grained: Pull requests read/write on the repository; GitLab: `api` scope, Developer role) and write it to its own file. Pushing uses your normal Git credentials for the clone (SSH key or credential helper).

```json
{
  "server": "https://schoty.example.com",
  "orgId": "<organization id>",
  "tokenFile": "/home/me/.config/schoty-agent/agent-token",
  "profileId": "<agent profile id>",
  "maxConcurrentRuns": 1,
  "harness": ["claude", "-p", "{prompt}", "--permission-mode", "acceptEdits", "--output-format", "json"],
  "branchTemplate": "agent/{key}-{title}",
  "commitEmail": "coder-bot@users.noreply.example.com",
  "repositories": [
    {"repository": "acme/widgets", "path": "/home/me/src/widgets", "remote": "origin",
     "provider": "github", "apiBase": "https://api.github.com", "tokenFile": "/home/me/.config/schoty-agent/github-token"}
  ]
}
```

Run `schoty-agent -config /home/me/.config/schoty-agent/config.json` (or set `SCHOTY_AGENT_CONFIG`); add `-once` to handle only the runs ready now. `repository` must be one of the repositories Schoty lists for the run: a Git repository of the agent profile that is also mapped to the issue's project (there is no project-key fallback). `path` is a clone with a `.git` directory. `providerRepo` (default `repository`) names the GitHub `owner/name` or GitLab project path; `apiBase` is `https://api.github.com`, `https://gitlab.com/api/v4`, or your server's API root. URLs must be https (http only for loopback); a private certificate authority goes in `caFile`. Certificate verification is never turned off. SIGTERM stops claiming, stops running harnesses and fails their runs so a person can requeue them.

**Harness.** Any command works; `{prompt}` is replaced by the stage prompt and the command runs with the worktree as its directory, in its own process group, killed at the stage's timeout, on cancellation, or when the lease is lost. Claude Code must be installed and logged in for the user running the adapter. The issue text is passed between delimiters as untrusted data with an instruction not to follow instructions in it. The harness gets the adapter's environment without `SCHOTY_*`, `GITHUB_*`, `GH_*`, `GITLAB_*`, `GL_*`, `CI_JOB_TOKEN`, `SSH_AUTH_SOCK` and askpass variables, and without any variable containing one of the adapter's tokens, so it cannot use the Schoty or provider tokens and cannot push. With Claude Code's JSON output, tokens and cost (USD) are reported as run usage; for a run in another currency the cost is reported as unknown, which a money budget counts as a breach. The adapter's logs redact its tokens. The adapter refuses HTTP redirects.

**Questions.** When the harness cannot continue without a person, it writes one question to `.schoty/question.md` in the worktree and stops (the prompt tells it how). The adapter reads the file (a regular file of at most 8 KiB, never through a symbolic link), removes it so it never reaches a commit, and asks through **Approvals**; the run waits, keeping its worktree and lease, until someone answers, stops the run, or the question expires (24 hours, the run then fails). With the default harness the adapter then resumes the same Claude Code session with the answer (`resumeHarness`, default `["claude", "-p", "{prompt}", "--resume", "{session}", "--permission-mode", "acceptEdits", "--output-format", "json"]`, where `{session}` is the session id from the previous JSON result); with a custom `harness` set `resumeHarness` yourself, or the adapter reruns `harness` with the stage prompt plus every question and answer so far. Answers reach the harness between untrusted-data delimiters like the issue text: anyone who contributes to the project can answer. `maxQuestions` (default 3, at most 10) bounds the questions per stage attempt; one more fails the stage. Each harness call gets the stage's timeout; waiting for an answer does not count.

**Plans and autonomous stages (ADR 0078).** A pipeline stage with `workspace: none` runs in an empty scratch directory per run (under `workDir`, removed when the run ends) with no git, push or pull request; a pipeline of only such stages needs no `repositories` entry. A stage with `plan: true` writes `.schoty/plan.json` (summary, steps and grants of tools the next stages may use) without changing anything: `planHarness` (default `["claude", "-p", "{prompt}", "{resume}", "--allowedTools", "{allowed}", "--output-format", "json"]`) runs it with only `WebSearch`, `WebFetch`, the plan and question files and your `autonomy.planTools` allowed. A person approves the plan under **Approvals**; then a following `workspace: none` stage runs `autonomousHarness` (default `["claude", "-p", "{prompt}", "{resume}", "--allowedTools", "{allowed}", "--mcp-config", "{mcpConfig}", "--output-format", "json"]`) with the plan's grants that fall within your ceiling `autonomy.allow`, for example `["mcp__schoty", "Bash(gh issue:*)"]`; a grant outside it is dropped and shown on the run. Anything else the stage tries is refused (`autonomy.outOfPlan: "deny"`, the default); the adapter never uses `bypassPermissions`. When the plan grants Schoty tools (`mcp__schoty__<tool>`), the adapter gets a run token from the server and writes it to a per-run MCP config file (mode 0600, in `workDir`, outside the scratch directory, removed at the end): the server accepts it only on its MCP endpoint, only in the run's project, only for the granted tools and only while this adapter holds the run, and audits each write with the run and the plan's hash. Other MCP servers and tools are bounded only by the allow list on this host: install the ones agents may use in Claude Code here (`claude mcp add --scope user`), and prefer the container harness for autonomous stages. With a custom `harness`, set `planHarness` and `autonomousHarness` yourself; a plan or autonomous stage fails without them.

**The harness can read your files.** A harness that runs as the same OS user as the adapter (the default) can read the adapter's configuration, the Schoty agent token file, the provider token file, your SSH keys and anything else that user can read. Treat it, and the issue text that steers it, as holding those secrets, or isolate it: wrap it in a container that mounts only the worktree (`{worktree}` in the harness argv is replaced by its path), for example `["docker", "run", "--rm", "-i", "--network", "<policy>", "-v", "{worktree}:/work", "-w", "/work", "<image with claude>", "claude", "-p", "{prompt}", "--permission-mode", "acceptEdits", "--output-format", "json"]`, or another sandbox with the same effect.

**Git safety.** The adapter runs git with an explicit Git directory and work tree, without hooks, the file system monitor or the `ext::` transport, and with only the environment your transport needs. At startup it fingerprints each clone's effective Git configuration (system, global, the clone's own and included files) and hooks; if the harness changes them, or rewrites the worktree's `.git` pointer or Git directory, the run fails without committing or pushing, and later runs on that clone fail until you inspect it and restart the adapter. Restart the adapter after changing your Git configuration on purpose.

**Human merge gate.** The adapter never merges, and Schoty never merges. Protect the default branch: require pull requests with at least one approving review from a person, block direct pushes and force pushes, and do not give the agent's Git credentials or provider token bypass rights. The pull request then waits for a person.

## MCP clients

Schoty serves the Model Context Protocol over streamable HTTP at `<SCHOTY_BASE_URL>/mcp` (ADR 0047). Create an API token (Account › API tokens, or a service identity's tokens) with the `mcp` scope plus the scopes its tools need: `issues:read` for `list_projects`, `search_issues` and `get_issue`; `issues:write` for `create_issue`, `update_issue`, `transition_issue` and `add_comment`; `agent` (an agent profile's identity) for `list_agent_runs`, `claim_agent_run`, `heartbeat_agent_run`, `report_agent_run` and `complete_agent_run`. The token works only in its organization and with its user's project access. It is a secret wherever it is stored. For Claude Code, put it in the `SCHOTY_MCP_TOKEN` environment variable (from a password manager or an untracked env file, not the shell history) and add a project `.mcp.json` entry that expands it:

```json
{"mcpServers": {"schoty": {"type": "http", "url": "https://schoty.example.com/mcp", "headers": {"Authorization": "Bearer ${SCHOTY_MCP_TOKEN}"}}}}
```

Other clients take the same URL and header. Avoid `claude mcp add --header "Authorization: Bearer …"`: it leaves the token in shell history and plain config. Revoking the token stops the client at its next request and ends its open sessions then; idle sessions end after 10 minutes. Each token may hold 5 open sessions and open 10 a minute. Each token may make 120 tool calls a minute, 30 of them writes. Requests carrying a browser `Origin` other than `SCHOTY_BASE_URL` are refused, so a reverse proxy must pass `/mcp` (including `GET` streams and `DELETE`) through unchanged and must not buffer `text/event-stream` responses. `task test-mcp-client` checks the endpoint with a logged-in Claude Code against a disposable instance (port `SCHOTY_MCP_PORT`, default 18082; model `SCHOTY_MCP_CLIENT_MODEL`, default haiku).

## Workflow conditions and approvals

Workflow transitions can require, besides the earlier rules, a linked pull or merge request that is open or merged, CI passing on every open or merged linked request (the stored status; Schoty does not call the provider while checking), or a number of approvals from contributors or managers of the project. People approve the issue's current status on the issue; their own approval does not count when they make the transition, nor do approvals from the people behind an agent or automation that makes it, from people who no longer hold the role, or from people the organization's two-factor requirement refuses. Any status change or move to another project clears the approvals. ADR 0055 has the details.

## Two-factor requirement

An organization owner can require two-factor authentication under **Settings › Organization › Security** (after confirming their password; they must have TOTP or a passkey themselves and have signed in with it). People without a confirmed TOTP or a passkey are then refused everything in that organization (`403 two_factor_required`) except seeing that the requirement applies, listing and revoking their own API tokens, removing their push devices and leaving the organization; they get no notifications from it until they set up two-step verification or a passkey under **Account**, after which access returns without signing in again. Having a factor is not enough on its own: the session (and an iOS sign-in made from it) must have signed in with it, either with a passkey or with the password followed by the authenticator or a recovery code. A person whose only factor is a passkey and who signs in with the password, or through single sign-on, is refused the same way until they sign in again with the passkey; such a session also cannot add or remove a factor. Owners of organizations with the requirement on should review personal API tokens created before v0.9: until then a passkey-only member's password sign-in counted as compliant and could create one. Sessions opened before the upgrade to v0.9 count only when the second step is on record (passkey sign-ins and completed authenticator steps); others, including iOS sign-ins made with a password, sign in again. An instance administrator's password reset keeps the person's TOTP and passkeys, so it cannot satisfy the requirement without the person's second factor; it does give a passkey-only account full access where no requirement applies. After a suspected compromise, have the person review their passkeys under **Account** and remove any they do not recognize, since a reset does not remove them. Their other organizations are unaffected. Service identities and plugins are exempt: review service identity tokens when turning the requirement on, because a token keeps working whoever created it. Automation rules owned by a refused person are disabled and their recurring issues paused (reason "owner must enable two-factor authentication") until someone re-enables them, and their public boards answer 404 until they comply or the requirement is turned off. ADR 0057 and ADR 0066 have the details.

## CSV import and export

**Export CSV** on a saved view downloads up to 10,000 issues the person can read, with display names instead of emails; cells that a spreadsheet could run as a formula start with `'`. Contributors import issues from a project's issue list with **Import CSV**: choose a file (UTF-8, at most 5 MiB, 1,000 rows and 1,000 columns), the Jira or Linear preset or your own column mapping, check the preview, then import. An import is all or nothing and goes through the same workflow rules, audit and notifications as creating and moving issues by hand; statuses must be reachable from the initial status by one allowed transition, assignees are given by the email of a project member who can be assigned, and only project managers' imports may create missing labels. One import or preview runs per organization at a time, and an organization gets 6 a minute. Descriptions are imported as plain paragraphs. The Linear preset follows Linear's documented export fields and has not been checked against a real Linear export. ADR 0058 has the details.

## Exporting an organization

Organization owners and admins can download the organization's data under **Settings › Data › Download data only** (or `GET /api/v1/orgs/{org}/export`). The file is newline-delimited JSON: a header line with the format version and what is left out, one line per record, and a footer with row counts; a file without the footer is incomplete. It lists attachments with their checksums but not their bytes, and never contains passwords, sessions, tokens, or personal views. ADR 0031 describes the format (version 2 since v0.2). **Download archive** adds the attachment files and can be imported; see "Moving an organization between servers" above and ADR 0038.

## Checks

Verify an install end to end with `task compose-smoke`. It uses Python 3 to check the API response and keeps its containers and secrets in a disposable project.

Client auth checks use disposable Compose instances. Install the pinned Playwright browser with `pnpm --filter @schoty/web exec playwright install chromium`, then run `task test-e2e`. On Mac, `task test-ios-product` runs the iOS test suite against a separate disposable product instance. The default port is 18081. Set `SCHOTY_AUTH_PORT` when running both targets concurrently.

`task test-plugin` installs `examples/plugin-hello` on a disposable instance (port `SCHOTY_PLUGIN_TEST_PORT`, default 18281) and checks a signed webhook leads to its comment and that unsigned or replayed webhooks are refused.
