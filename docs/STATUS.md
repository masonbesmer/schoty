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
