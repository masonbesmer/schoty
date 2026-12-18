# Compatibility policy

What Schoty keeps working across versions, and what it does not. Written for v0.8 (docs/21-v0.8.md); ADR 0062 (upgrade paths) holds the details; ADR 0063 holds client tolerance of newer server values (iOS, V8-5). The current release is **v3.0.1** (server, image and web app 3.0.0; the iOS app stays 2.0.0, build 200, under the iOS freeze). v2.0 broke compatibility on purpose ("Schoty 2.0" below, ADR 0083); v3.0 tightens some `/api/v2` behaviour without a deprecation period ("Schoty 3.0" below). Earlier releases were `0.x` and `1.x`, and the rules below applied to them too unless a release report said otherwise. Minor releases (2.x) follow the additive rules below again; a breaking API change needs a new major version or the deprecation period below.

## Schoty 3.0

v3.0.0 is the first release after v2.0.0; v2.1.0 was prepared but never tagged, and its web changes ship in 3.0 (ADRs 0084–0131).

v3.0.1 changes no server, API, schema, web or iOS behavior. It adds signed `schoty-agent` release archives (ADR 0132; INSTALL "Agent adapter", "Installing") and `schoty-agent version`, and upgrades from 3.0.0 by replacing the image (no migrations).

- **API path unchanged.** The API stays under `/api/v2`, and plugin manifest `apiVersion` 2 is unchanged. Most changes since 2.0 are additive (new operations, optional fields, event types, problem codes).
- **Tightenings without a deprecation period.** These can break an API client written against 2.0, which is why this release is a major version: `PUT …/publications/{publication}` requires `active` (422 `invalid_publication`); `PATCH /me/passkeys/{passkey}` refuses a missing, blank or over-100-character name (422) instead of clearing or cutting it; `PUT /me/password` names its error field `newPassword`; passwords of only white space or invisible characters are refused (422, field code `blank`); an administrator's own `DELETE /admin/users/{user}/two-factor` and `PUT /admin/users/{user}/password` need a second-factor session when the account has a factor (403 `second_factor_required`); `POST /admin/invites` for an address with an open invitation is 409 `invite_exists`; disabling a workspace's only active owner is 409 `last_owner`; milestone names (migration 00072) and custom field names (00086, 409 `field_name_taken`) are unique in any letter case, and the migrations rename existing duplicates to "name (2)"; while the database is unreachable a signed-in request gets 503 `service_unavailable` with `Retry-After` instead of 401; undeleting a project emits `project.undeleted` (was `project.restored`, which now means only unarchiving). docs/IOS-DEBT.md lists every server change since 2.0 with its ADR.
- **Defaults.** New default boards show a Canceled column (ADR 0096); the CSV `description` column is plain text (ADR 0118).
- **iOS app.** No iOS 3.0 build: the iOS app is frozen (AGENTS.md). iOS 2.0.0 (200) works against a 3.0 server with the 2.0 layout; docs/IOS-DEBT.md records what it lacks and how each change shows in it.
- **Upgrade path.** v2.0.0 upgrades directly to 3.0.0 by the usual procedure (INSTALL, "Upgrades"; checked in the v3.0 release report), and older releases follow "Server upgrades" below; 2.0.0 → 3.0.0 runs migrations `00064`–`00096` in one `migrate` run. Take a verified backup first: the migrations only move forward, and rolling back means restoring it onto a clean 2.0 installation. Carry `SCHOTY_OIDC_*` over as INSTALL says.
- **Web links.** 2.0 web links keep working: `tab=backlog` opens Issues in Backlog mode, and `filter=`, `sort=`, `columns=`, `epic=`, `issue=`, `trash=1` and `csv=1` keep their meaning. An Issues link without `group=` opens grouped by status; `group=none` is the 2.0 flat list.

## Schoty 2.0

v2.0 renames organizations to workspaces in every layer, removes teams and moves the API to `/api/v2` (ADR 0083, docs/27-v2.0.md). There was no deprecation period: the policy below is broken on purpose for this one release.

