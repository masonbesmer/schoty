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
- **Back up `secrets/master_key` separately** from database backups; it is needed to restore encrypted integration secrets.
- Metrics: `GET /metrics` with `Authorization: Bearer $(cat secrets/metrics_token)`.
- Production use needs HTTPS: a publicly trusted certificate, or a private CA installed on every client device (passkeys and the iOS app require it). Raw IP + plain HTTP is supported only for `localhost` development.
- Run `docker compose exec -T app /usr/local/bin/atlas admin setup-token` to generate a one-time token. Open `/setup` on the configured instance and enter the token and administrator details. Setup creates Workspace, the General team, and a private Starter project.
- An organization owner or admin can issue an invitation with `POST /api/v1/orgs/{org}/invites`. Share the organization ID and token out of band. The recipient opens `/invite` and enters them there. Existing accounts accept after signing in with the invited email. A password recovery token is entered at `/reset`.
- In Atlas for iOS, enter the address of your HTTPS Atlas server, then choose **Sign in with browser**. After sign-in, confirm the account on the consent page. The account picker can switch between saved accounts on different servers. The device must trust the server certificate.
- An instance upgraded from an already-configured version prior to migration 00004 can create its first organization with `POST /api/v1/orgs` as a recently authenticated instance administrator.

Attachments default to 25 MiB per file and 2 GiB per organization. Set `ATLAS_ATTACHMENT_MAX_BYTES` and `ATLAS_ATTACHMENT_QUOTA_BYTES` in bytes to change them. A native server uses `ATLAS_ATTACHMENT_ROOT` for its private file directory, with `./atlas-data/attachments` as the default.

Verify an install end to end with `make compose-smoke`. It uses Python 3 to check the API response and keeps its containers and secrets in a disposable project.

Client auth checks use disposable Compose instances. Install the pinned Playwright browser with `pnpm --filter @atlas/web exec playwright install chromium`, then run `make test-e2e`. On Mac, `make test-ios-product` runs the iOS test suite against a separate disposable product instance. The default port is 18081. Set `ATLAS_AUTH_PORT` when running both targets concurrently.
