# Schoty pre-production QA: fleet test plan

**For:** the orchestrator session that will run this plan on Mason's own machine.
**Written:** 2026-12-14, from `masonbesmer/schoty` `develop` at `f4ac7355`.
**Status:** plan only. Nothing in it has been executed. Commands and the helper script are sketches to verify before relying on them.

## 1. Goal

Mason wants to run the current `develop` build of Schoty in his home lab production instance and use it day to day, including to track work on Schoty itself. It is not mission critical. The fleet's job is to find the bugs that would make that release rough: anything that loses data, blocks install, upgrade or sign-in, or breaks a flow he will use every day.

You, the orchestrator, do five things:

1. Check that this machine has what the run needs (section 4).
2. Make sure the head of `develop` is deployed to the dev instance, and pin the run to that commit.
3. Give each Opus agent its own disposable local copy of the app at that commit.
4. Run the agents in waves, each on one area of the product, and collect their findings.
5. Confirm the serious findings, merge duplicates, and write one report for Mason (section 9).

Agents find and report. Nobody fixes code, opens pull requests, files issues or touches production during this run.

## 2. Facts checked on 2026-12-14

Checked from the home lab, not from the machine the run will use. Re-check in the preflight; they will drift.

| Thing | State |
|---|---|
| `develop` head | `f4ac7355` ("Default board shows a Canceled column (ADR 0096) (#42)"). GitHub `ci` and `image` runs for it passed. |
| Dev instance | https://schoty-dev.latte.cx (LAN only) reported `2.1.0-dev+0fd1cd9c`. That is the head of the PR #42 branch, not the squash commit on `develop`, so **a redeploy is needed**. |
| Production | https://schoty.latte.cx reported `nightly-e0593e9`, eight merged PRs behind `develop`. It uses Authentik single sign-on (`SCHOTY_OIDC_*`, groups `gRestricted_schoty_user` / `gRestricted_schoty_admin`), `SCHOTY_TRUSTED_PROXIES=10.76.0.42/32`, `SCHOTY_SEED_STARTER=false`, daily backups at 02:00 to a volume. |
| Production backup worker | No `backup` container was running next to the app, and the app container has `SCHOTY_DB_OWNER_USER` set. Agent A13 follows this up. |
| What CI already covers | Lint, unit tests, build, Go integration tests, `compose-smoke`, `test-restore`, dependency scan. |
| What CI does not cover | The Playwright suite (87 tests in `apps/web/e2e`), `test-plugin`, `test-oidc`, `test-upgrade`, `test-agent`, `test-mcp-client`. |
| Base URL rule | `SCHOTY_BASE_URL` must be `https://`, or `http://` on a loopback host. Local instances use `http://localhost:<port>`. |
| Project name | The repository's `compose.yaml` declares `name: schoty`. Any Schoty stack Mason already runs on this machine from a checkout has that project name. |

## 3. Hard rules

These apply to the orchestrator and to every agent. Put them in every agent brief.

