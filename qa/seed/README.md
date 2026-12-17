# Schoty seed kit

Recreates a fully populated Schoty instance through the HTTP API (`/api/v2`), from an empty instance, with one command.
No browser and no `/seed` page needed (`SCHOTY_SEED_UI=false` works). Node 22+ built-ins only; Playwright is used by
`verify.mjs` alone.

## Recreate

```sh
qa/seed/fresh.sh schoty-seedkit 18350 schoty-ux:local    # new compose project, setup, seed (~35 s)
node qa/seed/verify.mjs --url http://localhost:18350      # optional page check
qa/seed/destroy.sh schoty-seedkit                         # containers, volumes, network and out dir
```

`fresh.sh <name> <port> <image>`: the name must start with `schoty-`, and the image is required: the newest local
`schoty*` image is not a safe guess. It starts the repo `compose.yaml` with `SCHOTY_SEED_UI=false`,
`SCHOTY_SEED_STARTER=true` and `SCHOTY_PUBLIC_BOARDS=true`, waits for health, gets a setup token from
`schoty admin setup-token`, runs `seed.mjs` and prints the URL, the accounts file and the wall time. It writes a
`fresh.marker`; `destroy.sh` only removes `schoty-*` projects that have one.

On an existing instance:

```sh
node qa/seed/seed.mjs --url http://localhost:<port> [--setup-token <t>] [--out <dir>] [--only s1,s5] [--skip s13]
node qa/seed/seed.mjs --url https://dev.example --owner-email dev-admin@example --owner-password-file ~/.dev-admin-pw [--workspace <name>]
```

- `--setup-token`: performs first-run setup (owner `owner@example.test` / `owner keyboard fixture only`) when the
  instance has none yet; ignored once set up.
- `--owner-email`, `--owner-password-file`: an owner that already exists with other credentials. The password is
  read from the file and never printed, logged or written to the out dir. Without the fixture workspace the owner's
  first workspace is used, or `--workspace <name>`. `verify.mjs` takes the same options.
- `--api <base>`: API origin when it differs from the URL (default: the URL, with `localhost` reached on 127.0.0.1).
- Sections: `base s1 … s13` (see below). `inventory.mjs --url …` prints the counts table on its own (read-only).

## Outputs (`--out`, default `qa/seed/out/<host>-<port>/`)

`state.json` (ids and done steps), `sessions/` (session cookies), `accounts.txt`, `failures.log`, `summary.md`
(section table: created / applied / skipped existing / skipped unsupported / failed, the Schoty version from
`/api/v2/health`, and an inventory), `verify.md` and `shots/` from verify. One out dir per instance, so several
instances can be seeded in parallel. `state.json` holds the fake agents' service-token secrets for that instance.

## What it creates

| section | content |
|---|---|
| base | port of `runSeed` (`apps/web/src/seed.ts`): Atlas Platform (ATL, 96 issues: 8 epics, every type/priority/status category), Marketing Site (MKT, 12), 8 project labels each, Release 1.0/1.1 milestones, 16+2 relations, ~70 comments, start/due dates incl. overdue |
| s1 | 8 people (owner, admins, members, guest; one second owner) with project grants (manager/contributor/viewer/guest-commenter), 2 pending workspace invites, 1 instance invite, `accounts.txt` |
| s2 | 6 workspace + 9 project labels, issue types Incident/Spike/Design, 13 custom fields (every kind, one inactive) bound to all types, "Engineering flow" workflow (9 statuses, approval / role / no-blocker rules) bound to ATL bug/story/spike and MKT story, a draft workflow |
| s3 | 8 more milestones (past, current, future, closed) |
| s4 | assignees, labels, custom-field values, milestones and dates on the base issues |
| s5 | ~23 ATL showcase issues: epic > story > bug > task hierarchy, a bug with every field, rich description (table, code, math, mentions, task list), every relation kind, 6 attachments, threaded/edited/deleted comments, watchers, approvals, an issue walked to Done, 3 issues in review, one per custom type, mentions/assignments for the owner |
| s6 | 6 templates, 4 recurrences (catch-up history, one paused), 6 automations (enabled, disabled, draft) and issues that fire them, 6 MKT showcase issues, 4 trashed issues, archived LEGACY project (3 issues) |
| s7 | 14 views (boards with column mappings and backgrounds, swimlanes, lists, personal, custom-field filters/grouping, background image, one owned by Ava), 4 dashboards with every widget kind, public boards on, 2 publications (one revoked) |
| s8 | 4 service identities (one disabled) with tokens and grants, 4 model providers with fake `test-key-…` keys, 5 budgets, 3 agent profiles, 4 pipelines, 8 agent runs (succeeded, failed, running, waiting for start approval, ready, stage question, canceled, plan approval) |
| s9 | 3 API tokens, preferences, notification preferences and per-project rules, status-change notifications, ~half the inbox read, 2 plugins pinged, backup schedule and a backup run |
| s10 | Beta 0.9 and Spring campaign released with notes |
| s11 | a daily recurrence whose first issue appears ~3 minutes after the run |
| s12 | children for every childless epic; showcase issues under "Checkout reliability" |
| s13 | a 2.4 MB PNG attachment |

Totals on a fresh instance: 9 members (+ service identities), ATL 125 issues (+1 from s11 a few minutes later),
MKT 18, ~85 owner notifications, 8 agent runs, 4 dashboards, 18 views. Dates are relative to the day the kit runs.

## Version tolerance and re-runs

Every step runs inside a guard: a 404/405/501 (endpoint or method missing on an older or newer Schoty) is recorded
as "unsupported", any other error (e.g. a 422 schema mismatch) as "failed"; both go to `failures.log` and the run
continues. A section that breaks outside a step is recorded and the next section runs. Only bootstrap failures
(instance unreachable, owner cannot sign in, no workspace) exit non-zero (1; usage errors 2).

Re-running is safe. Objects are found by name/title (projects by key) before anything is created; steps are
recorded in `state.json`; comments, relations, attachments, agent runs and the backup run are checked on the server
first. Proven on a fresh instance: a second run with the same out dir and a third with an empty out dir both created
nothing (identical per-issue fingerprints and inventory). Settings PUTs (preferences, notification rules, backup
settings) are re-applied and counted as "applied". What a re-run may add: s4 enriches base issues that lost their
assignees and field values; s9 marks unread notifications read when its out dir has not done so yet. With a fresh out
dir on an already seeded instance, issues found by title are "adopted" (no status moves, approvals or description
rewrites) and agent runs are skipped (the service-token secrets live only in the first out dir).

## Known gaps (cannot be seeded locally)

- Teams, user avatars, label colours and an estimate field: the API has none.
- Git integration: the server checks the token against GitHub/GitLab, so a fake token is rejected
  (`git_credential_rejected`); Settings > GitHub stays empty.
- Agent runs that are claimed but not finished go "agent lost" (state `unknown`) once the lease expires (~3 min):
  nothing keeps heartbeating.
- AI summaries/subtasks are not triggered (they would call the fake providers).
- Passkeys and TOTP are skipped (need an authenticator).

## Why not a database snapshot

A `pg_dump` restores only onto the same schema version, and its dates are frozen: "overdue", "due today" and
"this sprint" drift the day after, recurrences fire catch-up storms, and sessions/tokens/master-key-encrypted
secrets are bound to the original instance. The kit replays through the public API, so it runs on any version
that still has the endpoints, every permission and workflow rule applies, and dates are always relative to today.
