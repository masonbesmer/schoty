# ADR 0090 — A /seed page for demo data, off by default

- Status — Accepted; ADR 0181 changes what a run makes and how it ends
- Date — 2026-12-13

## Context

Every deploy of the operator's dev instance starts from an empty database (ADR 0087), and `SCHOTY_SEED_STARTER` only adds an empty Workspace and Starter project. Trying a change on dev (the Huly-style views of ADRs 0086–0089, checked on a phone) first needs issues with parents, relations, labels, dates, comments and a spread of statuses, made by hand each time. On 2026-12-13 the operator asked for a "seed UI" at `/seed` that only appears when `SCHOTY_SEED_UI=true` (default false), enabled in the dev environment.

AGENTS.md forbids production mock data and hidden shortcuts around workflow validation and authorization; fixtures belong in tests or an explicit demo mode.

## Decision

1. **Setting.** `SCHOTY_SEED_UI` (`true` or `false`, default `false`; `schoty config check` shows `seed_ui`). Compose passes it to the app; `.env.example` and INSTALL ("Demo data") describe it as for dev and demo instances only.
2. **The page is not found unless the setting is on.** The server answers `/seed` with 404 (problem `not_found`) while it is off, before the web app is served; `GET /instance` reports `seedUiEnabled` (an optional field, like `publicBoardsEnabled`) so the web app shows "Page not found" too.
3. **No new write path.** The page runs in the browser and creates everything through the existing public API as the signed-in user: a project, labels, milestones, issues, transitions, relations and comments. Every authorization, workflow, version (If-Match) and idempotency rule applies, and the audit log records the user. The server gains no seed endpoint and no bypass. Creating a project needs a recent sign-in, so the page asks for the password when the server says so (`/auth/reauthenticate`).
4. **What it makes.** For a chosen workspace (only those the user owns or administers) a new project (name and key; the next free key when taken), eight labels, two milestones and 12, 36 or 96 issues from a deterministic plan (`seed.ts`, unit tested): epics as parents when the project has the epic type, the other types over every priority, statuses reached through the workflow's own transitions in every category, start and due dates, some relations and comments. A refused step is logged and skipped; Stop ends the run between steps. Nothing is ever deleted.

## Consequences

- The contract gains `Instance.seedUiEnabled`; the Go server and TypeScript SDK are regenerated. The Swift SDK is not (iOS freeze; the iOS app ignores the field), recorded in docs/IOS-DEBT.md.
- With the setting on, any signed-in user who may create projects in a workspace can fill it with demo data; that is the same power they already have through the API. Leave it off in production.
- The dev stack sets `SCHOTY_SEED_UI=true` (Komodo stack `schoty-dev`, outside this repository).