1. **Production is off limits.** Do not write to https://schoty.latte.cx or anything behind it. Reading its health endpoint is allowed, and A13 may read its configuration.
2. **Only touch what the run created.** Every Compose call passes `-p schoty-qa-NN` through the wrapper in section 5, which refuses any other project name. A bare `docker compose down -v` in a checkout would act on the project `schoty`, which may be Mason's own stack. The repository's test scripts (`deploy/*.sh`) set their own disposable project names and are safe to run as they are. Do not stop, remove or prune containers, volumes or images that existed before the run.
3. **The dev instance has one writer.** Only agent A14 signs in to https://schoty-dev.latte.cx. Nobody redeploys it after the preflight; a deploy wipes its database.
4. **Report, do not fix.** No commits, pushes, pull requests, GitHub or Huly issues, and no edits to Mason's checkout. Agents may read the code to explain a bug.
5. **The iOS app is out of scope.** `AGENTS.md` records a change freeze. Do not build, test or report on `apps/ios`, even though this machine may have Xcode.
6. **No changes to shared infrastructure**: Authentik, Traefik, UniFi, Cloudflare, Komodo, other than the Woodpecker dev deploy in section 4.
7. **Agents use their own headless Chromium,** never Mason's browser or its profile.
8. **Secrets stay out of reports.** Setup tokens, passwords, API tokens, master keys and cookies are redacted in findings and logs. The dev admin password is the one exception Mason has declared not sensitive.
9. **One build.** Every instance runs the pinned commit. If `develop` moves during the run, keep testing the pinned commit and note the newer head in the report.
10. **Install nothing system-wide without asking.** Project-local installs (`pnpm install`, Playwright's browser download, Docker image pulls) are fine.

## 4. Phase 0: local dependencies, preflight and dev deploy (orchestrator)

### 4.1 Check local dependencies

Run every check and print one table: tool, found version, needed, verdict. Stop and ask Mason about anything marked Required that is missing; continue without the Optional ones and record which suites that rules out.

| Dependency | Needed for | Level |
|---|---|---|
| Git, and a clone of `masonbesmer/schoty` (find it or ask where it is; clone one if there is none) | Everything | Required |
| Docker with Compose v2, daemon running, able to build `deploy/Dockerfile` | Every instance | Required |
| Node 22 or newer and pnpm 11 (corepack) | Playwright and the web tests | Required |
| Playwright Chromium for the version pinned in `apps/web/package.json` (`pnpm --filter @schoty/web exec playwright install chromium`) | Every browser agent | Required |
| `curl`, `openssl`, `python3`, `jq` | Scripts in `deploy/` and the wrapper | Required |
| Free ports: 18080 to 18095, 18201 to 18240, 18281 to 18283, 18301 to 18340, 55432, 55433, 9443 | Instances and the repository's test scripts | Required; move a script's port with its environment variable if one is taken |
| Disk: 15 GB free for images, build cache and volumes | Everything | Required |
| Network: GitHub, `ghcr.io`, Docker Hub, the npm registry and the Go module proxy | Builds and pulls | Required |
| `gh`, signed in | Confirming CI for the commit | Optional; otherwise check the commit's status on github.com |
| Home lab LAN reachable: `https://schoty-dev.latte.cx/api/v2/health` and `https://ci.latte.cx` | Dev deploy and A14 | Required for the deploy step; see 4.2 |
| Woodpecker token (`WOODPECKER_TOKEN` or a file Mason names; the copy on claudebox is at `~/.config/woodpecker/token`) | Triggering the dev deploy from here | Optional; without it Mason starts the pipeline by hand |
| Go 1.27 | `test-agent`, Go tests outside a container | Optional; `golang:1.27-alpine` in Docker does the same |
| go-task 3.55 (`task`) | Convenience only | Optional; call the `deploy/*.sh` scripts directly |
| SSH access to lostcoast | A13's read of production's configuration | Optional |
| A logged-in `claude` CLI, `~/.schoty-dev-github-token`, a local Ollama | `test-mcp-client`, `test-github-live`, `test-ollama-live` | Optional |

Also record: operating system and CPU architecture, the CPUs and memory Docker may use (`docker info`), and any Schoty containers or Compose projects already on the machine, so the run can leave them alone and the teardown can prove it did.

Concurrency: start with four browser agents at a time. If Docker and the machine have eight or more CPUs, six is fine.

### 4.2 Pin the commit and deploy it to dev

1. In Mason's clone, `git fetch origin` and set `SHA=$(git rev-parse origin/develop)`. Record `SHA8`.
2. Confirm the GitHub `ci` and `image` runs for `SHA` succeeded. If either failed, stop and tell Mason.
3. Record production's health version for the integrity check at the end.
4. Deploy `develop` to dev. With a token:
   ```bash
   curl -fsS -X POST https://ci.latte.cx/api/repos/3/pipelines \
     -H "Authorization: Bearer $WOODPECKER_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"branch":"develop","variables":{"BRANCH":"develop"}}'
   ```
   Poll `https://ci.latte.cx/api/repos/3/pipelines/<number>` until it succeeds. A run usually takes 5 to 15 minutes; give up at 45. Without a token, ask Mason to open ci.latte.cx › `masonbesmer/schoty` › Run pipeline, branch `develop`, variable `BRANCH=develop`, and wait for him.
5. Verify `https://schoty-dev.latte.cx/api/v2/health` reports `2.1.0-dev+<SHA8>` and that `dev-admin@latte.cx` can sign in. If the commit differs, stop. If the LAN is not reachable from this machine at all, say so, carry on with the local instances, and record that the dev deploy and A14 were not done.

### 4.3 Prepare the run

1. Create the run directory `RUN=~/schoty-qa/run-<date>-<SHA8>` with `bin/`, `inst/`, `agents/`, `evidence/`, `findings/`.
2. Create a detached worktree so Mason's checkout is untouched: `git worktree add --detach $RUN/src $SHA`, then `pnpm install --frozen-lockfile` in it. Call it `WT`. There must be no `.env` file in it.
3. Build the image once: `docker build -f $WT/deploy/Dockerfile --build-arg VERSION=2.1.0-qa+<SHA8> -t schoty:qa-<SHA8> $WT`. Call it `IMAGE`. It is the same commit and Dockerfile as the dev image, built for this machine's architecture; say so in the report if that differs from production's (linux/amd64).
4. Give agents a shared Node toolbox so ad-hoc scripts resolve their imports: in `$RUN`, `npm init -y` and install `@playwright/test` at the version pinned in `WT/apps/web/package.json`, plus `@axe-core/playwright` and `otplib`. Scripts under `$RUN/agents/<id>/` then find these modules.

## 5. Phase 1: one instance per agent

Each agent gets its own Compose project on this machine at `http://localhost:182NN`.

| Item | Value for instance `NN` (01 to 40) |
|---|---|
| Compose project | `schoty-qa-NN` |
| Files | `$RUN/inst/NN/{env,secrets/}` |
| App port | `127.0.0.1:182NN` |
| `SCHOTY_BASE_URL` | `http://localhost:182NN` |
| Fake Git host port (flavour `fakegit` only) | `127.0.0.1:183NN` |
| Image | `IMAGE`, started with `--no-build` |

### Flavours

| Flavour | Settings | Used by |
|---|---|---|
| `std` | `SCHOTY_SEED_STARTER=true`, `SCHOTY_SEED_UI=true` | most agents |
| `prodlike` | `SCHOTY_SEED_STARTER=false`, `SCHOTY_SEED_UI=false`, as production has them | A01, A13, A17 |
| `public` | `std` plus `SCHOTY_PUBLIC_BOARDS=true` | A10 |
| `smallfiles` | `std` plus `SCHOTY_ATTACHMENT_MAX_BYTES=1048576`, `SCHOTY_ATTACHMENT_QUOTA_BYTES=5242880` | A05 |
| `fakegit` | `std` plus the overlay `deploy/compose.fakegit.yaml` (fake GitHub API and an OpenAI-compatible model) | A11 |

### Wrapper (`$RUN/bin/qa-instance`)

Sketch. Bring instance `00` up and down with it once before starting any agent.

```bash
#!/usr/bin/env bash
# qa-instance NN <create IMAGE [fakegit] [KEY=VALUE...] | token | logs [svc] | exec ... | psql ... | restart [svc] | reset | destroy>
set -euo pipefail
nn="${1:?instance}"; cmd="${2:?command}"; shift 2
[[ "$nn" =~ ^[0-3][0-9]$|^40$ ]] || { echo "instance must be 00-40" >&2; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"; src="$root/src"; inst="$root/inst/$nn"; proj="schoty-qa-$nn"
files=(-f "$src/compose.yaml"); [ -e "$inst/fakegit" ] && files+=(-f "$src/deploy/compose.fakegit.yaml")
dc() { docker compose -p "$proj" --env-file "$inst/env" "${files[@]}" "$@"; }
case "$cmd" in
  create)
    image="${1:?image}"; shift; mkdir -p "$inst"
    if [ "${1:-}" = fakegit ]; then touch "$inst/fakegit"; files+=(-f "$src/deploy/compose.fakegit.yaml"); shift; fi
    "$src/deploy/init-secrets.sh" "$inst/secrets" >/dev/null
    { echo "SCHOTY_IMAGE=$image"; echo "SCHOTY_PORT=127.0.0.1:182$nn"; echo "SCHOTY_BASE_URL=http://localhost:182$nn"
      echo "SCHOTY_SECRETS_DIR=$inst/secrets"; echo "SCHOTY_FAKEGIT_PORT=183$nn"; printf '%s\n' "$@"; } > "$inst/env"
    dc up -d --no-build --wait --wait-timeout 180 ;;
  token)   dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n 2p ;;
  logs)    dc logs --no-color --timestamps "$@" ;;
  exec)    dc exec -T "$@" ;;
  psql)    dc exec -T db psql -U schoty_owner -d schoty -v ON_ERROR_STOP=1 "$@" ;;
  restart) dc restart "$@" ;;
  reset)   dc down -v --remove-orphans; dc up -d --no-build --wait --wait-timeout 180 ;;
  destroy) dc down -v --remove-orphans; rm -rf "$inst" ;;
  *) echo "unknown command" >&2; exit 2 ;;
esac
```

Direct database reads through `psql` are for checking what the app stored; agents never write to the database to set up a test, because production data only ever arrives through the app. Agents call Docker only through this wrapper, except A00, which runs the repository's own scripts.

### Instance card

Hand each agent a card: agent ID, instance number, URL, flavour, the wrapper path, `WT` path, its scratch directory `$RUN/agents/<id>/`, and its evidence directory `$RUN/evidence/<id>/`. Agents run `/setup` themselves with a token from `qa-instance NN token`, so every agent also exercises first-run setup. An agent may `reset` its own instance when a test needs a clean start.

## 6. The fleet

Every agent is an Opus agent (`claude-opus-5-5`) with shell access on the local machine. Each owns one area. The lists below are the minimum; agents are expected to explore beyond them, try wrong inputs, interrupt flows halfway, and follow anything that looks off.

Sources of truth for expected behaviour, all under `WT`: `docs/00-product.md` to `docs/09-operations.md`, the release specs `docs/14-v0.2.md` to `docs/28-v2.1.md`, the ADRs in `docs/adr/`, `docs/INSTALL.md`, `docs/COMPATIBILITY.md`, and the API contract `packages/api-contract/openapi.yaml`. The existing Playwright specs in `apps/web/e2e/` (with `helpers.ts`) show working selectors and flows.

### Wave 0 (runs alone)

**A00 Baseline suites.** Runs the automated checks CI does not run, from `WT`, one at a time, using `task <name>` where go-task is installed and the script otherwise:
- The Playwright suite: `PLAYWRIGHT_ARGS=--ignore-snapshots ./deploy/test-client-auth.sh browser`. The screenshot baselines predate the latest layout changes, hence the flag. Last recorded result was 83 of 83 on an earlier commit; report every failure with its trace, and re-run failures once to separate flaky from broken.
- `./deploy/test-plugin.sh` (example plugin installed on a real stack, signed, unsigned and replayed webhooks).
- `./deploy/oidc-test.sh` (sign-on against a disposable Authentik).
- `./deploy/upgrade-test.sh` (previous migration to this tree). It builds two images.
- The reference agent tests (`test-agent` in `Taskfile.yml`), with local Go or inside `golang:1.27-alpine`.
- The suites whose optional dependency the check in 4.1 found (`test-mcp-client`, `test-github-live`, `test-ollama-live`). The rest are Not run, with the reason recorded.

A00 reports a pass/fail table with exit codes. A failing baseline does not stop the fleet; it tells the later agents where to look harder.

### Waves 1 to 4 (one local instance each)

#### A01 Fresh install, setup and sign-in (`prodlike`)
Docs: INSTALL top section, `docs/03-security.md`, ADRs 0008, 0013, 0066, 0069.
- `/setup` with a wrong, reused and expired token; weak password; second setup attempt after success.
- First run with no workspace and no project: is the empty state usable, and can the administrator create the first workspace and project from the UI alone?
- Sign in, sign out, wrong password, repeated failures (rate limit and its message), deep link that survives sign-in.
- Account page: change password, list and revoke sessions, sign out other devices.
- Password reset issued by an administrator and redeemed at `/reset`; expired and reused tokens.
- Re-authentication prompts before sensitive actions.
- `health`, `ready`, `/metrics` with and without the token, `schoty config check` output, security headers, cookie flags.
- Restart the app and the database (`qa-instance NN restart`) while signed in: session, data and readiness afterwards.

#### A02 Two-step verification, passkeys, account preferences (`std`)
Docs: ADRs 0007, 0057, 0066, 0095; `e2e/totp.spec.ts`.
- Enrol TOTP (generate codes with `otplib`), confirm, sign in with a code, wrong and replayed codes, recovery codes, disable.
- Workspace two-factor requirement (ADR 0057): a member without it, and the path to comply.
- Administrator resets a user's second factor.
- Passkeys with Chromium's virtual authenticator (CDP `WebAuthn.addVirtualAuthenticator`): register, sign in, rename, delete, sign in with a deleted one.
- Preferences: theme, accent colour, display time zone. Set a zone far from UTC and check every timestamp surface listed under ADR 0095 in `docs/STATUS.md`, including date-only fields that must not shift a day.

#### A03 Administration, members and roles (`std`)
Docs: ADRs 0009 to 0011, 0054, 0081 to 0083.
- Instance invitations and workspace invitations: create, redeem at `/invite` as a new and as an existing account, revoke, expired.
- Roles owner, admin, member, guest: what each sees and can do in the UI. Project grants, private against workspace-visible projects.
- Instance admin pages: users (disable, force sign-out, set password), workspaces (join, delete, restore, permanent purge under ADR 0082), self-service workspace creation.
- Removing the last owner or last administrator must be refused.
- Audit log viewer, instance and workspace: do the actions above appear, with actor, time and filters working?
- Project archive, restore, delete, undelete and purge.

#### A04 Issue lifecycle (`std`, seeded with `/seed`)
Docs: `docs/02-domain.md`, ADRs 0014, 0016, 0034, 0060, 0074, 0088, 0089, 0092.
- New issue dialog: every field, keyboard only, the project chip, draft kept or dropped on Escape, create several in a row.
- Issue view: edit every property, parent and sub-issues, relations and the blocker mark, checklists, labels, duplicate, move to another project, download as Markdown.
- Templates: create, use, edit, delete.
- Delete to trash, restore, `trash=1` page.
- Concurrent edit: the same issue in two browser contexts, save both; the conflict choice must appear and no edit may vanish silently.
- Keyboard shortcuts and the command palette for every action they list.
- Back and forward navigation, reload on every page, opening an issue link in a new tab.

#### A05 Editor, comments, attachments, activity (`smallfiles`)
Docs: ADRs 0005, 0018, 0064, 0075, 0085, 0094; `packages/editor`.
- Description editor: every mark and block, lists, tables if offered, links, code blocks with a language (ADR 0094), inline code, paste of rich text and of plain Markdown, undo.
- Unsaved text: navigate away, reload, close the issue with text pending.
- Mentions and issue references, including a reference to an issue the reader cannot see (ADR 0064).
- Comments: add, edit, delete, copy link, reply, a lone code fence, very long comment.
- Attachments: upload, preview, download (bytes identical), delete, file over the per-file limit, quota exhaustion, odd file names, zero-byte file, two uploads at once.
- Activity feed and State History (ADR 0093): entries match what was done, in order, with the right times.
- Hostile input everywhere text is accepted: script tags, `javascript:` links, huge strings, emoji, right-to-left text. Nothing may execute and nothing may break the page.

#### A06 Board, lists and saved views (`std`, seeded)
Docs: `docs/05-workflows-views.md`, `docs/28-v2.1.md`, ADRs 0020, 0059, 0061, 0084, 0091, 0096.
- Default board: columns including Canceled (ADR 0096), drag a card between and within columns, the `Move…` dialog, a move that needs a transition choice, a refused move.
- Card properties and card field toggles, board settings, column edits, background image.
- Issues page: All, Active and Backlog modes; grouping, collapse state after reload, sort, display properties, table display; quick add inside a group.
- Backlog: drag and keyboard reorder, Move to board, reorder disabled under a filter.
- Filter bar with every filter kind, combined filters, filters in the URL.
- Saved views: Save as view from Board and from Issues, Only me against Everyone, duplicate, rename, delete, sidebar listing.
- Epics page and an epic's children.
- Workspace pages: My issues, All issues, All projects, Labels.
- Search and `q=` links.
- The 2.0 link forms in acceptance row X02 of `docs/28-v2.1.md`.

#### A07 Workflows, issue types, custom fields, bulk edit (`std`)
Docs: ADRs 0015, 0017, 0036, 0055, 0093.
- Custom fields of every type: create, set on issues, filter and group by them, edit options, the change preview, delete with values present.
- Issue types per project.
- Workflow editor: draft, preview, publish, versions; bind to a project and type; issues in a removed status.
- Open transitions (ADR 0093): on, any status reachable; off, only defined transitions. Conditions, validators and required fields on defined transitions.
- Approvals (ADR 0055): request, approve, reject, the Approvals page, a second user as approver.
- Bulk edit: select many, change status, assignee, labels; partial failures reported per issue.

#### A08 Planning: milestones, schedule, dashboards, recurrence, CSV (`std`, seeded)
Docs: ADRs 0035, 0042, 0049, 0050, 0058.
- Milestones: create, assign issues, release, release notes.
- Schedule in calendar and timeline form, reschedule preview and apply.
- Dashboards: create, add each widget kind, data matches the issue lists.
- Home / My work page.
- Recurring issues: create a rule, pause, resume, catch-up, occurrences list.
- CSV import with preview (good file, wrong headers, bad rows, large file) and CSV export of a view; export then import should round-trip.

#### A09 Notifications and real time (`std`)
Docs: ADRs 0023, 0037, 0056; `e2e/realtime.spec.ts`.
- Two users in two browser contexts: assignment, mention, comment and status change reach the inbox; read, read all, watch and unwatch.
- Notification preferences and per-project rules.
- Live updates: board, list and open issue converge in the second browser without reload.
- Access revoked mid-session: the second browser must lose the data promptly.
- Connection loss: restart the app while both browsers are open; they must reconnect and catch up without duplicates.
- The same user in several tabs.

#### A10 Automation, tokens, plugins, public boards (`public`)
Docs: ADRs 0043, 0044, 0052, 0053; `docs/08-integrations-ai.md`.
- Automations: create each trigger and action kind offered, publish, dry run, run history, retry and cancel, the webhook trigger with a good and a bad secret, export and import.
- Personal API tokens: create, use against the API, scope limits, revoke; the token is shown once.
- Service identities and their tokens.
- Plugins: manifest review screen, refusals (plain HTTP endpoint, private address, outdated `apiVersion`), disable and uninstall. A00 covers the full install.
- Public boards: publish, open signed out, check that only intended fields are visible, rotate the link, unpublish, and confirm the old link is dead.

#### A11 Git, AI assist, agents, MCP (`fakegit`)
Docs: ADRs 0032, 0039 to 0041, 0045 to 0048, 0077 to 0080; INSTALL "GitHub and GitLab", "AI providers", "Agents", "MCP clients"; `e2e/v03.spec.ts`, `v04.spec.ts`.
- Git connection to the fake host, repository linked to a project, issue links, refresh, CI check display, branch creation from an issue.
- Model provider pointing at the fake model, budgets, AI summary and sub-task suggestions on an issue.
- Agent profiles, pipelines and their versions, a run started from an issue, the Agents page, cancel and requeue.
- The MCP endpoint with an API token: list tools, read and create an issue, transition it. Mason intends to drive Schoty from agents, so treat a broken MCP path as Major.

#### A12 Backups, restore, export, resilience (`std`, plus instance for the restore target)
Docs: INSTALL "Backups", "Restore onto a clean installation", "Moving a workspace between servers", "Exporting a workspace"; ADRs 0029 to 0031, 0038.
- Settings › Backups: Back up now, schedule and retention saved, run history.
- CLI: `admin backup create`, `list`, `verify`.
- Restore onto a second, never-set-up instance with the first one's master key, following INSTALL word for word. Compare issues, comments and attachment bytes. A wrong master key must be refused.
- Workspace export (data only) and archive; import the archive into another instance.
- Kill the app container mid-write, restart the database under a running app, and fill a large batch of issues: no corruption, clear errors, recovery without manual steps.
- Read the app, migrate and backup logs of the whole session for errors, panics and anything that looks like a secret.
- Report every place where INSTALL is wrong or unclear; Mason will follow it for production.

#### A13 Production upgrade rehearsal (two instances, API and CLI heavy)
This is the test closest to what Mason will actually do.
- Get the build production runs. Read its version from `https://schoty.latte.cx/api/v2/health` (`nightly-e0593e9` when this plan was written) and pull `ghcr.io/masonbesmer/schoty:nightly-<that sha>`. If the pull fails or the image has no build for this machine's architecture, build that commit from a second worktree with `deploy/Dockerfile`. Call it `OLD_IMAGE`.
- Production's configuration, read-only and only if this machine already has SSH access to lostcoast: record the `schoty` stack's Compose file and environment names, with secret values redacted. Otherwise ask Mason for the Compose file, or record the audit as Not run. Either way, follow up the observation in section 2: no `backup` service and the owner role on the app. Say what that means under ADR 0069 and INSTALL, and whether production is taking backups at all.
- Start an instance from `OLD_IMAGE` with the Compose file of that commit (`git show <sha>:compose.yaml`) and production's known settings from section 2, minus single sign-on and the proxy. Confirm its health endpoint reports the same version production does.
- Fill it through the API as a real install would look: a workspace, several projects, a custom workflow with restricted transitions, a default board left untouched and one edited, issues in every status including canceled ones, comments, attachments, saved views, a second user.
- Take a backup. Run `admin upgrade check` with `IMAGE`. Record the pending migrations; 00064 to 00066 are expected.
- Upgrade in place to `IMAGE`. Check `migrate` exits 0, downtime, and then every piece of data.
- Check what the three migrations promise: status history backfilled (00064), a null time zone for existing users (00065), the Canceled column added to the untouched default board and not to the edited one (00066).
- **Check and report prominently:** ADR 0093 makes `open_transitions` default to true, so a workflow that restricted moves before the upgrade allows any move afterwards until an admin turns the setting off. Confirm whether that is what happens.
- The old image against the upgraded database must refuse to start.
- Roll back by restoring the pre-upgrade backup onto a clean instance of the old image.
- Output a short upgrade runbook for production with the exact steps that worked.

#### A14 Dev instance behind the real proxy (https://schoty-dev.latte.cx, the only agent that uses it)
Needs this machine to reach the home lab LAN; if it cannot, mark the agent Not run.
- HTTPS specifics a localhost instance cannot show: HSTS header, secure cookies, the WebSocket event stream through Traefik staying connected for 30 minutes, client IPs in the audit log (are they real addresses or the proxy's?).
- `/seed` at 12, 36 and 96 issues: completes, data is coherent, repeat runs behave.
- With 96 issues: page load and interaction times on board, list, search and issue view; note anything over about a second.
- A full click-through of every page watching the browser console and network tab for errors and failed requests.

#### A15 Layout, themes, accessibility, keyboard (`std`, seeded)
Docs: `docs/06-web-design.md`, ADRs 0024, 0071, 0084, 0086.
- Every page and dialog at 1280 px and 375 px, in light and dark theme: clipped text, overlap, unreachable controls, horizontal scroll.
- Touch emulation at 375 px: dialogs, popovers, drag alternatives.
- axe WCAG 2.2 AA on every page and open menu, both themes.
- Keyboard only: reach and operate every control, focus returns after dialogs close, Escape closes one layer at a time.
- Browser zoom at 200%.

#### A16 Authorization and isolation sweep (`std`, API only, no browser)
Docs: `docs/03-security.md`, ADRs 0004, 0033, 0065.
- Two workspaces and four users (owner, member, guest, outsider). For every path family in `openapi.yaml`, request the other workspace's resources by ID: read, write, search, export, attachments, events, nested references. Expect 403 or 404 every time.
- Guest and member limits on admin endpoints.
- Missing or wrong `Origin` on cookie-authenticated writes; missing `If-Match`; replayed idempotency keys.
- Revoked sessions and revoked API tokens stop working at once.
- `/api/v1` answers 410 as COMPATIBILITY describes.
- Any hole here is a Blocker.

#### A17 A week of real use (`prodlike`)
No checklist. Play Mason and one collaborator setting up Schoty to track Schoty's own development:
- Setup, a workspace, a `SCHOTY` project, labels, a milestone for the next release.
- Import about fifty issues from a CSV the agent writes, with epics and sub-issues.
- Plan, work issues across the board over a simulated week as two users, comment with code blocks, attach screenshots, link issues, close the milestone and write release notes.
- Record every moment of friction, confusion or surprise, even where nothing is technically broken, marked as Polish unless it blocked the work.

### Waves

Run at most the number of browser agents chosen in 4.1 at once (four by default); A13 and A16 barely use a browser and can ride along.

| Wave | Agents |
|---|---|
| 0 | A00 alone, while the orchestrator smoke-tests the wrapper |
| 1 | A01, A04, A06, A13, A16 |
| 2 | A02, A05, A07, A12 |
| 3 | A03, A08, A09, A14 |
| 4 | A10, A11, A15, A17 |

Wave 1 holds the core flows, so a broken build shows early. If Wave 1 finds that sign-in or issue creation is broken outright, stop, report, and do not spend the remaining waves.

Each agent has a 90-minute budget and reports whatever it has at that point, with the unvisited items marked Not run. Destroy an agent's instance only after its logs are saved to `$RUN/evidence/<id>/server-logs/`.

## 7. Agent brief

Give every agent this, plus its section from the fleet list and its instance card.

> You are testing Schoty, a self-hosted issue tracker, at commit `<SHA8>`, before its owner puts this build into his home lab production instance. Your area is `<area>`. Your own instance is at `<URL>`; nobody else uses it, and you may reset it.
>
> **Method.** Read the listed docs first so you know the intended behaviour. Then drive the real product: a headless Chromium through Playwright for anything a user does in the UI, and the HTTP API (see `packages/api-contract/openapi.yaml`) for anything that is quicker or only possible there. Write your scripts in your scratch directory. Work through your list, then explore: wrong inputs, double clicks, reloads mid-flow, back button, two tabs, a second user. Check the server log (`qa-instance NN logs app`) after anything odd, and once more at the end for errors you did not notice in the UI.
>
> **Before you report a bug,** reproduce it a second time from a clean state, and check the docs and ADRs: a behaviour an ADR chose on purpose is not a bug, though you may report it as a Question if it will surprise the owner. Rule out your own test as the cause.
>
> **Evidence.** For each finding save a screenshot or Playwright trace, the failing request and response where there is one, and the matching server log lines. Redact secrets.
>
> **Rules.** `<the hard rules from section 3>`
>
> **Return** two files in `$RUN/findings/`: `<id>.md` and `<id>.json`, in the format below. Also state plainly what you did not get to.

### Finding format

```
ID:            <agent>-<n>            e.g. A06-3
Title:         one sentence saying what is wrong
Severity:      Blocker | Major | Minor | Polish | Question
Area:          e.g. Board › move card
Build:         <SHA8>, instance flavour
Steps:         numbered, from a fresh instance or a named seed state
Expected:      with the doc, ADR or contract line it comes from
Actual:        what happened, with exact error text
Reproduced:    n of m attempts
Evidence:      file paths under $RUN/evidence/<agent>/
Server log:    the relevant lines, or "nothing logged"
Workaround:    if one exists
Likely cause:  optional, file and line if you looked
Confidence:    high | medium | low
```

### Coverage table

Each agent also returns its list as a table: item, result (Pass, Fail, Blocked, Not run), finding IDs, one-line note. "Pass" means the agent did it and saw the expected result, not that nothing was tried.

### Severity, judged against the goal

| Severity | Meaning for a home lab production install |
|---|---|
| Blocker | Data lost or corrupted. Install, upgrade, backup, restore or sign-in fails. One user can see or change another workspace's data. A core daily action (create, edit, move, comment, search, open an issue) fails with no workaround. |
| Major | A core action fails but has a workaround, or a secondary feature Mason is likely to use is broken (saved views, notifications, API tokens, MCP, Git links, CSV import). |
| Minor | Wrong or awkward in a way that does not stop the work. |
| Polish | Visual or wording issue, friction. |
| Question | Works as designed, but the owner may not expect it. |

### Not bugs

Tell agents not to report these:
- Anything about the iOS app, or web changes the iOS app has not caught up with (`docs/IOS-DEBT.md`).
- Screenshot baseline mismatches on Linux.
- Features an ADR lists as left out: comment reactions, pin and save for later, label rename and delete, Open sub-issues for non-epic parents, the actor in State History.
- No HSTS header on `http://localhost` instances.
- No single sign-on button on QA instances or dev; they are not configured for it.
- Notification email and push not arriving; neither is configured.

## 8. Phase 3: consolidation (orchestrator)

1. Read every findings file. Merge duplicates, keeping all evidence and noting which agents hit it.
2. **Confirm every Blocker and Major yourself,** or with a fresh agent that gets only the steps, on a newly created instance. Mark each Confirmed, Not reproduced, or Environment (caused by the test setup, not the product). Only Confirmed ones count toward the verdict; list the others separately.
3. Check each finding against the docs once more for intended behaviour, and against `docs/STATUS.md` for defects already known.
4. For each agent, compare the coverage table with its section of this plan. Anything Not run or Blocked goes into the report's gap list. If a whole area was missed, run that agent again.
5. Run the integrity check: production's health version equals the preflight record, and the containers and Compose projects that existed on this machine before the run are unchanged.
6. Write the report.

## 9. The report for Mason

Write `$RUN/schoty-release-qa-report-<SHA8>.md`, with `findings.json` (all findings, merged) beside it, and tell Mason the path. Quote the error text, the request and response, and the log lines inline so the report reads on its own, and link each Blocker's screenshots by path.

Structure:

1. **Verdict.** One of: ready, ready once the listed Blockers are fixed, or not ready. Two or three sentences of reasoning. Suggested gate: no Confirmed Blockers; Majors are Mason's call.
2. **What was tested.** Commit, dev deploy pipeline number, date, machine (operating system, architecture), the dependency table from 4.1, number of agents, total run time.
3. **Fix before release.** Confirmed Blockers, most damaging first: title, what the user sees, steps, evidence, likely cause, workaround.
4. **Should fix.** Confirmed Majors, same form.
5. **Upgrade to production.** A13's result: migrations applied, data checks, the open-transitions behaviour, the production backup question, and the step-by-step runbook that worked in rehearsal.
6. **Smaller findings.** Minor, Polish and Question items as a table: ID, area, title, severity.
7. **Baseline suites.** A00's table with exit codes and failing tests.
8. **Coverage.** Area by area: items passed, failed, blocked, not run. Then the gap list with the reason for each gap, including anything skipped for a missing dependency.
9. **Unconfirmed and environment findings.** So nothing an agent saw is dropped silently.
10. **Documentation problems.** Places where INSTALL or other docs were wrong or unclear.
11. **Suggested order of fixes.**
12. **Appendix.** Per-finding detail in the section 7 format, and the evidence index.

## 10. Phase 4: teardown

1. Destroy every `schoty-qa-*` project with its volumes through the wrapper, and remove what the repository's test scripts left behind (they clean up on exit; check anyway). Confirm `docker ps -a` and `docker volume ls` show nothing from the run and everything that was there before it.
2. Remove the worktree (`git worktree remove $RUN/src`). Keep the rest of `$RUN`.
3. Leave the dev instance deployed at the pinned commit. Ask Mason before removing the images the run built or pulled.
4. Say in the final message where the report is and what, if anything, was left running.

## 11. Decisions the plan makes for Mason, and options it leaves open

| Decision | Default in this plan | Alternative |
|---|---|---|
| Image under test | Built locally from the pinned commit, for this machine's architecture | Production runs linux/amd64. On an ARM machine, A13 can repeat the upgrade with `--platform linux/amd64` images under emulation, which is slow but exact. |
| Single sign-on | Tested only against the disposable Authentik in `deploy/oidc-test.sh` | A temporary application in the real Authentik pointing at a QA instance would test the real group claims. It changes shared infrastructure, so it needs Mason's go-ahead. |
| Upgrade rehearsal data | Synthetic data created through the old build | Restoring a real production backup into a QA instance is the strongest test. It needs production's master key and Mason's go-ahead. |
| Fleet size | 18 agents in 5 waves, roughly 7 to 9 hours of wall time at four browser agents | Drop A10, A11 and A15 for a core-only run of about 5 hours |
