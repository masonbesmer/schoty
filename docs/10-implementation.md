# Autonomous implementation plan

## Workflow and target command interface
Begin from empty project. Copy this spec into repository root, `git init` if not already initialized, create LICENSE after confirming chosen project identity and Apache 2.0 default; no remote push without authorization. Use branch per slice, review small commits. Build and verify each gate; parallelize only independent tasks, avoid two agents editing shared contracts/migrations. Lead agent owns contract, schema and phase integration. Roles: backend/domain, web UX, native iOS, integrations/ops, independent QA/security. Each task output includes code, tests, docs, command results, blockers and commit. No autonomous tool is assumed installed. If external orchestrator available, use it; otherwise execute tasks sequentially.

Create the task interface (go-task `Taskfile.yml`, ADR 0076; a Makefile until v1.2) in Phase 0/1: `task bootstrap`, `task generate`, `task lint`, `task test-unit`, `task test-integration`, `task test-contract`, `task test-e2e`, `task test-ios`, `task build`, `task compose-smoke`, `task test-restore`, `task verify`. Targets must actually execute relevant tools, fail nonzero, document prerequisites; do not stub successful commands. Typical underlying commands: `go test ./...`, `go vet ./...`, `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm exec playwright test`, `docker compose config`, `docker compose up -d --build`, `xcodebuild ...` (see iOS doc). Use real test DB and disposable Compose names/volumes, avoid deleting user's persistent volumes. Verify generated diff clean. CI Linux web/backend, Mac iOS, multiarch build, restore test. All tool versions pinned and captured.

## Phase 0 — unblock the architecture (critical path)
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P0-1 | Inspect Mac, Git, Docker, Go, Node/pnpm, Xcode/SDK, simulator and connected iPhone Duo; record missing prerequisites | none | tool version/device report; no secrets or UDIDs in public repo |
| P0-2 | Monorepo directories, configs, package manager, Makefile, CI skeleton, license/ADR baseline, status ledger | P0-1 | clean bootstrap, lint and actual CI configuration |
| P0-3 | Minimal OpenAPI 3.1 health + issue contract with nullable/optional, date, UUID, pagination, error, ETag; generate Go/TS/Swift clients, execute contract fixture | P0-2 | all three build and round-trip same fixture; ADR if 3.0.3 needed |
| P0-4 | XcodeGen real app/test project, SwiftUI API health screen, deployment iOS 26, SDK Duo adaptive demo | P0-2, P0-3 | Xcode project committed, simulator build/test, real device when available; no hardcoded screen sizes |
| P0-5 | Browser native PKCE and passkey POC across arbitrary configured trusted hostname; OIDC test IdP, trusted LAN HTTPS | P0-3, P0-4 | successful native login, code replay rejected, passkey/OIDC/TOTP policy recorded; LAN cert setup verified |
| P0-6 | Shared Tiptap schema/editor web + bundled WKWebView round trip | P0-2, P0-4 | fixtures preserve nodes, bridge rejects malicious messages, fold/keyboard draft test |
| P0-7 | PostgreSQL schema tenant constraint prototype, queue (River vs alternative) transactional outbox, ranking strategy, perf smoke | P0-2 | rollback emits no jobs/events, cross-org FK rejected, rank concurrency test, ADR queue/rank |
| P0-8 | GitHub sandbox/test app contract and polling/webhook fixtures; no real repo modifications | P0-3 | signatures/dedup, token scope, private host policy documented; credential access blocker if missing |

Gate G0: all critical POCs either pass with evidence or have explicit operator-reviewed safe alternative. No full application schema before contract/security POCs. If Mac hardware unavailable, continue backend/web but Duo acceptance stays blocked.

## Phase 1 — infrastructure and identities
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P1-1 | Go binary, Chi, DB pool, Goose, sqlc, embedded web, config, health/readiness, logs/metrics, Docker Compose | G0 | fresh install with persistent data, migrations, two services |
| P1-2 | Identity, guarded bootstrap, password, invitations, sessions, recovery/TOTP/passkeys/OIDC and native code flow | P1-1,P0-5 | race-safe bootstrap, auth negative tests, revocation, browser/iOS flow |
| P1-3 | Org/team/project memberships, private defaults, grants, guest roles, centralized policy | P1-2 | permission matrix integration tests and two-org fixtures |
| P1-4 | Audit/outbox/job modules, authorization-safe event replay foundation | P1-1,P1-3 | transaction rollback, retry/dedup, permission revoke tests |
| P1-5 | Web auth/app shell and iOS account/server switch | P1-2,P1-3 | browser and native login, org switching, no stale cross-account data |

Gate G1: new install creates admin/first org/team/project; invited user can log in; private project and tenant isolation tests pass; API and clients generated; core runs on LAN without internet.

## Phase 2 — canonical issue domain
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P2-1 | Issues/type defaults, project counters/aliases, CRUD/version, assignees/labels/dates, trash/restore/move | G1 | concurrent create, move alias auth, stale update, restore tests |
| P2-2 | Typed custom fields and project/type bindings, config editor service | P2-1 | field validation/filtering, deactivation and migration preview |
| P2-3 | Hierarchy, blockers, related issues, cycle prevention and parent rules | P2-1 | concurrent cycle tests, inaccessible relation redaction |
| P2-4 | Workflow versions/transitions/conditions/validators/draft/preview/publish | P2-2,P2-3 | transition bypass rejected, atomic migration, stale preview tests |
| P2-5 | Comments/threads, shared rich-text schema/mentions, attachment storage/quota, activity | P2-1,P0-6 | round trip, XSS, concurrent quota, authorized file retrieval |
| P2-6 | Search, saved filter AST, list API, view ownership | P2-2,P2-3,P2-5 | unauthorized counts/snippets absent, paging/filter tests |

