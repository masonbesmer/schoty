# v0.8 manual disaster-recovery exercise

Date: 2026-12-05 (UTC). Run by Claude Code (an agent, not the operator) for docs/21-v0.8.md V8-6 (docs/09: "manual documented disaster exercise", "RTO measured and documented, not promised"). Tree: `develop` at `6a9c663` (V8-3 merged; V8-2 not yet). Host: the recorded Mac (Apple silicon, Docker 29.10.1, Compose v5.8.1), image built from that tree as `schoty-dr:local`.

## Scenario

A running installation is lost completely (database and attachment volumes destroyed). What survives off the host: the newest backup archive, `secrets/master_key`, and the operator's password. Recovery follows only docs/INSTALL.md "Restore onto a clean installation", on a new Compose project with new volumes and a different port.

## Before the loss

1. Fresh install (`COMPOSE_PROJECT_NAME=schoty-dr-src`, port 18098), guarded setup with a generated password, 50 issues created through the API, one 2,000,000-byte random attachment completed on one of them (SHA-256 recorded).
2. `schoty admin backup create --no-encrypt` → `schoty-backup-20261205T053913Z.tar.gz` (2,028,389 bytes, 105 tables, 1 attachment). The archive and `master_key` were copied to an "off-site" directory. Not encrypted: the `age` tools are not installed on this host, so the encrypted variant (an extra `--identity` file) was not exercised here; `make test-restore` covers decryption.
3. `docker compose down -v` and the host directory deleted, completed after the archive (05:39:13) and before T0 (05:39:24).

## Recovery (timed)

| Time (UTC) | INSTALL step | Command | Result |
|---|---|---|---|
| 05:39:24 | T0 | — | start with archive, master key, docs |
| 05:39:24 | 1 | `./deploy/init-secrets.sh`, copy the original `master_key` over the new one | ok |
| 05:39:24 | 2 | `docker compose up -d --wait db` | healthy at 05:39:30 |
| 05:39:30 | 3 | archive into `./restore`, `chmod 644` | ok |
| 05:39:30 | 4 | `docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" app admin backup restore --input /restore/<name>` | ok, 105 tables, `sessions_revoked: true`, 1 s |
| 05:39:31 | 5 | `docker compose up -d --wait` | healthy at 05:39:37 |
| 05:39:37 | 5 | sign in with the original password; list issues; download the attachment | 50 issues; attachment SHA-256 matches |
| 05:39:37 | T1 | — | service restored |

**Measured RTO: 13 seconds** from having the archive and key in hand to a checked, signed-in service, for this small data set (50 issues, one 2 MB attachment) on this host.

## What the number does not include

- Getting a host, Docker and the image. The image was already built; a cold `docker build` of `deploy/Dockerfile` or `docker load` of a saved image adds minutes and depends on the machine and network.
- Fetching the archive and key from off-site storage, and decrypting with an age identity.
- Data size: restore time grows with the database and attachment volume; `make test-perf`'s 10,000-issue data set was not used here.
- Reconnecting integrations: restored GitHub/GitLab connections stay paused, plugins disabled and public boards revoked until someone re-enables them (INSTALL); that is deliberate and part of the operator's own recovery time.

## How it was run

The agent typed each INSTALL step as a separate shell command and logged the time before each; the final check (sign in, list, download) is three API calls in the same second. It is a drill run by an agent from the written procedure, not an operator's rehearsal: an operator repeating it on their own hardware, with an encrypted archive fetched from their off-site storage, is listed for v0.9 in docs/19.

## Findings

- The procedure worked exactly as written; no step needed knowledge outside INSTALL. One sharp edge, already documented: the archive must be readable by the container (`chmod 644`), since archives are written `0600`.
- Everyone signs in again after a restore (sessions revoked), as documented.
- Related automated evidence for v0.8: `make test-restore` (clean-instance restore), `make test-rollback` (failed upgrade → restore with the previous image, 12 s), `make test-restore-cross-arch` (arm64 ↔ amd64, 13 s each way); see docs/STATUS.md V8-3.
