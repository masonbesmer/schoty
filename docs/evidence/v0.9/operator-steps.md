# v0.9 operator runbook

Checks that need the operator's accounts, hardware, credentials or repository settings (docs/22-v0.9.md, gate I05). Each step lists what it needs, what to run, the expected result and where to record it. Until a step is run it stays **blocked** in `docs/evidence/v0.9/gate-matrix.md`; v1.0 (docs/19) decides with the operator whether each is run or waived in writing. Record results in a new file `docs/evidence/v0.9/operator-results.md` (date, who ran it, versions, the command and its exit code or the observed result). Never record secrets, tokens, device identifiers or private hostnames there.

Use the release-candidate build (`v0.9.0` or later) for every step.

## 1. Allow the release-gate workflow (closes the docs/19 release-gate item)
Needs: repository admin on GitHub.
1. Read GitHub's note on the default policy: https://gh.io/securely-using-pull_request_target#default-policy-for-pull_request_target (the run annotation of `release-gate` #7 on PR #7 links it).
2. In the repository's **Settings › Actions › General**, allow `pull_request_target` for this repository as that page describes. Keep "Workflow permissions" read-only (the workflow asks only for `contents: read`).
3. Re-run `release-gate` on the next release pull request (or push an empty commit to its `release/*` branch). Expected: the job runs and passes.
4. Optional: make `release-gate` a required check for `main` (Settings › Rules or Branches).
Gate: process only (AGENTS.md "Branches"). Until done, each release report runs `sh .github/release-gate.sh` locally.

## 2. Screen-reader pass (M18; ADR 0024 waiver)
Needs: a Mac with VoiceOver, optionally Windows with NVDA; a signed build of the iOS app on a device (step 6 covers signing).
1. `docker compose up -d --wait` with a seeded organization (or `make compose-smoke` style install), sign in on the web.
2. Web, VoiceOver (Safari) and NVDA (Firefox or Chrome): sign in; Home; create an issue with the command palette; open the issue, edit fields, comment; board: move a card with the keyboard alternative (no drag); list view filters; Settings › Members; public board page. Expected: every control has a name and role, focus order follows the layout, moves and errors are announced.
3. iOS, VoiceOver: sign in, Inbox, My work, open an issue, edit, comment, move on a board with the accessibility actions, Approvals, Shortcuts "Open My work".
4. Record each screen with pass or the exact problem (screen, control, what was announced).

## 3. Live issue-to-PR (C07)
Needs: a throwaway GitHub repository the operator owns, branch protection on `main` requiring a review, a fine-grained token with Pull requests read/write on that repository only, a clone with push access, a logged-in Claude Code, and the operator's approval to let it run there.
1. Follow docs/STATUS.md "V4-5" ("Live demonstration") and INSTALL "Agents" and "Agent adapter": service identity with contributor access, agent profile (capability `coding`, the repository mapped), `agent`-scoped token, a published one-stage pipeline.
2. `make build`, then `bin/schoty-agent -config <config.json> -once` after queuing a run on an issue.
3. Expected: a branch and an open pull request referencing the issue key, the PR link on the issue, run `succeeded`, the PR **not merged** by Schoty or the adapter.

## 4. Live GitLab (B01)
Needs: a GitLab project (gitlab.com or self-managed) with CI, a project access token with `read_api`, and HTTPS reachability from GitLab to Schoty for webhooks (or polling only).
1. INSTALL "GitHub and GitLab": add a GitLab connection (self-managed: `https://<host>/api/v4`, private hosts need `SCHOTY_GIT_PRIVATE_HOSTS` and `SCHOTY_GIT_CA_FILE`), map `group/project` to a Schoty project.
2. Open a merge request whose title contains an issue key; push a commit whose message contains it; let a CI job run.
3. Expected: MR, commit and job status on the issue (web and iOS) after **Refresh** or within 5 minutes; with the webhook configured, updates arrive without polling; a redelivered webhook is not applied twice; a webhook with a wrong secret is refused (GitLab shows the failed delivery).
4. Optional branch creation (B03): enable it on the connection with a token that has `api` scope and create a branch from an issue.

## 5. Plugin on a public HTTPS host (E03/E04)
Needs: a host with a public DNS name and a publicly trusted certificate.
1. Deploy `examples/plugin-hello` there (`packages/plugin-sdk/README.md` is the author guide); its manifest `endpoint` must use that https URL.
2. In Schoty (with `SCHOTY_MASTER_KEY_FILE`), install the manifest as in INSTALL "Plugins", choose one project.
3. Create an issue in that project. Expected: the plugin comments on it; the delivery log shows a signed, delivered webhook; disabling the plugin stops further deliveries; uninstalling revokes its token (its next API call answers 401).

