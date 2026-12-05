# Getting support

Schoty is self-hosted: you run it, and help comes from the project's issue tracker and documentation. Start with [INSTALL.md](INSTALL.md) and [COMPATIBILITY.md](COMPATIBILITY.md).

## Reporting a problem

Open an issue in the project's repository with:

1. **What happened and what you expected**, with the steps to reproduce it.
2. **Versions:** the server version: for a published image its tag; for an image built from a checkout (Compose's `schoty:local`, which reports `version: dev`), the output of `git describe --tags --always` in that checkout. Also the iOS app version and build you installed, if relevant, the browser and its version, and the host architecture (`uname -m`).
3. **Upgrade state:** the output of `docker compose run --rm --no-deps backup admin upgrade check` (schema version, pending migrations, backup state). It holds no keys or passwords, but it names the backup target (for S3, bucket and prefix) and archive names: check those before posting.
4. **Health:** `curl -s http://localhost:8080/api/v1/ready` (adjust the port; use `https` if the server terminates TLS itself) and, if you configured metrics, the relevant `/metrics` lines (INSTALL shows the command; never paste the metrics token or a command line that contains it).
5. **Logs:** `docker compose logs --no-color --since 1h migrate app backup` around the time of the problem. Server logs are structured and are meant to leave out request bodies, tokens, passwords and keys; still read them before posting and remove email addresses, issue titles, host names or anything else you consider private.

Do not attach backups, organization exports, `secrets/`, `.env`, the age backup key, database dumps or screenshots showing tokens. Nobody helping you needs them; if a problem only reproduces with your data, describe its shape (counts, field types) instead.

## Security issues

Do not open a public issue for a vulnerability. Until the project publishes `SECURITY.md` (planned for 1.0), report it privately to the maintainer through the repository host's private vulnerability reporting, with the version, the steps and the impact you see.

## Diagnostics checklist

- `docker compose ps -a` — `app` and `db` healthy, `backup` running, `migrate` exited with code 0?
- `docker compose logs --no-color migrate backup` — why migrations or the last backups failed.
- `docker compose run --rm --no-deps backup admin upgrade check` — refused or pending migrations?
- `docker compose exec backup /usr/local/bin/schoty admin backup list` — last backup recent?
- Settings › Backups and Settings › Audit log in the web app (administrators) for recent failures.
- For iOS sign-in problems: the server's external URL and TLS certificate (INSTALL, "HTTPS and reverse proxies") are the usual cause.
