# Schoty pre-production QA: fleet test plan

**For:** an orchestrating coding agent (any vendor or model) with a shell, Docker and the ability to start sub-agents. If your runtime cannot start sub-agents, run the agents in section 6 one after another yourself.
**Applies to:** any version of Schoty: a branch, tag, commit or published image. Nothing in this plan names a specific commit, version, migration or date. Every fact it depends on is discovered in the preflight (section 4).
**Starting state:** every test instance starts from the **seed kit** state (section 5), a fully populated workspace in which every field, dropdown and feature holds fake data. Instances that test install or upgrade start blank on purpose.
**Previous version of this plan:** `qa/archive/schoty-release-qa-plan-2026-12-14.md`.

## 1. Goal

The owner wants to run a build of Schoty (the **target**) in production and use it day to day. The fleet's job is to find the bugs that would make that release rough: anything that loses data, blocks install, upgrade or sign-in, or breaks a flow used every day.

The orchestrator does five things:

1. Check that this machine has what the run needs, and discover the facts about the target (section 4).
2. Pin the run to one commit and one image of the target.
3. Give each agent its own disposable local copy of the app at that commit, seeded with the kit.
4. Run the agents in waves, each on one area of the product, and collect their findings.
5. Confirm the serious findings, merge duplicates, and write one report (section 9).

Agents find and report. Nobody fixes code, opens pull requests, files issues or touches production during this run.

## 2. Inputs

Ask the owner for anything missing before starting. The site profile in section 12 gives the values for the owner's home lab; use it when the owner says "the usual".

| Input | Meaning | If absent |
|---|---|---|
| `TARGET` | Git ref (branch, tag, SHA) or published image tag to test | Head of the repository's integration branch (read it from `AGENTS.md` or the repository's default branch) |
| `CHECKOUT` | Path to a clone of the repository | Find one; clone one if there is none |
| `KIT` | Path to the seed kit | `$CHECKOUT/qa/seed` |
| `PROD_URL` | The production instance the target will replace | Skip the production checks and A13's "build production runs" step; rehearse the upgrade from the previous release tag instead |
| `DEV_URL`, deploy trigger | A shared dev instance behind the real proxy, and how to deploy to it | Skip A14 and the dev deploy; record both as Not run |
| Scope | Full fleet, or a named subset of agents | Full fleet |

## 3. Hard rules

These apply to the orchestrator and to every agent. Put them in every agent brief.

