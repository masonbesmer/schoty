# Compatibility policy

What Schoty keeps working across versions, and what it does not. Written for v0.8 (docs/21-v0.8.md); ADR 0062 (upgrade paths) holds the details; ADR 0063 holds client tolerance of newer server values (iOS, V8-5). The current release is **v1.2.0** (server, image, web app and iOS app 1.2.0, iOS build 102; v1.2 reworked the web app and added only optional API fields, ADRs 0074 and 0075); earlier releases were `0.x` and the rules below applied to them too unless a release report said otherwise. After 1.0, minor releases (1.x) follow the additive rules below; a breaking API change needs a new major version or the deprecation period below.

## Server upgrades

- **Supported paths.** Any release upgrades directly to any later release, including to v1.2.0: v0.1.0 as renamed on `main` (`3d15abf`), the v0.2 release state (`852bc16`; v0.2 was never tagged), v0.3.0 … v0.9.0, v1.0.0, v1.0.1, v1.1.0, and on. `make test-upgrade-matrix` checks every one of them against the current tree. Installs built from the Atlas-named `v0.1.0` tag run `schoty admin migrate-atlas` once first (INSTALL, "Upgrades").
- **Compose layout from v1.0.** Migrations run in a one-shot `migrate` service and backups in a `backup` service; the `app` service no longer holds the owner role (ADR 0069). An install on the single-`app` layout of v0.9 or earlier moves to it with the usual `docker compose up -d` after updating the checkout; owner-role commands then run in `migrate` (`migrate`, `admin migrate-atlas`) or `backup` (`admin upgrade check`, `admin backup`) instead of `app`. A `compose.override.yaml` that gave `app` the S3 secret, other backup settings or the owner role moves them to `backup` (and database connection settings to `migrate`, `app` and `backup`) before the upgrade (INSTALL, "Upgrades").
- **Refused jumps.** The server refuses to start, changing nothing, on a schema newer than itself, applied migrations it does not know, a gap in applied migrations, a schema older than v0.1.0, or an Atlas-named database. The message names the cause and the next step. `schoty admin upgrade check` reports the same before an upgrade.
- **No downgrades.** Migrations only move forward; an older image refuses an upgraded database. Roll back by restoring the pre-upgrade backup onto a clean installation of the older version (`make test-rollback` exercises this).
- **Migrations that rewrite tables.** A release report names migrations that rewrite large tables or hold long locks (for example v0.8's `00049` on `issues`), so operators can plan the maintenance window.

## Backups and exports

- **Backups** restore into the same or any newer version: restore loads the archive's schema and then applies the newer migrations. They do not restore into an older version. Archives made by the Atlas build restore only with the Atlas image.
- **Organization archives** (`format=archive`, ADR 0038) import only into a server at the same schema version; the response says which version the archive needs. Markdown and CSV exports are for people and other tools, not for import into Schoty (CSV import maps columns explicitly, ADR 0058).
- **Architectures.** Images exist for `linux/amd64` and `linux/arm64`; a backup made on one restores on the other (`make test-restore-cross-arch`).

## HTTP API

- The API lives under `/api/v1`; `packages/api-contract/openapi.yaml` is the contract and generated clients follow it.
- Within `/api/v1`, a release may add endpoints, optional request fields, response fields and **enum values**. Clients must ignore unknown fields and must not fail on an unknown enum value (show it as "unknown" or skip the item). Release notes list new enum values, because older clients that do not follow this rule may break.
- Removing or renaming an endpoint, field or value, changing a type, or making an optional request field required happens only after a deprecation period announced in release notes at least one minor release earlier. No deprecation is pending today.
- Problem `code` values are stable once released; new codes may be added.
- Plugins use their own manifest `apiVersion` (ADR 0053); the realtime event types follow the same additive rule.

## iOS app and server versions

- **iOS N with server N** is the tested combination: today iOS 1.2.0 (build 102) with server 1.2.0.
- **iOS N−1 against server N** is supported for reading and the common actions. Where the newer server returns something the older app cannot decode, the app shows "This server is newer than the app. Update Schoty." for that screen or saved view instead of failing the whole list (from v0.8, task V8-5; v0.6 iOS apps cannot open saved views that use v0.7's `grouping: field`).
- **iOS N against server N−1** is not supported: update the server first. iOS 1.2.0 needs server 1.0.0 or later (v1.1 changed no API, and v1.2 added only optional fields); the app does not detect an older server (it reports only a newer one it cannot read), so with a v0.9 or older server, update the server before installing the app.
- The app targets iOS 26.0 or later.

## Web browsers

The web app is served by the same server version, so it never runs against an older or newer API. Supported browsers: the current and previous major version of Safari, Chrome, Edge and Firefox. Automated browser tests run in Chromium (Playwright); other browsers are checked by hand before a release when the release report says so.

## PostgreSQL

Compose pins PostgreSQL 18 by digest. A new PostgreSQL major is adopted only in a release that says so, with the upgrade done by backup and restore onto a clean installation (`pg_upgrade` in place is not supported). Minor PostgreSQL updates come with Schoty releases as digest changes.

## Defaults that changed

Release notes list changed defaults. Since v0.7 the web default accent is blue, as the API defines it (v0.6 showed green).
