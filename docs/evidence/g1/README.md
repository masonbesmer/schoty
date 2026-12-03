# G1 evidence — 2026-11-30

Reviewed product source at `8a28c1a`. The device ran the product Debug build. The build used the existing local signing configuration and was installed on the operator-authorized iPhone Duo. The server used a disposable PostgreSQL 18 database and the existing trusted LAN certificate. This record omits hostnames, device and signing identifiers, account identifiers, and credentials.

## Acceptance matrix

| G1 criterion | Result | Evidence |
|---|---|---|
| Fresh setup creates the admin, first organization, team, and project | Pass | Compose smoke and a fresh setup over verified LAN TLS. The owner API read returned one initial organization, its General team, and the private START project owned by that team. |
| Invited account can sign in | Pass | Playwright accepted a scoped invite. The LAN control run redeemed a second-organization invite and then signed in separately with that account. |
| Private project and tenant isolation | Pass | PostgreSQL two-organization matrix passed all 15 caller cases. The LAN control run got 404 on both a foreign project and an ungranted private project. A viewer grant allowed reads with issue writes disabled. Removing it returned the same session to 404. |
| API and generated clients | Pass | `make check-generated lint test-unit test-contract test-integration build` exited 0. The integration suite included the River rollback, retry, and revocation tests and the instance ID upgrade test. |
| Core runs over LAN without internet egress | Pass | Schoty served verified HTTPS in a process sandbox allowing only loopback outbound connections. A probe under the same profile connected to the loopback database and received `EPERM` on a non-loopback outbound socket. Setup, local auth, and tenant reads succeeded under this profile. The phone's network settings were unchanged. |

## Verification commands

- `make compose-smoke` exited 0. Setup persisted through a full restart, and River staged the committed setup events.
- `make test-e2e` exited 0. Six browser tests passed against the product and PostgreSQL, including a Chromium virtual passkey and consent and revocation. The SSO test exercised the browser affordance and provider failure response.
- `SCHOTY_AUTH_PORT=18082 make test-ios-product` exited 0. XcodeGen and the unsigned generic build passed. The iOS 27.2 Duo simulator reported 16 passed, zero failed, and two opt-in hardware skips. The live product test ran and passed.
- `xcodebuild -quiet -project apps/ios/Schoty.xcodeproj -scheme Schoty -configuration Debug -destination "id=<paired Duo>" -derivedDataPath <private output> build`, `codesign --verify --strict <Schoty.app>`, `xcrun devicectl device install app --device <paired Duo> <Schoty.app>`, and `xcrun devicectl device process launch --device <paired Duo> <bundle ID>` exited 0. CoreDevice returned success for both install and launch.

## Physical Duo product sign-in

The operator confirmed the password and passkey flows worked and Schoty returned to the Starter project. The server independently recorded the password-backed native session, WebAuthn registration on the LAN, and two passkey-backed native sessions with explicit consent and successful code exchange. The passkey flow signed out and signed in again. The affected passkey session logout returned 204. The native app fetched both the organization list and the project list successfully after exchange.

[Redacted audit events](duo-audit.log) list local time, action, and the verified session or login method. [Redacted HTTP results](duo-http.log) list local time, method, route template, and status. The audit query filters to the disposable hardware test account and excludes loopback requests. Logs omit raw queries and all credentials.

## Remaining evidence

G1 passed. G0 still requires a real OIDC provider and an authorized live GitHub connection. The iOS 26 fallback runtime and AMD64 runtime hardware were unavailable. Browser issue workflows, full Duo issue-workflow and posture acceptance, restore, and remote CI remain future release evidence. This review covered dev installation only.

## Environment

Apple Silicon, macOS 27.3, iPhone Duo iOS 27.3, Xcode 27.2 (27B52), XcodeGen 2.49.0, Go 1.27.4, Node 26.13.1, pnpm 11.10.0, Docker Desktop engine 29.9.3, Compose v5.7.1. Trust was verified with the existing CA and hostname. The phone used its existing CA trust.
