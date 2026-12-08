# ADR 0001 — toolchain, license and version pins
Status: accepted (2026-11-29). Evidence: docs/STATUS.md P0-1, P0-2.

## Context
ADR 0000 fixes the stack; versions and identity were open. Installed toolchain recorded in STATUS P0-1.

## Decision
- License Apache-2.0 (docs/12-decisions default). "Schoty" stays a temporary codename; Go module path `schoty`, rename before public release.
- Go 1.27.4; generators pinned as Go `tool` directives in `apps/server/go.mod` (oapi-codegen v2.9.0). sqlc/goose added the same way when used.
- Node 26 / pnpm 11.10.0 via `packageManager`; `saveExact: true`; committed `pnpm-lock.yaml`.
- **TypeScript 5.9.3, not 7.0.2.** typescript-eslint 8.74 peer range is `<6.1.0` and openapi-typescript 7.13 requires `^5.x`. Revisit when both support TS 7.
- Swift tools 6.2 (needed for `.iOS(.v26)`); swift-openapi-generator 1.14.4 in a separate `Generator` package so app builds never resolve it; runtime 1.13.4, urlsession 1.4.0, http-types 1.8.0 pinned `exact`.
- GitHub Actions pinned by commit SHA.
- Developer targets (a Makefile until v1.2; `Taskfile.yml` since ADR 0076) that are not implemented yet exit 1 with the owning task ID; they are never stubbed to succeed.

## Consequences
Upgrades are explicit diffs to these pins. TS 7 benefits deferred.
