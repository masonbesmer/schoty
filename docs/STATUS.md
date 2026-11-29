# Implementation status

Current state: Phase 0 in progress. Specification committed; toolchain inventoried. No product code built yet.

| Gate | State | Evidence |
|---|---|---|
| G0 compatibility | In progress | P0-1 done |
| G1 infrastructure and identity | Not started | — |
| G2 issue domain | Not started | — |
| G3 web | Not started | — |
| G4 native iOS | Not started | — |
| G5 MVP | Not started | — |

For every task add: ID, date, agent, commit, commands + exit codes, tests, ADR changes, blockers, next task. Keep secrets and identifying device information out of this file.

## Task log

### P0-1 — environment inventory (2026-11-29, lead agent)
Commands: `sw_vers`, `go version`, `node --version`, `pnpm --version`, `docker version`/`docker info`, `docker buildx ls`, `xcodebuild -version`, `xcodebuild -showsdks`, `xcrun simctl list runtimes|devices`, `xcrun devicectl list devices`, `security find-identity -v -p codesigning` (count only). All exit 0 except Docker daemon initially not running (started Docker Desktop, then exit 0).

| Tool | Installed |
|---|---|
| Host | macOS 27.3, Apple Silicon arm64, 24 GB RAM |
| Git | 2.54.0 |
| Go | 1.27.4 darwin/arm64 |
| Node / pnpm / corepack | 26.13.1 / 11.10.0 / 0.36.0 |
| Docker / Compose / Buildx | 29.9.3 (linux/aarch64 VM, 10 CPU, ~8 GB) / v5.7.1 / v0.38.1; buildx platforms include linux/amd64 + linux/arm64 (emulated amd64) |
| Xcode | 27.2 (27B52), Swift 6.4.2 |
| iOS SDK | iphoneos27.2, iphonesimulator27.2 (≥ 27.1 required for Duo arrangements: satisfied) |
| Simulator runtimes | iOS 27.0, 27.1, 27.2, 27.2 (iPhone19,4 Duo-specific) |
| Simulators | iPhone 17/17e/18 Pro/18 Pro Max, iPhone Duo (multiple runtimes) |
| XcodeGen | 2.49.0 |
| Physical device | 1 × iPhone Duo (iPhone19,4), iOS 27.3, paired, wired, Developer Mode enabled |
| Code signing | Valid signing identities present in keychain (count only recorded); 1 provisioning profile installed. Team/bundle not recorded. |
| GitHub CLI | gh 2.106.0 (no auth check performed; no remote access authorized) |
| Network | proxy.golang.org and registry.npmjs.org reachable (dev-time dependency fetch only) |

Missing (to be installed as pinned project tools, not system prerequisites): `psql` (use container), `sqlc`, `goose`, `oapi-codegen` (pinned via Go `tool` directives), `mkcert` (LAN TLS POC).

Not yet available / blockers recorded:
- iOS 26.0 simulator runtime **not installed** → iOS 26 fallback cannot be run on simulator; deployment target 26.0 can still be compiled. Affects M14 "iOS 26 fallback". Safe next action: operator installs iOS 26 runtime via Xcode > Settings > Components.
- Physical Duo install/run requires operator authorization (instructions forbid signing/installing on personal hardware without explicit authorization). Affects M15 / P0-4 device evidence.
- No GitHub App / test repository credentials provided. Affects P0-8 live test, M13.
- No trusted LAN hostname/certificate configured. Affects P0-5, M02 passkeys on device.

Next: P0-2 monorepo skeleton.

### P0-2 — monorepo, Makefile, CI, license (2026-11-29, lead agent)
- Layout per docs/01-architecture.md; Apache-2.0 LICENSE; ADR 0001 pins (TypeScript 5.9.3, not 7.0, for tool compatibility).
- `Makefile` targets implemented: bootstrap, generate, check-generated, lint, test-unit, test-contract, test-ios, build, verify. Not yet implemented and **exit 1 with owning task**: test-integration (P0-7/P1-1), test-e2e (P3-2), compose-smoke (P1-1), test-restore (P5-3). So `make verify` currently fails by design.
- `.github/workflows/ci.yml` (Linux backend/web + macOS Swift) with SHA-pinned actions. **Not executed**: no remote/push authorized.
- Commands run: `make lint test-unit test-contract build` → exit 0; `make check-generated` → exit 0.

### P0-3 — OpenAPI contract + generated clients (2026-11-29, lead agent)
- `packages/api-contract/openapi.yaml` (3.1.0): health, list/get/patch issue; uuid, date, date-time, nullable, cursor page, Problem, ETag/If-Match, recursive rich-text nodes.
- Generated and committed: Go (oapi-codegen v2.9.0 strict chi server), TS (openapi-typescript 7.13.0 + openapi-fetch), Swift (swift-openapi-generator 1.14.4).
- Shared fixtures round-trip in all three: `go test ./internal/api` ok; `pnpm --filter @atlas/sdk test` 2/2; `swift test` 2/2.
- Findings → ADR 0002: Swift omits nil (PATCH null uses wrapper object); swift-openapi-runtime percent-encodes header values (fixed by hand-written `EntityTagHeaderMiddleware`, generated code untouched).

### P0-4 — Xcode project and Duo adaptive proof (2026-11-29, lead agent)
- `apps/ios/project.yml` → committed `Atlas.xcodeproj` (targets Atlas, AtlasTests, AtlasUITests; iOS 26.0 deployment; bundle prefix/team via git-ignored `Config/Signing.local.xcconfig`). Regeneration byte-identical.
- Debug-only ATS `NSAllowsLocalNetworking`; Release requires TLS; app rejects plain HTTP to non-loopback hosts.
- `make test-ios` → exit 0: regen diff clean, unsigned device build, simulator build, AtlasTests (Swift Testing: 3 tests, 9 cases) + AtlasUITests (2 XCUITests) pass on iPhone Duo simulator (iOS 27.2).
- Posture proof on Duo simulator with public SDK APIs (ADR 0003): closed → single; open → side-by-side at division region; partial 100° → side-by-side (vertical hinge) / stacked (rotated, horizontal hinge); draft kept across all. `UIHinge.angle` observed in radians. Screenshots: docs/evidence/p0-4/.
- Blocked: physical Duo install (needs operator authorization to sign/install; device is connected, paired, Developer Mode on). iOS 26 runtime missing (fallback compile-only). M14/M15 remain open.

Next: P0-7 database tenancy/outbox/rank POC, P0-6 editor proof.
