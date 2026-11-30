# Installing Atlas (pre-release)

Atlas is not released yet; this installs the current development build. Requirements: Docker with Compose v2, `openssl`, 1 GB RAM minimum (2 GB recommended, unmeasured).

```sh
git clone <your fork> atlas && cd atlas
./deploy/init-secrets.sh            # creates ./secrets (0700); never commit it
cp .env.example .env                # set ATLAS_BASE_URL
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/v1/ready
```

- Two services: `app` (port 8080 published) and `db` (not published). Data lives in the `db-data` volume.
- The app migrates the schema on start as the owner role, then serves as `atlas_app`, which cannot bypass row-level security.
- **Back up `secrets/master_key` separately** from database backups; it is needed to restore encrypted integration secrets.
- Metrics: `GET /metrics` with `Authorization: Bearer $(cat secrets/metrics_token)`.
- Production use needs HTTPS: a publicly trusted certificate, or a private CA installed on every client device (passkeys and the iOS app require it). Raw IP + plain HTTP is supported only for `localhost` development.
- Run `docker compose exec -T app /usr/local/bin/atlas admin setup-token` to generate a one-time token. Submit it with `email`, `displayName`, and `password` to `POST /api/v1/setup` using the configured instance Origin. Keep the token out of URLs, shell history, and logs. Fresh setup creates the first administrator as owner of Workspace, with a General team and a private Starter project. The browser setup form is tracked under P1-5.
- An org owner or admin can issue an invitation with `POST /api/v1/orgs/{org}/invites`. Share the organization ID and one-time token out of band. The recipient submits the token to `POST /api/v1/orgs/{org}/invites/redeem`. New accounts also supply a display name and password. Existing accounts accept after signing in with the invited email.
- An instance upgraded from an already-configured version prior to migration 00004 can create its first organization with `POST /api/v1/orgs` as a recently authenticated instance administrator.

Verify an install end to end with `make compose-smoke`. It uses Python 3 to check the API response and keeps its containers and secrets in a disposable project.
