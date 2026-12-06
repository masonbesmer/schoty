# Acceptance, testing and release checklist

All tests use controlled fixtures and real implementation paths. Required MVP checks below are release gates; mark each pass/fail/blocked with command, environment and evidence. An unavailable Mac, account, GitHub App, ARM64 device or trusted LAN certificate is a blocker, not a pass. No implementation tests have been executed in this specification-writing session.

| ID | Scenario | Required result |
|---|---|---|
| M01 | Fresh Compose install | Two required services healthy, first setup guarded, data persists after restart, no external requests required |
| M02 | Identity | Local login/reset, TOTP/recovery, passkey registration/assertion, optional OIDC, native PKCE, session expiry/revoke and replay rejection work |
| M03 | Organizations/projects | Two orgs, multiple teams/projects; private defaults; explicit team/user grants; guests read/optional comment; last owner protected |
| M04 | Isolation | Direct UUID/alias guessing, API list/search/counts, cross-project references, comments/files, exports, WS replay/presence, admin/service tokens cannot leak inaccessible data |
| M05 | Issue lifecycle | Create quick/full, edit fields/assignees/labels/dates, nested children/dependencies, moves change key with authorized old alias, trash and restore |
| M06 | Concurrent mutations | Simultaneous key allocation unique, parent/block cycles prevented, stale edit yields 412, no lost updates, quota cannot race |
| M07 | Type/custom fields | Create/edit applicable typed field config, invalid value rejected, filter correctly, incompatible field change preview and mapping |
| M08 | Workflow | Custom statuses/transitions, role/field/child/blocker conditions, warning acknowledgment, direct PATCH cannot bypass, draft preview + migration atomically updates issues and board mappings |
| M09 | Board | Two different project workflows on one saved view, column mappings, default/prompt, independent ranks, keyboard move, no orphan/unmapped invisibility |
| M10 | List/search | Stable pagination, authorized filter/sort/search, empty/invalid states, no restricted snippets, shared vs personal view rules |
| M11 | Collaboration | Threads/mentions/activity, rich text and checklist/links/images, safe attachment upload/download, Web/iOS roundtrip without lost supported nodes, malicious content rejected |
| M12 | Live updates | Two web clients and iOS converge after mutation; reconnect/replay, duplicate/old events, permission revocation, presence TTL; no secret or inaccessible event payload |
| M13 | GitHub | Real authorized test connection plus fixtures; selected repo mapping, PR/commit link and CI state, signed webhook dedup/replay invalid signature, LAN polling and rate limit fallback |
| M14 | Native project | XcodeGen spec regenerates committed .xcodeproj; actual simulator build/tests, iOS 26 fallback, multi-server isolated Keychain/cache; daily issue actions against real API |
| M15 | Duo | Actual connected Duo outer/inner/partial fold, rotation, resize, board/detail, draft retention, system safe areas and accessible actions; record supported posture APIs and fallback |
| M16 | Backups | Schedule creates verifiable archive incl DB/files; encrypted and unencrypted modes where configured; restore into clean instance and compare data/attachments; key failure and corrupt archive fail safely |
| M17 | Hosting | AMD64 and ARM64 builds, deploy docs, LAN/VPN/trusted HTTPS, migrations from prior test version, upgrade/restore recovery, no mandatory cloud or telemetry |
| M18 | UX | Dark/light, resizable sidebar/detail, responsive mobile web, keyboard command palette, keyboard drag alternative, accessible labels and accessibility identifiers on every control, and scalable text checks |
| M19 | Security | Dependency scan, no embedded credentials, rate limits, authz matrix, CSRF/XSS/SSRF/replay, file path traversal, unsafe links/bridge, invalid TLS rejected; review unresolved findings |
| M20 | Performance | Reference fixture and recorded hardware, p95 CRUD <200ms, LAN event <500ms, search <500ms, bounded memory/IO, 10 concurrent users; report measured RAM against 1/2 GB targets |

Test pyramid: unit domain rules/AST/policy/ranking; real PostgreSQL integration transaction/auth/query/migration; contract fixtures Go/TS/Swift; Playwright browser journeys; Swift unit and XCTest/XCUITest for native; cross-client and physical hardware; adversarial security suite; load tests; disaster recovery. Test auth roles and relationship traversal combinatorially. Explicit fixtures: organization A engineering private, org A product private, org B independent; user in each, guest, org admin, instance admin non-member; issue reference A engineering→A product without granting access; two projects different workflows; at least one revoked member with active WS and stale token. Verify issue key alias after move never reveals prior or current inaccessible metadata.

Later phase release checks: recurring tasks one occurrence despite retry/DST; Gantt reschedule preview and dependency conflicts; multiple releases; public board only published allowlist and revoked immediately; external agent lease fencing/approval/budget unknown usage/cancel/replay; automation dry run no side effects, retry/idempotency, recursion bounds; MCP scope and adapter test; plugin scopes/uninstall; APNs relay no sensitive payload and independent signing, widget isolation; App Store approval evidence. Do not mark later requirements done based on placeholder screens.

MVP release report: commit hash, image digests/architectures, toolchain versions, migration range, actual test commands and exit status, hardware/OS, fixture/perf results, security findings, remaining defects, unverified capabilities, install/recovery guide. Release only if all M01–M20 pass or explicit operator-approved scope revision; unresolved security/isolation cannot be waived casually. Full public release separately requires all later acceptance and distribution approvals.