1. **Production is off limits.** Do not write to `PROD_URL` or anything behind it. Reading its health endpoint is allowed, and A13 may read its configuration read-only.
2. **Only touch what the run created.** Every Compose call passes `-p schoty-qa-NN` through the wrapper in section 5, which refuses any other project name. A bare `docker compose down -v` in a checkout acts on the repository's default project name, which may be the owner's own stack. The repository's test scripts (`deploy/*.sh`) set their own disposable project names and are safe to run as they are. Do not stop, remove or prune containers, volumes, networks or images that existed before the run.
3. **The dev instance has one writer.** Only agent A14 signs in to `DEV_URL`. Nobody redeploys it after the preflight; a deploy may wipe its database.
4. **Report, do not fix.** No commits, pushes, pull requests or issues in any tracker, and no edits to the owner's checkout. Agents may read the code to explain a bug.
5. **Respect change freezes.** Read `AGENTS.md`. Anything it freezes (at the time of writing, the iOS app under `apps/ios`) is out of scope: do not build, test or report on it.
6. **No changes to shared infrastructure** (identity provider, reverse proxy, DNS, network, deploy tooling), other than the dev deploy in section 4.
7. **Agents use their own headless Chromium,** never the owner's browser or its profile.
8. **Secrets stay out of reports.** Setup tokens, passwords, API tokens, master keys and cookies are redacted in findings and logs. The seed kit's fixture passwords and fake `test-key-…` values are test values and may appear.
9. **One build.** Every instance runs the pinned commit. If the target ref moves during the run, keep testing the pinned commit and note the newer head in the report.
10. **Install nothing system-wide without asking.** Project-local installs (`pnpm install`, Playwright's browser download, Docker image pulls) are fine.

## 4. Phase 0: dependencies, discovery, pin and dev deploy (orchestrator)

### 4.1 Check local dependencies

Run every check and print one table: tool, found version, needed, verdict. Stop and ask the owner about anything marked Required that is missing; continue without the Optional ones and record which suites that rules out. Read the needed versions from the target, not from this plan: `go.mod`, `package.json` (`engines`, `packageManager`), `Taskfile.yml`, `deploy/Dockerfile`.

| Dependency | Needed for | Level |
|---|---|---|
| Git and `CHECKOUT` | Everything | Required |
| Docker with Compose v2, daemon running, able to build `deploy/Dockerfile` | Every instance | Required |
| Node and pnpm at the versions the target declares | Seed kit, Playwright, web tests | Required |
| Playwright Chromium for the version pinned in `apps/web/package.json` | Every browser agent and `verify.mjs` | Required |
| `curl`, `openssl`, `python3`, `jq`, a POSIX shell (Git Bash on Windows) | Scripts in `deploy/`, the wrapper, the kit | Required |
| Free ports: 18201 to 18240 (instances), 18301 to 18340 (fake Git hosts), plus the ports the `deploy/*.sh` scripts use (read them) | Instances and test scripts | Required; move a script's port with its environment variable if one is taken |
| Disk: 15 GB free | Images, build cache, volumes | Required |
| Network: GitHub, the container registries, the npm registry, the Go module proxy | Builds and pulls | Required |
| `gh`, signed in | Confirming CI for the commit | Optional; otherwise check the commit's status on the forge's website |
| `DEV_URL` and its deploy trigger reachable | Dev deploy and A14 | Optional; without it A14 is Not run |
| Go at the version in `go.mod` | `test-agent`, Go tests outside a container | Optional; the matching `golang:<version>-alpine` image does the same |
| go-task (`task`) | Convenience only | Optional; call the `deploy/*.sh` scripts directly |
| Read access to production's host | A13's configuration read | Optional |
| Credentials for live suites (`test-mcp-client`, `test-github-live`, `test-ollama-live` and any other `*-live` task) | Those suites | Optional |

Also record: operating system and CPU architecture, the CPUs and memory Docker may use (`docker info`), and every Docker container, volume, network and Compose project already on the machine, so the run can leave them alone and the teardown can prove it did.

**Known machine limits** (seen on earlier runs; check whether they apply here):
- Docker Desktop runs out of network address pools at about 25 Compose projects. Keep the number of live instances well under that and destroy each agent's instance as soon as its evidence is saved.
- Many agents at once can exhaust the agent account's usage limit. Stagger the waves; an interrupted agent should resume from its notes, not start over.
- On Windows with `core.autocrlf=true`, a worktree used for builds needs LF line endings (set `core.autocrlf=false` and `core.eol=lf` for it), unless the target has a `.gitattributes` that forces LF for scripts and YAML. Under Git Bash, set `MSYS2_ARG_CONV_EXCL` for any argument that is a container path.

Concurrency: start with four browser agents at a time. With eight or more CPUs for Docker, six is fine.

### 4.2 Discover the facts about the target

Record each in the run directory as `facts.md`; the report quotes it. Do not trust earlier runs or this plan for any of them.

| Fact | How |
|---|---|
| Pinned commit `SHA`, `SHA8` | `git fetch origin`, then `git rev-parse <TARGET>^{commit}`; for an image tag, read its `org.opencontainers.image.revision` label |
| Version string the build reports | `VERSION` build argument used by CI or the release workflow; after the build, `/api/v4/health` |
| CI status of `SHA` | `gh run list --commit <SHA>` or the forge's status page. If a required check failed, stop and tell the owner |
| What CI covers and what it does not | Read `.github/workflows/*` and `Taskfile.yml`: list every `test-*` task and mark which ones CI runs. The rest go to A00 |
| Size of the browser suite | `grep -c "test(" apps/web/e2e/*.spec.ts` (approximate); the last recorded result from `docs/STATUS.md` or `docs/evidence/*/` |
| Configuration rules | `docs/INSTALL.md` and `schoty config check --help`: base URL rules, required secrets, flags such as `SCHOTY_SEED_UI`, `SCHOTY_SEED_STARTER`, `SCHOTY_PUBLIC_BOARDS`, attachment limits. Note any the target renamed or removed; adjust the flavours in section 5 to match |
| Default Compose project name | `name:` in `compose.yaml` |
| Production's version and settings | `PROD_URL/api/v4/health`; settings from the site profile or A13's read |
| Dev instance version | `DEV_URL/api/v4/health` |
| Release specs and ADRs that apply | `docs/NN-vX.Y.md` files and `docs/adr/` entries added between production's version and the target (`git log --diff-filter=A --name-only <prod-sha>..<SHA> -- docs/`). These are the behaviour changes agents must check against |
| Known defects | `docs/STATUS.md`, `docs/IOS-DEBT.md` and any open "known issues" section |

### 4.3 Deploy the target to dev

Only if `DEV_URL` and a deploy trigger are available. Trigger the deploy for `SHA` (see the site profile for how), wait for it to finish (give up after 45 minutes), then check that `DEV_URL/api/v4/health` reports the target's version and that the dev administrator can sign in. If the version differs, stop. If the dev instance is unreachable, say so, carry on with local instances, and record that the dev deploy and A14 were not done.

### 4.4 Prepare the run

1. Create the run directory `RUN=~/schoty-qa/run-<date>-<SHA8>` with `bin/`, `inst/`, `agents/`, `evidence/`, `findings/`.
2. Create a detached worktree so the owner's checkout is untouched: `git worktree add --detach $RUN/src $SHA`, then `pnpm install --frozen-lockfile` in it. Call it `WT`. There must be no `.env` file in it.
3. Copy the seed kit into the worktree so every instance is seeded the same way even if the kit changes mid-run: `mkdir -p $WT/qa && cp -r $KIT $WT/qa/seed && rm -rf $WT/qa/seed/out`. It must sit at `qa/seed` inside a checkout: `verify.mjs` loads Playwright from `../../apps/web/node_modules`.
4. Build the image once: `docker build -f $WT/deploy/Dockerfile --build-arg VERSION=<version>-qa+<SHA8> -t schoty:qa-<SHA8> $WT`. Call it `IMAGE`. If `TARGET` is a published image, pull it instead and record its digest. Say in the report if this machine's architecture differs from production's.
5. Give agents a shared Node toolbox so ad-hoc scripts resolve their imports: in `$RUN`, `npm init -y` and install `@playwright/test` at the version pinned in `WT/apps/web/package.json`, plus `@axe-core/playwright` and `otplib`.
6. Smoke-test the whole chain once with instance `00`: `qa-instance 00 create $IMAGE seeded`, then `node $WT/qa/seed/verify.mjs --url http://localhost:18200 --out $RUN/inst/00/seed`. Read `$RUN/inst/00/seed/summary.md`. Every section the kit could not seed on this version is a gap in the starting state: list them in `facts.md` and tell the agents whose areas they touch. Then `qa-instance 00 destroy`.

## 5. Phase 1: the seeded starting state and one instance per agent

### 5.1 The seed kit

The kit (`$KIT`, normally `qa/seed/` in the owner's checkout) recreates a fully populated instance through the public HTTP API only, so it works on any version that has the API and needs neither the `/seed` page nor a browser. Read `$KIT/README.md` before the run; it is the authority on what the kit creates. In short:

- **People:** the fixture owner plus eight members, one of each workspace role, with mixed project roles, and pending invitations.
- **Configuration:** custom issue types, one custom field of every kind the server supports, workspace and project labels, a published custom workflow with rules and approvals plus a draft one, milestones in every state including released with notes.
- **Issues:** two projects (Atlas Platform, Marketing Site) with every property set on most issues, a five-level hierarchy, every relation kind, attachments, threaded comments with mentions and edits, watchers, approvals, long status histories, trashed issues and an archived project.
- **Views and sharing:** saved views in every scope and grouping, dashboards using every widget kind, a public board.
- **Automation and AI:** templates, recurring rules, automations with run history, service identities, AI providers with fake keys, budgets, agent profiles, pipelines and agent runs, plus an Inbox of notifications for the owner.

Commands:

| Task | Command |
|---|---|
| Seed an instance that is up (set up or not) | `node $KIT/seed.mjs --url http://localhost:<port> --setup-token <token> --out <dir>` |
| Seed an instance whose administrator already exists | add `--owner-email <email> --owner-password-file <file>` (the password is never printed or stored) |
| Check every page renders populated | `node $KIT/verify.mjs --url http://localhost:<port> --out <dir>` |
| Make a fresh seeded instance in one go, outside a fleet run | `$KIT/fresh.sh schoty-<name> <port> <image>`, and `$KIT/destroy.sh schoty-<name>` to remove it |

Seeding takes about 20 seconds per instance; `fresh.sh` takes about 35 seconds end to end (measured on 3.0.1). Outputs in `<dir>`: `accounts.txt` (every fixture account and password), `state.json` (ids of what was created), `summary.md` (per section: created, applied, already existed, unsupported, failed, plus the instance version), and `verify.md` after `verify.mjs`.

Properties agents can rely on:
- Dates are relative to the day of seeding, so "overdue", "due today" and "upcoming" are true on the day of the run.
- A section that the target does not support is recorded and skipped, never fatal. Check `summary.md` before reporting "feature X has no data" as a bug.
- Re-running the kit on a seeded instance does not duplicate objects.
- Some things cannot be seeded on a local stack; the README lists them (for example live agent runs, which go "agent lost" a few minutes after seeding, and anything that needs real third-party credentials). Do not report those gaps as bugs.

If the kit itself fails against the target in a way that looks like a product bug (an endpoint the contract documents returns 500, for example), it is a finding: record it under A00.

### 5.2 Instances

Each agent gets its own Compose project at `http://localhost:182NN`.

| Item | Value for instance `NN` (00 to 40) |
|---|---|
| Compose project | `schoty-qa-NN` |
| Files | `$RUN/inst/NN/{env,secrets/,seed/}` |
| App port | `127.0.0.1:182NN` |
| `SCHOTY_BASE_URL` | `http://localhost:182NN` |
| Fake Git host port (flavour `fakegit` only) | `127.0.0.1:183NN` |
| Image | `IMAGE`, started with `--no-build` |
| Fixture accounts | `$RUN/inst/NN/seed/accounts.txt` |

### 5.3 Flavours

Adjust the settings to the names section 4.2 found in the target's configuration.

| Flavour | Settings | Seeded with the kit | Used by |
|---|---|---|---|
| `seeded` | `SCHOTY_SEED_STARTER=true`, `SCHOTY_SEED_UI=true` | yes | most agents |
| `blank` | as `seeded` | no; the agent runs first-run setup itself | A01, A02 (setup checks only) |
| `prodlike` | production's settings as far as they apply locally (from 4.2): typically `SCHOTY_SEED_STARTER=false`, `SCHOTY_SEED_UI=false` | no | A01, A13, A17 |
| `public` | `seeded` plus `SCHOTY_PUBLIC_BOARDS=true` | yes | A10 |
| `smallfiles` | `seeded` plus `SCHOTY_ATTACHMENT_MAX_BYTES=1048576`, `SCHOTY_ATTACHMENT_QUOTA_BYTES=5242880` | yes (the kit's large attachment will be refused; that is expected) | A05 |
| `fakegit` | `seeded` plus the overlay `deploy/compose.fakegit.yaml`, if the target has it | yes | A11 |

### 5.4 Wrapper (`$RUN/bin/qa-instance`)

Sketch. Bring instance `00` up and down with it once (4.4 step 6) before starting any agent.

```bash
#!/usr/bin/env bash
# qa-instance NN <create IMAGE FLAVOUR [KEY=VALUE...] | seed | token | logs [svc] | exec ... | psql ... | restart [svc] | reset | destroy>
set -euo pipefail
nn="${1:?instance}"; cmd="${2:?command}"; shift 2
[[ "$nn" =~ ^[0-3][0-9]$|^40$ ]] || { echo "instance must be 00-40" >&2; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"; src="$root/src"; kit="$src/qa/seed"; inst="$root/inst/$nn"; proj="schoty-qa-$nn"
files=(-f "$src/compose.yaml"); [ -e "$inst/fakegit" ] && files+=(-f "$src/deploy/compose.fakegit.yaml")
dc() { docker compose -p "$proj" --env-file "$inst/env" "${files[@]}" "$@"; }
token() { dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n 2p; }
seed() { node "$kit/seed.mjs" --url "http://localhost:182$nn" --setup-token "$(token)" --out "$inst/seed"; }
case "$cmd" in
  create)
    image="${1:?image}"; flavour="${2:?flavour}"; shift 2; mkdir -p "$inst"; echo "$flavour" > "$inst/flavour"
    extra=()
    case "$flavour" in
      seeded|blank) extra=(SCHOTY_SEED_STARTER=true SCHOTY_SEED_UI=true) ;;
      prodlike)     extra=(SCHOTY_SEED_STARTER=false SCHOTY_SEED_UI=false) ;;
      public)       extra=(SCHOTY_SEED_STARTER=true SCHOTY_SEED_UI=true SCHOTY_PUBLIC_BOARDS=true) ;;
      smallfiles)   extra=(SCHOTY_SEED_STARTER=true SCHOTY_SEED_UI=true SCHOTY_ATTACHMENT_MAX_BYTES=1048576 SCHOTY_ATTACHMENT_QUOTA_BYTES=5242880) ;;
      fakegit)      extra=(SCHOTY_SEED_STARTER=true SCHOTY_SEED_UI=true); touch "$inst/fakegit"; files+=(-f "$src/deploy/compose.fakegit.yaml") ;;
      *) echo "unknown flavour" >&2; exit 2 ;;
    esac
    "$src/deploy/init-secrets.sh" "$inst/secrets" >/dev/null
    { echo "SCHOTY_IMAGE=$image"; echo "SCHOTY_PORT=127.0.0.1:182$nn"; echo "SCHOTY_BASE_URL=http://localhost:182$nn"
      echo "SCHOTY_SECRETS_DIR=$inst/secrets"; echo "SCHOTY_FAKEGIT_PORT=183$nn"; printf '%s\n' "${extra[@]}" "$@"; } > "$inst/env"
    dc up -d --no-build --wait --wait-timeout 180
    case "$flavour" in blank|prodlike) ;; *) seed ;; esac ;;
  seed)    seed ;;
  token)   token ;;
  logs)    dc logs --no-color --timestamps "$@" ;;
  exec)    dc exec -T "$@" ;;
  psql)    dc exec -T db psql -U schoty_owner -d schoty -v ON_ERROR_STOP=1 "$@" ;;
  restart) dc restart "$@" ;;
  reset)   dc down -v --remove-orphans; dc up -d --no-build --wait --wait-timeout 180
           case "$(cat "$inst/flavour")" in blank|prodlike) ;; *) seed ;; esac ;;
  destroy) dc down -v --remove-orphans; rm -rf "$inst" ;;
  *) echo "unknown command" >&2; exit 2 ;;
esac
```

`reset` returns an instance to its starting state, reseeded. Check the `psql` user name against the target's `compose.yaml` and migrations before relying on it.

Direct database reads through `psql` are for checking what the app stored; agents never write to the database to set up a test, because production data only ever arrives through the app. Agents call Docker only through this wrapper, except A00, which runs the repository's own scripts.

### 5.5 Instance card

Hand each agent a card: agent ID, instance number, URL, flavour, the wrapper path, `WT` path, the fixture accounts file, the seed `summary.md`, its scratch directory `$RUN/agents/<id>/`, and its evidence directory `$RUN/evidence/<id>/`. Seed the instances of a wave in parallel before the wave's agents start.

## 6. The fleet

Each agent is a sub-agent with shell access on this machine, running the most capable model the runtime offers. Each owns one area. The lists below are the minimum; agents are expected to explore beyond them, try wrong inputs, interrupt flows halfway, and follow anything that looks off. An item for a feature the target does not have is Not run with the reason "not in this version", not a failure.

Sources of truth for expected behaviour, all under `WT`: `docs/00-product.md` to `docs/09-operations.md`, the release specs (`docs/NN-vX.Y.md`), the ADRs in `docs/adr/`, `docs/INSTALL.md`, `docs/COMPATIBILITY.md`, `docs/STATUS.md`, and the API contract `packages/api-contract/openapi.yaml`. The Playwright specs in `apps/web/e2e/` (with `helpers.ts`) show working selectors and flows. ADR numbers below are pointers; find the current ones by searching `docs/adr/` for the topic, since numbering and content change between versions.

### Wave 0 (runs alone)

**A00 Baseline suites.** Runs the automated checks CI does not run (from the list in 4.2), from `WT`, one at a time, using `task <name>` where go-task is installed and the script otherwise. Typically:
- The Playwright suite: `PLAYWRIGHT_ARGS=--ignore-snapshots ./deploy/test-client-auth.sh browser`. Screenshot baselines are platform specific, hence the flag. Report every failure with its trace, and re-run failures once to separate flaky from broken.
- `test-plugin`, `test-oidc`, `test-upgrade` (and `test-upgrade-matrix`, `test-rollback` if present), `test-agent`, and `test-restore` if CI does not run it.
- The live suites whose credentials the check in 4.1 found. The rest are Not run, with the reason recorded.
- Also: any seed-kit failure from 4.4 step 6 that looks like a product bug.

A00 reports a pass/fail table with exit codes. A failing baseline does not stop the fleet; it tells the later agents where to look harder.

### Waves 1 to 4 (one local instance each)

#### A01 Fresh install, setup and sign-in (`blank` and `prodlike`)
Docs: INSTALL top section, `docs/03-security.md`, ADRs on setup, sessions and passwords.
- `/setup` with a wrong, reused and expired token; weak password; second setup attempt after success.
- First run with no workspace and no project: is the empty state usable, and can the administrator create the first workspace and project from the UI alone?
- Sign in, sign out, wrong password, repeated failures (rate limit and its message), deep link that survives sign-in.
- Account page: change password, list and revoke sessions, sign out other devices.
- Password reset issued by an administrator and redeemed at `/reset`; expired and reused tokens.
- Re-authentication prompts before sensitive actions.
- `health`, `ready`, `/metrics` with and without the token, `schoty config check` output, security headers, cookie flags.
- Restart the app and the database (`qa-instance NN restart`) while signed in: session, data and readiness afterwards.

#### A02 Two-step verification, passkeys, account preferences (`seeded`)
Docs: ADRs on TOTP, passkeys, workspace two-factor requirement, display time zone; `e2e/totp.spec.ts`.
- Enrol TOTP (generate codes with `otplib`), confirm, sign in with a code, wrong and replayed codes, recovery codes, disable.
- Workspace two-factor requirement: a seeded member without it, and the path to comply.
- Administrator resets a user's second factor.
- Passkeys with Chromium's virtual authenticator (CDP `WebAuthn.addVirtualAuthenticator`): register, sign in, rename, delete, sign in with a deleted one.
- Preferences: theme, accent colour, display time zone. Set a zone far from UTC and check every timestamp surface the docs list, including date-only fields (the seeded start and due dates) that must not shift a day.

#### A03 Administration, members and roles (`seeded`)
Docs: ADRs on roles, invitations, instance administration, workspace deletion.
- Instance and workspace invitations: create, redeem at `/invite` as a new and as an existing account, revoke, expired. The seeded pending invitations are a starting point.
- Roles owner, admin, member, guest: sign in as each seeded person (`accounts.txt`) and record what each sees and can do. Project grants, private against workspace-visible projects.
- Instance admin pages: users (disable, force sign-out, set password), workspaces (join, delete, restore, permanent purge), self-service workspace creation.
- Removing the last owner or last administrator must be refused.
- Audit log viewer, instance and workspace: do the actions above appear, with actor, time and filters working?
- Project archive (the seeded archived project), restore, delete, undelete and purge.

#### A04 Issue lifecycle (`seeded`)
Docs: `docs/02-domain.md`, ADRs on issues, hierarchy, relations, checklists, templates, trash.
- New issue dialog: every field, keyboard only, the project chip, draft kept or dropped on Escape, create several in a row.
- Issue view: edit every property on the seeded issue that has every field set, parent and sub-issues (the five-level hierarchy), relations and the blocker mark, checklists, labels, duplicate, move to another project, download as Markdown.
- Templates: use the seeded ones, create, edit, delete.
- Trash: restore the seeded trashed issues, delete more, the trash page.
- Concurrent edit: the same issue in two browser contexts, save both; the conflict choice must appear and no edit may vanish silently.
- Keyboard shortcuts and the command palette for every action they list.
- Back and forward navigation, reload on every page, opening an issue link in a new tab.

#### A05 Editor, comments, attachments, activity (`smallfiles`)
Docs: ADRs on the editor, mentions, references, attachments, code blocks, state history; `packages/editor`.
- Description editor: every mark and block, lists, tables, links, code blocks with a language, math if offered, inline code, paste of rich text and of plain Markdown, undo. Compare with the seeded rich descriptions.
- Unsaved text: navigate away, reload, close the issue with text pending.
- Mentions and issue references, including a reference to an issue the reader cannot see (sign in as the seeded guest).
- Comments: add, edit, delete, copy link, reply, a lone code fence, very long comment.
- Attachments: upload, preview, download (bytes identical), delete, file over the per-file limit, quota exhaustion, odd file names, zero-byte file, two uploads at once.
- Activity feed and state history: entries match what was done, in order, with the right times.
- Hostile input everywhere text is accepted: script tags, `javascript:` links, huge strings, emoji, right-to-left text. Nothing may execute and nothing may break the page.

#### A06 Board, lists and saved views (`seeded`)
Docs: `docs/05-workflows-views.md`, the latest release spec's view and link sections, ADRs on boards, backlog, views.
- Default board and the seeded custom boards: drag a card between and within columns, the `Move…` dialog, a move that needs a transition choice, a move the seeded workflow refuses.
- Card properties and card field toggles, board settings, column edits, background image.
- Issues page: every mode; grouping by every option (including custom fields), collapse state after reload, sort, display properties, table display; quick add inside a group.
- Backlog: drag and keyboard reorder, Move to board, reorder disabled under a filter.
- Filter bar with every filter kind, combined filters, filters in the URL.
- Saved views: the seeded ones (personal, project, workspace, shared by another user), Save as view, Only me against Everyone, duplicate, rename, delete, sidebar listing. Calendar and timeline displays.
- Epics page and an epic's children.
- Workspace pages: My issues, All issues, All projects, Labels.
- Search and `q=` links; any compatibility link forms the release specs promise.

#### A07 Workflows, issue types, custom fields, bulk edit (`seeded`)
Docs: ADRs on workflows, transitions, custom fields, approvals.
- Custom fields of every kind (seeded): set on issues, filter and group by them, edit options, the change preview, delete with values present.
- Issue types per project, including the seeded custom types.
- Workflow editor: the seeded draft and published workflows; draft, preview, publish, versions; bind to a project and type; issues in a removed status.
- Transitions: open versus defined transitions as the target implements them; conditions, validators and required fields on defined transitions.
- Approvals: the seeded pending approvals, request, approve, reject, the Approvals page, a seeded second user as approver.
- Bulk edit: select many, change status, assignee, labels; partial failures reported per issue.

#### A08 Planning: milestones, schedule, dashboards, recurrence, CSV (`seeded`)
Docs: ADRs on milestones, schedule, dashboards, recurrence, CSV.
- Milestones: the seeded open, overdue, released and closed ones; create, assign issues, release, release notes.
- Schedule in calendar and timeline form, reschedule preview and apply.
- Dashboards: the seeded ones use every widget kind; check each widget's numbers against the issue lists; create one.
- Home / My work page: does it reflect the seeded overdue, today and upcoming work?
- Recurring issues: the seeded rules (one paused); create, pause, resume, catch-up, occurrences list.
- CSV import with preview (good file, wrong headers, bad rows, large file) and CSV export of a view; export then import should round-trip.

#### A09 Notifications and real time (`seeded`)
Docs: ADRs on notifications, inbox, real-time events; `e2e/realtime.spec.ts`.
- The seeded Inbox (read and unread, every kind): read, read all, filters.
- Two seeded users in two browser contexts: assignment, mention, comment and status change reach the inbox; watch and unwatch.
- Notification preferences and per-project rules.
- Live updates: board, list and open issue converge in the second browser without reload.
- Access revoked mid-session: the second browser must lose the data promptly.
- Connection loss: restart the app while both browsers are open; they must reconnect and catch up without duplicates.
- The same user in several tabs.

#### A10 Automation, tokens, plugins, public boards (`public`)
Docs: ADRs on automations, API tokens, service identities, plugins, public boards; `docs/08-integrations-ai.md`.
- Automations: the seeded ones (published, disabled, draft, with run history); create each trigger and action kind offered, publish, dry run, retry and cancel, the webhook trigger with a good and a bad secret, export and import.
- Personal API tokens: the seeded ones, create, use against the API, scope limits, revoke; the token is shown once.
- Service identities and their tokens.
- Plugins: the seeded installs; manifest review screen, refusals (plain HTTP endpoint, private address, outdated `apiVersion`), disable and uninstall. A00 covers the full install.
- Public boards: the seeded board, open signed out, check that only intended fields are visible, rotate the link, unpublish, and confirm the old link is dead.

#### A11 Git, AI assist, agents, MCP (`fakegit`)
Docs: ADRs on Git integration, AI providers, agents, pipelines, MCP; INSTALL sections on Git hosts, AI providers, agents and MCP clients; the agent e2e specs.
- Git connection to the fake host, repository linked to a project, issue links, refresh, CI check display, branch creation from an issue. (The kit cannot seed Git; this agent does.)
- Model provider pointing at the fake model, budgets, AI summary and sub-task suggestions on an issue.
- Agent profiles and pipelines (seeded) and their versions, a run started from an issue, the Agents page, cancel and requeue. Expect the seeded runs to show "agent lost"; start fresh ones.
- The MCP endpoint with an API token: list tools, read and create an issue, transition it. The owner intends to drive Schoty from agents, so treat a broken MCP path as Major.

#### A12 Backups, restore, export, resilience (`seeded`, plus a `blank` instance as restore target)
Docs: INSTALL sections on backups, restore, moving and exporting a workspace; ADRs on backup and export.
- Settings › Backups: Back up now, schedule and retention saved, run history.
- CLI: `admin backup create`, `list`, `verify`.
- Restore the seeded instance onto a second, never-set-up instance with the first one's master key, following INSTALL word for word. Compare issues, comments, custom field values and attachment bytes. A wrong master key must be refused.
- Workspace export (data only) and archive; import the archive into another instance.
- Kill the app container mid-write, restart the database under a running app, and fill a large batch of issues: no corruption, clear errors, recovery without manual steps.
- Read the app, migrate and backup logs of the whole session for errors, panics and anything that looks like a secret.
- Report every place where INSTALL is wrong or unclear; the owner will follow it for production.

#### A13 Production upgrade rehearsal (two instances, API and CLI heavy)
This is the test closest to what the owner will do. Without `PROD_URL`, rehearse from the previous release tag.
- Get the build production runs: read its version from `PROD_URL/api/v4/health` and pull the matching published image. If the pull fails or there is no build for this machine's architecture, build that commit from a second worktree with `deploy/Dockerfile`. Call it `OLD_IMAGE`.
- Production's configuration, read-only and only with existing access: record the stack's Compose file and environment variable names, with secret values redacted. Check it against INSTALL for the target: required services (for example a backup worker), database roles, and settings the target renamed or removed. Say whether production is taking backups at all.
- Start an instance from `OLD_IMAGE` with the Compose file of that commit (`git show <old-sha>:compose.yaml`) and production's settings, minus single sign-on and the proxy. Confirm its health endpoint reports production's version.
- Fill it the way a real install looks. Run the seed kit against it: it records what the old version cannot take. Add anything production has that the kit does not (single sign-on users excepted).
- Take a backup. Run `admin upgrade check` with `IMAGE` and record the pending migrations.
- Upgrade in place to `IMAGE`. Check `migrate` exits 0, downtime, and then every piece of data, comparing against `state.json` from the kit.
- For each pending migration and each release spec or ADR between the two versions (4.2), state what it promises for existing data and check it. **Report prominently** any change that silently alters existing behaviour, data or permissions after the upgrade (a default flipping, a column added to existing boards, a restriction lifted), with what an administrator must do afterwards.
- The old image against the upgraded database must refuse to start.
- Roll back by restoring the pre-upgrade backup onto a clean instance of the old image.
- Output a short upgrade runbook for production with the exact steps that worked.

#### A14 Dev instance behind the real proxy (`DEV_URL`, the only agent that uses it)
Needs `DEV_URL`; otherwise Not run.
- HTTPS specifics a localhost instance cannot show: HSTS header, secure cookies, the event stream through the proxy staying connected for 30 minutes, client IPs in the audit log (real addresses or the proxy's?).
- Seed it with the kit if it is empty (`--url $DEV_URL --owner-email <dev admin> --owner-password-file <file>`, run where the site profile says the password lives); record the summary.
- With the seeded data: page load and interaction times on board, list, search and issue view; note anything over about a second.
- A full click-through of every page watching the browser console and network tab for errors and failed requests.

#### A15 Layout, themes, accessibility, keyboard (`seeded`)
Docs: `docs/06-web-design.md`, ADRs on design and accessibility.
- Every page and dialog at 1280 px and 375 px, in light and dark theme: clipped text, overlap, unreachable controls, horizontal scroll. The seeded data is deliberately dense (long names, multi-line custom fields, many labels and assignees); use it.
- Touch emulation at 375 px: dialogs, popovers, drag alternatives.
- axe WCAG 2.2 AA on every page and open menu, both themes.
- Keyboard only: reach and operate every control, focus returns after dialogs close, Escape closes one layer at a time.
- Browser zoom at 200%.

#### A16 Authorization and isolation sweep (`seeded`, API only, no browser)
Docs: `docs/03-security.md`, ADRs on authorization and API compatibility.
- Use the seeded roles, plus a second workspace and an outsider the agent creates. For every path family in `openapi.yaml`, request the other workspace's resources by ID (the ids are in `state.json`): read, write, search, export, attachments, events, nested references. Expect 403 or 404 every time.
- Guest and member limits on admin endpoints and on every seeded object kind.
- Missing or wrong `Origin` on cookie-authenticated writes; missing `If-Match`; replayed idempotency keys.
- Revoked sessions, revoked API tokens and disabled service identities stop working at once.
- Retired API versions answer as `docs/COMPATIBILITY.md` describes.
- Any hole here is a Blocker.

#### A17 A week of real use (`prodlike`)
No checklist, and deliberately not seeded. Play the owner and one collaborator setting up Schoty to track Schoty's own development:
- Setup, a workspace, a `SCHOTY` project, labels, a milestone for the next release.
- Import about fifty issues from a CSV the agent writes, with epics and sub-issues.
- Plan and work issues across the board over a simulated week as two users, comment with code blocks, attach screenshots, link issues, close the milestone and write release notes.
- Record every moment of friction, confusion or surprise, even where nothing is technically broken, marked as Polish unless it blocked the work.

### Waves

Run at most the number of browser agents chosen in 4.1 at once; A13 and A16 barely use a browser and can ride along.

| Wave | Agents |
|---|---|
| 0 | A00 alone, while the orchestrator smoke-tests the wrapper and the kit |
| 1 | A01, A04, A06, A13, A16 |
| 2 | A02, A05, A07, A12 |
| 3 | A03, A08, A09, A14 |
| 4 | A10, A11, A15, A17 |

Wave 1 holds the core flows, so a broken build shows early. If Wave 1 finds that sign-in or issue creation is broken outright, stop, report, and do not spend the remaining waves. For a subset run, keep the wave order and drop the agents not in scope.

Each agent has a 90-minute budget and reports whatever it has at that point, with the unvisited items marked Not run. Destroy an agent's instance only after its logs are saved to `$RUN/evidence/<id>/server-logs/`.

## 7. Agent brief

Give every agent this, plus its section from the fleet list and its instance card.

> You are testing Schoty, a self-hosted issue tracker, at commit `<SHA8>` (version `<version>`), before its owner puts this build into production. Your area is `<area>`. Your own instance is at `<URL>`; nobody else uses it, and you may reset it, which reseeds it.
>
> **Starting state.** Unless your flavour is `blank` or `prodlike`, the instance is seeded by the seed kit: every field, dropdown and feature holds fake data. The fixture accounts are in `<accounts file>`, the ids of everything seeded are in `<state.json>`, and `<summary.md>` lists what the kit could not seed on this version. Use the seeded data before creating your own, and do not report a gap the summary already explains.
>
> **Method.** Read the listed docs first so you know the intended behaviour; where this brief and the docs disagree, the docs of this commit win. Then drive the real product: a headless Chromium through Playwright for anything a user does in the UI, and the HTTP API (`packages/api-contract/openapi.yaml`) for anything that is quicker or only possible there. Write your scripts in your scratch directory. Work through your list, then explore: wrong inputs, double clicks, reloads mid-flow, back button, two tabs, a second user. Check the server log (`qa-instance NN logs app`) after anything odd, and once more at the end for errors you did not notice in the UI.
>
> **Before you report a bug,** reproduce it a second time from a clean state (`qa-instance NN reset`), and check the docs and ADRs: a behaviour an ADR chose on purpose is not a bug, though you may report it as a Question if it will surprise the owner. Rule out your own test and the seed data as the cause.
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
Steps:         numbered, from a fresh seeded instance or a named state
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

| Severity | Meaning for the owner's production install |
|---|---|
| Blocker | Data lost or corrupted. Install, upgrade, backup, restore or sign-in fails. One user can see or change another workspace's data. A core daily action (create, edit, move, comment, search, open an issue) fails with no workaround. |
| Major | A core action fails but has a workaround, or a secondary feature the owner is likely to use is broken (saved views, notifications, API tokens, MCP, Git links, CSV import). |
| Minor | Wrong or awkward in a way that does not stop the work. |
| Polish | Visual or wording issue, friction. |
| Question | Works as designed, but the owner may not expect it. |

### Not bugs

Tell agents not to report these:
- Anything under a change freeze in `AGENTS.md`, and web changes a frozen client has not caught up with (`docs/IOS-DEBT.md` or its successor).
- Screenshot baseline mismatches on another platform.
- Features an ADR or `docs/STATUS.md` lists as deliberately left out.
- Seed-kit gaps listed in `$KIT/README.md` or the instance's `summary.md`.
- No HSTS header on `http://localhost` instances.
- No single sign-on button on QA instances or dev unless they are configured for it.
- Notification email and push not arriving, unless configured.

## 8. Phase 3: consolidation (orchestrator)

1. Read every findings file. Merge duplicates, keeping all evidence and noting which agents hit it.
2. **Confirm every Blocker and Major yourself,** or with a fresh agent that gets only the steps, on a newly created seeded instance. Mark each Confirmed, Not reproduced, or Environment (caused by the test setup or the seed data, not the product). Only Confirmed ones count toward the verdict; list the others separately.
3. Check each finding against the docs once more for intended behaviour, and against `docs/STATUS.md` for defects already known.
4. For each agent, compare the coverage table with its section of this plan. Anything Not run or Blocked goes into the report's gap list. If a whole area was missed, run that agent again.
5. Run the integrity check: production's health version equals the preflight record, and the containers, volumes, networks and Compose projects that existed on this machine before the run are unchanged.
6. Write the report.

## 9. The report for the owner

Write `$RUN/schoty-release-qa-report-<SHA8>.md`, with `findings.json` (all findings, merged) beside it, and tell the owner the path. Quote the error text, the request and response, and the log lines inline so the report reads on its own, and link each Blocker's screenshots by path.

Structure:

1. **Verdict.** One of: ready, ready once the listed Blockers are fixed, or not ready. Two or three sentences of reasoning. Suggested gate: no Confirmed Blockers; Majors are the owner's call.
2. **What was tested.** Commit and version, image digest, dev deploy reference, date, machine (operating system, architecture), the dependency table from 4.1, `facts.md`, the seed summary from instance `00`, number of agents, total run time.
3. **Fix before release.** Confirmed Blockers, most damaging first: title, what the user sees, steps, evidence, likely cause, workaround.
4. **Should fix.** Confirmed Majors, same form.
5. **Upgrade to production.** A13's result: from and to versions, migrations applied, data checks, behaviour changes an administrator must act on, the production backup question, and the step-by-step runbook that worked in rehearsal.
6. **Smaller findings.** Minor, Polish and Question items as a table: ID, area, title, severity.
7. **Baseline suites.** A00's table with exit codes and failing tests.
8. **Coverage.** Area by area: items passed, failed, blocked, not run. Then the gap list with the reason for each gap, including anything skipped for a missing dependency, a feature not in this version, or a seed-kit gap.
9. **Unconfirmed and environment findings.** So nothing an agent saw is dropped silently.
10. **Documentation problems.** Places where INSTALL or other docs were wrong or unclear.
11. **Suggested order of fixes.**
12. **Appendix.** Per-finding detail in the section 7 format, and the evidence index.

## 10. Phase 4: teardown

1. Destroy every `schoty-qa-*` project with its volumes through the wrapper, and remove what the repository's test scripts left behind (they clean up on exit; check anyway). Confirm `docker ps -a`, `docker volume ls` and `docker network ls` show nothing from the run and everything that was there before it.
2. Remove the worktree (`git worktree remove $RUN/src`). Keep the rest of `$RUN`, including each instance's `seed/` folder. Copy `$WT/qa/seed` to `$RUN/kit` first if you want to keep the exact kit used.
3. Leave the dev instance deployed at the pinned commit. Ask the owner before removing the images the run built or pulled.
4. Say in the final message where the report is and what, if anything, was left running.

## 11. Decisions the plan makes, and options it leaves open

| Decision | Default in this plan | Alternative |
|---|---|---|
| Starting state | The seed kit, run fresh on each instance through the API | A database snapshot restored into each instance is faster but ages (relative dates go stale) and only fits versions at or after the snapshot's. Use only for repeated runs on the same day and version. |
| Image under test | Built locally from the pinned commit for this machine's architecture | Pull the published image; on an architecture that differs from production's, A13 can repeat the upgrade with emulated production-architecture images, which is slow but exact. |
| Single sign-on | Tested only against the disposable identity provider in `deploy/oidc-test.sh` | A temporary application in the real identity provider pointing at a QA instance tests the real group claims. It changes shared infrastructure, so it needs the owner's go-ahead. |
| Upgrade rehearsal data | The seed kit run against the old build | Restoring a real production backup into a QA instance is the strongest test. It needs production's master key and the owner's go-ahead. |
| Fleet size | 18 agents in 5 waves, roughly 7 to 9 hours of wall time at four browser agents | Drop A10, A11 and A15 for a core-only run of about 5 hours. |

## 12. Site profile: the owner's home lab

Values for section 2 when the owner says "the usual". Re-check them in the preflight; they change.

| Input | Value |
|---|---|
| Repository | `masonbesmer/schoty` on GitHub; integration branch `develop` |
| `PROD_URL` | https://kanban.latte.cx (the only public name). Komodo stack `schoty` on host lostcoast. Uses Authentik single sign-on. |
| `DEV_URL` | https://kanban-dev.latte.cx (LAN only). Komodo stack `schoty-dev`. Every deploy wipes its data and recreates the dev administrator `dev-admin@latte.cx`, whose password file stays on lostcoast. |
| Dev deploy trigger | The Jenkins job `schoty-dev-deploy` (parameters `PR` or `BRANCH`, and `SEED`), which runs `deploy/dev/deploy-dev.sh` and `deploy/dev/seed-dev.sh` from `develop` (ADR 0087). Without a Jenkins login on this machine, ask the owner to run the job. Until 2027-01-01 this was a Woodpecker pipeline. |
| Seeding dev without its password on this machine | Copy the kit to lostcoast and run it there in the Playwright container with `--network host` and the password file mounted: `node seed.mjs --url https://kanban-dev.latte.cx --owner-email dev-admin@latte.cx --owner-password-file /pw --out /out`. The password never leaves lostcoast. |
| Shared infrastructure not to touch | Authentik, Traefik, UniFi, Cloudflare, Komodo (apart from the dev deploy). Never add public DNS for the dev or legacy hosts. |
| Production access for A13 | Read-only, through the owner's existing SSH or remote-shell access to lostcoast, if this machine has it. |
