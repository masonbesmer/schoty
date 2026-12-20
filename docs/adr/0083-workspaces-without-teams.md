# ADR 0083 — Workspaces without teams, and a fixed set of project views

- Status — Accepted
- Date — 2026-12-10

## Context

The product says Organization > team > project > issue (docs/00-product.md). Every project needs an owning team, so a person who creates an organization (ADR 0081) cannot create a project until they find Settings → Teams and make a team. The form's Owning team list is empty, and the browser refuses to submit it without saying why. Teams also add a role (team lead), a saved-view scope and two of the four ways a person gets into a project. For the self-hosted, small-group use Schoty serves, that structure costs more than it gives.

A project also has no fixed layout. Its tabs are Issues, Boards and Milestones, and a new project has no board until someone builds a saved view. "Backlog" is listed as out of scope, and epics are just an issue type with no view of their own.

The operator asked to rename organizations to workspaces everywhere, drop teams, and give every project a kanban board, a backlog and epics. The operator also chose to do it all in one release and to break compatibility on purpose: there is no deprecation period, and a banner after the upgrade tells the people affected instead.

## Decision

All of this ships in one release, **Schoty 2.0.0**: server, image, web app and iOS app. It breaks the API, so it is a major version.

### Organization becomes workspace, everywhere

The rename covers the code and the contract as well as the product.

- **API.**
  - The contract moves to `/api/v2`, and every path goes from `/orgs/{org}/...` to `/workspaces/{workspace}/...`.
  - Each schema, field, parameter, operation ID, problem code and enum value that names an organization is renamed. Examples: `Organization` → `Workspace`, `orgId` → `workspaceId`, `listOrganizations` → `listWorkspaces`, `/admin/orgs` → `/admin/workspaces`.
  - Every request under `/api/v1` answers `410 Gone` with problem code `api_version_removed` and the detail "This server runs Schoty 2. Update the app or client.", so old clients fail with a clear message instead of 404s.
  - Two `/api/v1` paths keep working: the Git connection and automation webhooks (`/api/v1/orgs/{workspace}/git/connections/{connection}/webhook` and `/api/v1/orgs/{workspace}/automations/{rule}/webhook`). Git providers and other senders store these URLs outside Schoty, so a 410 would make their deliveries fail silently. Settings show only the `/api/v2` URLs.
- **Events and audit.**
  - Realtime, webhook, outbox and audit types go from `organization.*` to `workspace.*`, and the resource type from `organization` to `workspace`.
  - The migration rewrites stored audit rows to match, so filters work across the upgrade.
  - `team.*` audit rows stay as history. They point at rows that no longer exist.
- **Database.** One migration:
  - renames `organizations` → `workspaces`, `org_memberships` → `workspace_memberships`, `org_invites` → `workspace_invites` and every other table named after organizations;
  - renames every `org_id` column to `workspace_id`, with matching constraints and indexes;
  - renames the row-level security setting from `schoty.org_id` to `schoty.workspace_id` and recreates every policy and function that reads it.

  Renaming a table or column does not rewrite it. Each one takes a short exclusive lock.
- **Code and SDKs.**
  - Go packages, types and functions change: for example `db.ScopeOrg` → `db.ScopeWorkspace`, `access.Organization` → `access.Workspace`, `tenancy.CreateOrganization` → `CreateWorkspace`.
  - So do sqlc queries, the web app's `?workspace=` URL parameter (links with `?org=` still open), the iOS models and views, and the generated Go, TypeScript and Swift clients.
  - The CLI's `--org` flags become `--workspace`.
- **Plugins.**
  - Manifest `apiVersion` 2 is required. Link templates use `{workspace}` instead of `{org}`, and webhook payloads carry `workspaceId`.
  - The upgrade disables installed plugins with `apiVersion` 1, along with their service identities. Enabling one again is refused with 409 `plugin_outdated`. A workspace admin uninstalls it and installs the plugin's `apiVersion` 2 manifest, which issues a new token and secret.
- **Archives and backups.**
  - Workspace archives use the new names. They already import only at the same schema version (ADR 0038).
  - Instance backups from 1.x restore into 2.0 by applying the migrations, as today.
- **Text people see.** The web and iOS apps, emails, problem `detail` messages, docs and release notes all say workspace.
- First-time setup creates a workspace named "Workspace" and a starter project, and no team.

### Teams are removed

Project access then comes from three sources only:

1. The person's workspace role: owners and admins manage every project, as today.
2. A direct user grant on the project: manager, contributor, viewer or guest-commenter.
3. Project visibility `workspace` (today `organization`), shown as "Everyone in the workspace". It gives members viewer access.

`access.Project.EffectiveRole` loses `OwningTeamRole` and `TeamGrants`. The guest and `GrantsOnly` rules do not change.

- **Creating a project.** Workspace owners and admins create projects. There is no `owningTeamId`. The creator gets a direct manager grant, so a later demotion from admin does not lock them out of their own project. The create form asks for name, key and visibility, and visibility defaults to private.
- **The 2.0 migration converts team access and drops teams.** Before dropping anything, it gives every workspace member who is not a guest a direct grant with exactly the role they had through 1.x access rules:
  - their direct grant, where they have one: in 1.x it decides alone, even when it is lower than their team access;
  - otherwise the highest of manager (they lead the owning team), contributor (they are a member of the owning team) and the role of each team grant on a team they belong to.

  Nobody loses access and nobody gains any. Each new grant is audited as `project.grant_created`, with the system as the actor and `"reason": "adr-0083"`. Guests are skipped, because team access never applied to them.

  It then drops `teams`, `team_memberships`, `projects.owning_team_id`, `project_grants.team_id` and `saved_views.team_id`, along with the team endpoints, fields, the `team` saved-view scope and the `team.*` realtime events.