- **API.** The API lives under `/api/v2` only, and every path, schema, field, parameter, operation ID, problem code and enum value that named an organization now names a workspace (`/orgs/{org}/...` → `/workspaces/{workspace}/...`, `orgId` → `workspaceId`, `organization` visibility → `workspace`). Every other request under `/api/v1` answers `410 Gone` with problem code `api_version_removed` ("This server serves /api/v2 only; /api/v1 was removed in Schoty 2.0. Update the app or client."; until 3.0.1 it read "This server runs Schoty 2. Update the app or client."). Two `/api/v1` URLs keep working, because senders store them outside Schoty: the Git connection webhook `/api/v1/orgs/{workspace}/git/connections/{connection}/webhook` and the automation webhook `/api/v1/orgs/{workspace}/automations/{rule}/webhook`. Settings show only the `/api/v2` URLs.
- **Events and audit.** Realtime, webhook, outbox and audit types `organization.*` are now `workspace.*`, and the resource type `organization` is `workspace`; the upgrade rewrites stored audit rows, so filters work across it. `team.*` events are gone; stored `team.*` audit rows stay as history.
- **Teams removed.** Teams, team membership, team leads, owning teams, team grants and the `team` saved-view scope are gone, with their routes (now 404), fields and events. Project access comes from the workspace role, a direct grant, or `workspace` visibility. The upgrade gives every member who is not a guest, and whose access to a project came through a team, a direct grant with exactly the effective role they had under 1.x, or raises their existing direct grant to it (each audited as `project.grant_created` with `"reason": "adr-0083"`). Access from the workspace role or `workspace` visibility needs no grant. Nobody gains or loses access; guests and plugin identities are unchanged. `team` views become `personal` views of their owner. Only workspace owners and admins create projects, and the creator gets a manager grant.
- **Plugins.** Manifest `apiVersion` 2 is required (`{workspace}` link templates, `workspaceId` in webhook payloads). The upgrade disables installed `apiVersion` 1 plugins and their service identities; enabling one answers 409 `plugin_outdated`. Uninstall it and install the plugin's `apiVersion` 2 manifest, which issues a new token and secret.
- **API clients and agent adapters** must move to `/api/v2` and the new names before they work again. Update `schoty-agent` together with the server, and rename `orgId` to `workspaceId` in its config file (the old key is refused at start); `selfHosted.organization`, the Claude organization, keeps its name.
- **iOS.** iOS 2.0 needs server 2.0, and iOS 1.x does not work against server 2.0 (its requests get the 410 message above): iOS N−1 against server N is not supported for this one release. iOS 2.0 moves accounts saved under `/api/v1` addresses to `/api/v2` the first time it reads them, keeping the sign-in. iOS 2.0 against a 1.x server is not supported either; the app does not detect an older server, so update the server first, then the app. iOS 2.0 goes to TestFlight before or with the server image.
- **OIDC sign-in.** The redirect URI is now `<SCHOTY_BASE_URL>/api/v2/auth/oidc/callback`; the 1.x URI under `/api/v1` answers 410. Change it in the identity provider when you upgrade, or single sign-on fails.
- **Web.** Links with `?org=` still open; new links use `?workspace=`.
- **Upgrade notice.** Instance administrators, workspace owners and admins, and former team leads see a "Schoty 2.0" banner in the web and iOS apps until they dismiss it or 30 days pass.
- **Upgrade path.** Every 1.x release (v1.0.0, v1.0.1, v1.1.0, v1.2.0), and every earlier release listed below, upgrades directly to 2.0.0 by the usual procedure (INSTALL, "Upgrades"): take a verified backup, then `docker compose up -d` with the 2.0 image. The four 2.0 migrations (`00060`–`00063`) run in one `migrate` run. Each runs in its own transaction: a failing one changes nothing of its own, and `migrate` stops there. `00060` renames most of the schema, recreates every row-level security policy and rewrites audit action names, and `00062` rewrites `project_grants` and drops the team tables, so plan a maintenance window: the app is down while `migrate` runs. `task test-upgrade-matrix` checks all 14 sources against 2.0.
- **Rolling back** means restoring the pre-upgrade backup onto a clean 1.x installation; the 2.0 migrations only move forward.
- **Backups.** A backup made by any 1.x (or earlier) release restores into 2.0, which then applies the 2.0 migrations (the upgrade matrix restores each source's backup into a clean 2.0 install). A 2.0 backup does not restore into 1.x. Workspace archives (`format=archive`) still import only at the same schema version, so a 1.x organization archive does not import into 2.0: restore the instance backup instead, or import the archive into the matching 1.x release and upgrade.

## Server upgrades

- **Supported paths.** Any release upgrades directly to any later release, including to v2.0.0: v0.1.0 as renamed on `main` (`3d15abf`), the v0.2 release state (`852bc16`; v0.2 was never tagged), v0.3.0 … v0.9.0, v1.0.0, v1.0.1, v1.1.0, v1.2.0, and on. `task test-upgrade-matrix` checks every one of them against the current tree. Installs built from the Atlas-named `v0.1.0` tag run `schoty admin migrate-atlas` once first (INSTALL, "Upgrades").
- **Compose layout from v1.0.** Migrations run in a one-shot `migrate` service and backups in a `backup` service; the `app` service no longer holds the owner role (ADR 0069). An install on the single-`app` layout of v0.9 or earlier moves to it with the usual `docker compose up -d` after updating the checkout; owner-role commands then run in `migrate` (`migrate`, `admin migrate-atlas`) or `backup` (`admin upgrade check`, `admin backup`) instead of `app`. A `compose.override.yaml` that gave `app` the S3 secret, other backup settings or the owner role moves them to `backup` (and database connection settings to `migrate`, `app` and `backup`) before the upgrade (INSTALL, "Upgrades").
- **Refused jumps.** The server refuses to start, changing nothing, on a schema newer than itself, applied migrations it does not know, a gap in applied migrations, a schema older than v0.1.0, or an Atlas-named database. The message names the cause and the next step. `schoty admin upgrade check` reports the same before an upgrade.
- **No downgrades.** Migrations only move forward; an older image refuses an upgraded database. Roll back by restoring the pre-upgrade backup onto a clean installation of the older version (`task test-rollback` exercises this).
- **Migrations that rewrite tables.** A release report names migrations that rewrite large tables or hold long locks (for example v0.8's `00049` on `issues`), so operators can plan the maintenance window.

## Backups and exports

- **Backups** restore into the same or any newer version: restore loads the archive's schema and then applies the newer migrations. They do not restore into an older version. Archives made by the Atlas build restore only with the Atlas image.
- **Workspace archives** (`format=archive`, ADR 0038) import only into a server at the same schema version; the response says which version the archive needs. Markdown and CSV exports are for people and other tools, not for import into Schoty (CSV import maps columns explicitly, ADR 0058).
- **Architectures.** Images exist for `linux/amd64` and `linux/arm64`; a backup made on one restores on the other (`task test-restore-cross-arch`).

## HTTP API

- The API lives under `/api/v2` (from 2.0; `/api/v1` answers 410 except the two webhook URLs above); `packages/api-contract/openapi.yaml` is the contract and generated clients follow it.
- Within `/api/v2`, a release may add endpoints, optional request fields, response fields and **enum values**. Clients must ignore unknown fields and must not fail on an unknown enum value (show it as "unknown" or skip the item). Release notes list new enum values, because older clients that do not follow this rule may break.
- Removing or renaming an endpoint, field or value, changing a type, or making an optional request field required happens only after a deprecation period announced in release notes at least one minor release earlier. No deprecation is pending today. Schoty 2.0 removed `/api/v1` without one, as a major release (ADR 0083), and Schoty 3.0 tightened some `/api/v2` requests without one, also as a major release ("Schoty 3.0").
- Problem `code` values are stable once released; new codes may be added.
- Plugins use their own manifest `apiVersion` (ADR 0053; `2` from Schoty 2.0, ADR 0083); the realtime event types follow the same additive rule.

## iOS app and server versions

- **iOS N with server N** is the tested combination: today iOS 2.0.0 (build 200) with server 2.0.0. iOS 2.0.0 also works against server 3.0.0 ("Schoty 3.0").
- **iOS N−1 against server N** is supported for reading (except iOS 1.x against server 2.0, see "Schoty 2.0") and the common actions. Where the newer server returns something the older app cannot decode, the app shows "This server is newer than the app. Update Schoty." for that screen or saved view instead of failing the whole list (from v0.8, task V8-5; v0.6 iOS apps cannot open saved views that use v0.7's `grouping: field`).
- **iOS N against server N−1** is not supported: update the server first. iOS 2.0.0 needs server 2.0.0; the app does not detect an older server (it reports only a newer one it cannot read), so with a 1.x or older server, update the server before installing the app.
- The app targets iOS 26.0 or later.

## Web browsers

The web app is served by the same server version, so it never runs against an older or newer API. Supported browsers: the current and previous major version of Safari, Chrome, Edge and Firefox. Automated browser tests run in Chromium (Playwright); other browsers are checked by hand before a release when the release report says so.

## PostgreSQL

Compose pins PostgreSQL 18 by digest. A new PostgreSQL major is adopted only in a release that says so, with the upgrade done by backup and restore onto a clean installation (`pg_upgrade` in place is not supported). Minor PostgreSQL updates come with Schoty releases as digest changes.

## Defaults that changed

Release notes list changed defaults. Since v0.7 the web default accent is blue, as the API defines it (v0.6 showed green).
