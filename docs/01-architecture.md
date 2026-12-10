# System architecture

## Locked stack
Go modular monolith (Chi, pgx, sqlc, Goose, slog), PostgreSQL, OpenAPI 3.1, oapi-codegen, generated TypeScript and Swift clients, React/Vite/strict TS, TanStack Router/Query/Table, Zustand for UI-only state, Tailwind + Radix + Lucide, dnd-kit, Tiptap/ProseMirror, React Flow later, Playwright/Vitest, native SwiftUI + UIKit where needed, XcodeGen, Swift Testing/XCTest. Local WebKit rich-text editor is a narrow component, not a web app shell. Use `openapi-typescript` + typed fetch wrapper and Apple Swift OpenAPI Generator where compatible. Go MCP SDK later. PostgreSQL-backed jobs: default evaluate River (license/version/transactional enqueue in Phase 0), otherwise a minimal lease-based queue ADR. No Redis, Elasticsearch, Kafka, mandatory object store, microservices or Node runtime in production.

Pin supported stable versions and image digests/lockfiles after Phase 0, using the common supported contract subset. Go generator 3.1 support exists but not every JSON Schema idiom is portable; fail generation if unsupported, do not manually patch generated models. If a compatible subset cannot be made to work, document an ADR for OpenAPI 3.0.3 compatibility rather than breaking clients.

## Deployment and process boundaries
- One Go binary serves embedded Vite static assets and `/api/v2`, WebSocket, health/metrics endpoints. Embed editor bundle separately for mobile builds. It runs an HTTP service plus bounded background workers; database is only required separate container. Optional Caddy/reverse proxy, optional S3 or external services, never required for base install.
- PostgreSQL is canonical source for state, durable outbox, audit records, search and jobs. Use LISTEN/NOTIFY only as a wake-up hint; events and queues persist in tables. No business correctness relying on transient notifications.
- Domain services own transaction boundaries and share a small policy layer, repository interfaces and event schemas. Do not create a microservice per module. Explicit dependency injection, not global mutable state.
- Each user/API/automation mutation goes through service methods with identical auth, validation, concurrency, events and audit. No direct table access by integration plugins.
- Internal modules: identity, tenancy, access, issue, workflow, view, comment, attachment, search, realtime, git, notifications, job, audit, backup, admin. Later modules: automation, agent, MCP, plugin, public, scheduling, release. Dependencies flow toward shared contracts, not cyclic service imports.

## Repository layout
```text
/
  AGENTS.md
  CLAUDE.md                 # short pointer to AGENTS.md, not divergent instructions
  README.md LICENSE NOTICE
  compose.yaml .env.example Taskfile.yml
  go.work (if multiple Go modules are justified)
  apps/server/             # go.mod, cmd/server, cmd/admin, internal modules
  apps/web/                # Vite, TS, package.json, tests
  apps/ios/                # project.yml, Schoty.xcodeproj, Sources, Tests, UITests
  apps/cli/                # optional separate Go binary only if justified; admin CLI initially server cmd
  packages/api-contract/   # openapi.yaml, fixtures, generator config
  packages/sdk-typescript/ # generated client
  packages/sdk-swift/      # Swift package / generated client
  packages/editor/         # shared schema, web editor and bundled mobile editor
  packages/design-tokens/  # JSON tokens + TS/Swift generators
  database/migrations/ database/queries/
  deploy/                  # Dockerfiles, compose examples, release scripts
  tests/                   # contracts, fixtures, integration/load harnesses
  docs/ adr/               # ADRs in docs/adr
  .github/workflows/
```
Use a single repository, one Go module by default, pnpm workspace and lockfile, Swift Package Manager with resolved versions, no submodule dependency on private repos. Generated Xcode project is committed and checked against reproducible generation. GitHub Actions runs backend/web on Linux and iOS on macOS; signing workflow is separate.

## Cross-cutting decisions
- Internal UUIDs; human-readable keys workspace-scoped; timestamps UTC with user timezone for date rendering; date-only values not converted to midnight timestamps. Cursor pagination by deterministic stable sort + UUID.
- Soft-deletion and explicit purge; optimistic issue version and If-Match; idempotency for creates/integration calls; structured Problem Details errors. No overbroad JSONB data store; typed relational core, JSON for document/AST structures.
- Separate durable event stream, security audit, issue activity and job logs. Tenant scopes and redaction in all. No raw external payloads in public responses.
- Resource targets (unverified): 2 vCPU, 1 GB core minimum, 2 GB recommended; fixture 10 users/10 workspace-scoped projects/10k issues; p95 normal CRUD <200ms, LAN event delivery <500ms, search <500ms. Measure on recorded reference hardware. Attachments and backup IO bounded. External AI excluded.
- Deployment supports LAN, VPN, public HTTPS and reverse proxy, with explicit trusted proxy configuration. Core LAN usage may be internet-disconnected. Secure TLS required for password/passkey/mobile production use; no global TLS bypass. See security and operations.