- **Saved views with scope `team`** become `personal` views of their owner. Access gets narrower, never wider.

### Upgrade notice

The upgrade shows a temporary banner to the people who need to act on it.

- **Who sees it.** The 2.0 migration fills a new table, `upgrade_notices (id, user_id, key, created_at, dismissed_at)`, with one row per active person who is any of:
  - an instance administrator;
  - an owner or admin of any workspace;
  - the lead of any team. Leads are captured before the teams are dropped.
- **API.**
  - `GET /api/v2/me/notices` returns the person's notices that are not dismissed and not older than 30 days.
  - `POST /api/v2/me/notices/{notice}/dismiss` hides one for good.

  These are session-only, so API tokens cannot use them.
- **Banner.** The web and iOS apps show it above the content until it is dismissed or 30 days pass. It says:
  - organizations are now workspaces;
  - teams are gone, and team access became direct project grants, with a link to Settings → Projects;
  - API clients, plugins and agent adapters must move to `/api/v2`, and plugins must be enabled again after review;
  - a link to the 2.0 release notes.

  Former team leads see the same text.
- The `key` (`workspaces-2.0`) lets a later release add its own notice through the same table and endpoints.

### Every project has the same views

The project navigation becomes **Board · Backlog · Epics · Issues · Milestones**, and Board opens first.

- **Board.**
  - Every project has a default kanban board: a project-scoped saved view with one column per status in the `todo`, `active` and `done` categories of the project's default workflow. The default workflow is the one bound to the project's Task type (else its first active type). Every active type's statuses in those categories map to the column of the same status, else to the first column of the same category; binding a type to another workflow maps that type again.
  - The server creates it in the same transaction as the project. The 2.0 migration adds one to every project that has no project-scoped board; where a project already has project-scoped boards, the oldest becomes its default board.
  - People can rename it, change its columns or add more boards. The default board cannot be deleted while it is the project's only board, and it stays a project-scoped board. Deleting it while other boards exist makes the oldest other project-scoped board the default.
- **Backlog.**
  - A ranked list of the project's live issues whose status is in the `backlog` category. It is built from the existing filter (`statusCategory in [backlog]`) and the existing rank.
  - People drag issues to reorder them. "Move to board" applies the transition into the default board's first column that maps a `todo` status of the issue's type, using the same rules as a drag between columns (docs/05-workflows-views.md). The issue lands after the column's ranked cards. The backlog's order is stored with the default board, so it starts over if that board is deleted.
  - Because the default board has no `backlog` columns, an issue is either in the backlog or on the board, never both.
- **Epics.**
  - A list of the project's issues of type Epic, each with its count of done and total direct children.
  - Opening an epic shows its children grouped by status category.
  - The board and the backlog get an Epic filter, meaning the issue's ancestor of type Epic.
  - For the counts, the issue list response gains an optional field, `childCounts { total, done }`, filled only when the request asks for it. `total` counts live direct children; `done` counts those in the `done` category, so a canceled child counts toward `total` only.
- docs/00-product.md moves "backlog" from out of scope into scope. Sprints, story points and velocity are not part of this decision.

## Consequences

- **This breaks the compatibility policy on purpose, once.** docs/COMPATIBILITY.md gets a 2.0 section:
  - `/api/v1` is gone, with no deprecation period.
  - iOS 1.x does not work against server 2.0 (iOS N−1 is not supported for this one release). The 410 message tells people to update.
  - iOS 2.0 needs server 2.0.
  - Plugins and agent adapters must be updated before they are enabled again.
  - The usual rules apply again from 2.0 on.
- **Release order.**
  - iOS 2.0 goes to TestFlight before or with the server image, so people can update the moment their server does.
  - The release notes lead with the break and the steps to take.
- **Upgrades only move forward**, as today. `task test-upgrade-matrix` must pass from every 1.x release to 2.0, including the team-to-grant conversion and the notice rows. Rolling back means restoring the pre-upgrade backup onto 1.x.
- **The migration is large.** It renames most of the schema, recreates every row-level security policy, rewrites `project_grants` and audit action names, and drops tables. The release report flags it so operators plan a maintenance window. It runs in one transaction, so a failure changes nothing.
- **Projects can be created in a new workspace with no other setup**, which fixes the empty Owning team list.
- **The access rules lose a concept.** Every grant is a person on a project, so "who can see this project" is one list.
- **Bulk access through teams goes away.** A workspace with many people per project shares through "Everyone in the workspace" or grants people one by one. If that turns out too slow, the fix is a bulk-grant action, not bringing teams back.
- **These documents change with the work:**
  - all spec docs from 00 to 09, for the vocabulary;
  - docs/02-domain.md: tables;
  - docs/03-security.md: no team lead, no owning-team rights;
  - docs/04-api-events.md: routes and events;
  - docs/05-workflows-views.md: view scopes, Backlog, Epics;
  - docs/06-web-design.md: first run, navigation, admin, banner;
  - docs/COMPATIBILITY.md, INSTALL, SUPPORT, PRIVACY and APP-STORE.

  Earlier ADRs keep their wording as history.
- **This partly supersedes earlier ADRs.**
  - ADR 0053: manifest `apiVersion` 2, `{workspace}` links, and `GrantsOnly` no longer needs to exclude team access.
  - ADR 0081: its organization endpoints now live under `/workspaces`.

## Amendment (3.1.0, QA finding A01-4)

The `/api/v1` 410 detail named "Schoty 2", which was wrong once 3.0 shipped. It now reads "This server serves /api/v2 only; /api/v1 was removed in Schoty 2.0. Update the app or client.", true for every later version. The code `api_version_removed` and the status are unchanged.
