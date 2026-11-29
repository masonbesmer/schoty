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
- No account setup exists yet (P1-2); the web page shows server readiness only.

Verify an install end to end: `make compose-smoke` (uses its own disposable project and secrets).