Gate G2: API supports real issues across private projects; all core rules validated transactionally; fixtures contain no cross-tenant leak. Backend can be exercised without UI.

## Phase 3 — web vertical slice and real-time
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P3-1 | Saved board columns/mappings, rank and move service | P2-4,P2-6 | multi-project default/prompt, reorder/transition atomic tests |
| P3-2 | Web Kanban, list, global search, issue detail, quick/full create, drag/drop and keyboard | P3-1,P2-5 | Playwright create→move→edit→search→restore, real DB |
| P3-3 | Admin screens for access, type/field config, workflow draft/preview/publish | P2-4,P1-3 | real config changes reflected in board; inaccessible actions denied |
| P3-4 | WebSocket event client, replay/resync, presence, conflict handling | P1-4,P3-2 | two browsers converge, revoked users stop seeing data, stale edit UI |
| P3-5 | Responsive styling, accessibility, dark/light, sidebar, command palette | P3-2 | keyboard test, viewport/contrast/accessibility checks |

Gate G3: usable web MVP core, real-time two-user scenario passes and admin can configure custom workflow without SQL. No mock production paths.

## Phase 4 — native iOS vertical slice (can start after G2)
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P4-1 | Swift API/session services, server switch and native auth UX | P1-5 | multi-server and token revocation tests |
| P4-2 | Native board/list/search, detail, issue create/edit, custom fields, hierarchy, drag/alternative | G2,P3-1,P4-1 | simulator E2E with real API, accessible interactions |
| P4-3 | WKWebView editor, comments/mentions, native attachment picker | P2-5,P0-6,P4-2 | web/iOS content round-trip, no tokens in bridge |
| P4-4 | Realtime/presence, optimistic concurrency and error states | P3-4,P4-2 | cross-client updates, disconnect/reconnect, conflict UX |
| P4-5 | Duo adaptive primary/secondary layouts, rotation and partial fold, real device check | P4-2,P4-3,P0-4 | outer/inner/partial posture evidence, draft preserved, iOS 26 fallback |

Gate G4: real Xcode project builds/tests on Mac and app performs daily issue management. Development signing/install on physical Duo verified or flagged as blocked, never marked done based on simulator alone.

## Phase 5 — GitHub and recovery
| ID | Work | Dependencies | Gate/evidence |
|---|---|---|---|
| P5-1 | GitHub App/PAT connection, repo mapping, PR/commit and CI status, signed webhook and polling | G2,P0-8 | fixture/live test with authorized repo, invalid signature rejected, LAN polling |
| P5-2 | GitHub web admin and issue UI, native Git links and status | P5-1,G3,P4-2 | link and refresh shown in both clients |
| P5-3 | Scheduled backup + CLI backup/verify/restore, local/remote and optional encryption | G2,P1-4 | consistent DB/files restore on clean installation; key handling documented |
| P5-4 | Admin backup UI, metrics, export, quotas, upgrade test, AMD64/ARM64 build and deployment docs | P5-3,G3 | restore drill, migration test, both arch images built, reference hardware perf |

Gate G5 (MVP release): G1–G4 and all Phase 5 acceptance pass, negative security suite and independent review complete. `task verify` succeeds, clean clone install documented, actual Duo test evidence, no secret leakage. If signing/GitHub credentials/ARM64 hardware missing, list affected tests as blocked and do not call release verified. Tag v0.1.0 only with operator authorization. App Store release and push not required for MVP.

## Later releases (committed scope)
- v0.2: templates, recurrence, bulk edit, advanced personal inbox/dashboard, email/in-app notifications, saved view refinements, full data import/export.
- v0.3: GitLab/private hosts, branch creation, releases/milestones, CI refinements, durable visual automation engine with dry run/export/delays/schedules.
- v0.4: model providers, Ollama, MCP, service identities, agent profiles, external protocol and versioned pipelines, dashboard, approval/budget/cancellation; demonstrate issue-to-PR through one supported external adapter with human merge gate. No internal runner.
- v0.5: Calendar/Gantt/timeline, rescheduling preview, configurable dashboards/backgrounds, widgets/Live Activities, optional APNs relay/direct setup.
- v0.6: anonymous public boards, external plugin SDK/manifests/webhooks, publication isolation tests, further accessibility and admin.
- v0.7–v0.9 (docs/19-roadmap-1.0.md): v0.7 remaining committed features and carried follow-ups (integration and approval workflow conditions, notification rules, organization two-factor policy, CSV import/export, custom-field grouping, theme accent, client pickers); v0.8 last features (checklist progress, cross-project references, App Intents, uploaded backgrounds), tested upgrades from every release and recovery drills, support docs and compatibility policy (plan docs/21-v0.8.md); v0.9 release candidate with full-scope acceptance and an independent full-product security review with fixes.
- v1.0: full scope acceptance, security review, tested upgrades/recovery, public brand/license, App Store release with actual approval, support docs and compatibility policy.
- v1.0 App Store status (2026-12-05): **pending operator confirmation.** The operator has not revised the approval requirement above in writing; the v1.0 release records App Store as pending operator submission and claims no approval (docs/23-v1.0.md).

Prioritize vertical slices and actual usage feedback; any reordering must preserve dependencies and update scope ledger. Each later phase needs its own detailed tasks/acceptance before implementation, not blanket instructions to invent features.