## 6. Real APNs, device push, widgets and Live Activities (D04/D05)
Needs: an Apple Developer team, an APNs auth key, a device, the operator's signing (not done by the agent).
1. Configure INSTALL "Push notifications" (`SCHOTY_APNS_KEY_FILE`, `_KEY_ID`, `_TEAM_ID`, `_TOPICS`); `schoty config check` shows APNs configured.
2. Copy `apps/ios/Config/Signing.local.xcconfig.example` to `Signing.local.xcconfig`, set the prefix and team, build and install on the device from Xcode.
3. In the app: turn on push; from another account assign an issue and mention the user. Expected: alerts with no issue text, correct badge; tapping opens the issue after sign-in; signing out stops pushes (the server deletes the token).
4. Widgets: add My work and Upcoming deadlines; they show the snapshot and "stale" after an hour offline; sign out clears them.
5. Live Activity: start one from an agent run's view; advance the run with the agent API; expected updates by push and the activity ends with the run.

## 7. Pi-class hardware (M17)
Needs: a Raspberry Pi 4/5 (or similar arm64 board, 2–4 GB RAM) with Docker.
1. On the board: clone at the release tag, `./deploy/init-secrets.sh`, `.env` from `.env.example`, `docker compose up -d --build --wait`.
2. `make compose-smoke` and `make test-restore` (the restore drill also needs Go 1.27 on the board: it runs `go tool age-keygen`).
3. Optional: `SCHOTY_PERF_DURATION=2m make test-perf` on the board for the 1 GB target.
4. Record board model, RAM, OS, the exit codes and the perf report.

## 8. iOS 26 runtime (M14)
Needs: Xcode with an iOS 26 simulator runtime (`xcodebuild -downloadPlatform iOS -buildVersion 26.<x>` or Xcode › Settings › Components).
1. Create an iPhone simulator on iOS 26 (the iPhone Duo simulator needs iOS 27.1+, so use e.g. iPhone 17).
2. `SIMULATOR_ID=<that simulator's UDID> make test-ios`, then the same with `make test-ios-product`.
3. Expected: exit 0; Duo-specific tests skip on a non-Duo device.

## 9. iPhone Mirroring and window resizing (M15)
Needs: a Mac with iPhone Mirroring and the signed app on the Duo (step 6).
1. Mirror the Duo; open the board, an issue and the editor; resize and rotate.
2. Expected: layout adapts, drafts are kept, no clipped controls. Record what was tried.

## 10. Disaster-recovery repeat with an encrypted off-site archive (M16, v0.8 carry-over)
Needs: the operator's own server, an `age` key pair, an off-site target (S3-compatible or another machine).
1. Configure `SCHOTY_BACKUP_AGE_RECIPIENTS` (and S3 settings if used) as in INSTALL "Backups"; **Back up now**; copy the archive off site.
2. On a clean machine with only the archive, the age identity, the master key and INSTALL, follow "Restore onto a clean installation", timing each step as in docs/evidence/v0.8/dr-exercise.md.
3. Expected: data and attachments present; record the measured RTO and any documentation gap.

## 11. M20 from a second machine on the LAN
Needs: two machines on the same LAN with synchronized clocks (NTP; event latency compares the server's event time with the client's clock).
1. Server machine: `SCHOTY_PERF_HOST=<its LAN address> make test-perf` measures over the LAN address from the same machine (done in the release run).
2. For a client on another machine: start the stack on the server machine as `deploy/perf.sh` does (same compose files, `SCHOTY_BASE_URL=https://<lan address>:18094` with `deploy/compose.perf-tls.yaml` and a certificate for that address), copy `cert.pem` and the setup token (`docker compose -p schoty-perf exec -T app /usr/local/bin/schoty admin setup-token`) to the client, and run there `cd apps/server && go run ./cmd/perf -url https://<lan address>:18094 -ca-file cert.pem -setup-token <token>`.
3. Expected: p95 CRUD < 200 ms, search < 500 ms, event delivery < 500 ms.

## 12. Linear CSV preset (F04 note)
Needs: a Linear workspace export (CSV).
1. In a test project, **Import CSV** with the Linear preset; check the preview mapping (title, description, status, priority, labels, assignee, dates).
2. Expected: preview maps every column the preset documents; import creates the issues. Record any column that did not map.

## 13. GitHub Enterprise Server (M13, G5 waiver)
Needs: a GHES instance and a fine-grained token as in INSTALL "GitHub and GitLab". Same as step 4 with the GitHub provider and API URL `https://<ghes>/api/v3`: a pull request and a commit naming an issue key show on the issue with CI status; the webhook (pull requests, pushes, statuses, check runs) updates it; a wrong secret is refused.

## 14. Live GitHub (M13 "real authorized test connection")
Needs: the operator's GitHub fixture repository (`GITHUB_FIXTURE_REPO`, default `masonbesmer/schoty-github-fixture`), a fine-grained read token in `~/.schoty-dev-github-token` (and for the App variant a registered GitHub App in `~/.schoty-dev-github-app`), and the operator's go-ahead to run against that account.
1. `make test-github-live` (polling, links, CI state against the real repository).
2. Optional: `make test-github-app-live`, `make test-e2e-github`, `make test-ios-github`.
3. Expected: exit 0 for each. G5 ran these on 2026-12-03; v0.9 did not re-run them (live runs against a real third-party account were outside the agent's authorization).
