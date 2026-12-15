# Schoty

Schoty is a self-hosted issue tracker: fast like a modern tracker, configurable like an enterprise one, and run from two containers on your own machine. It is open source under Apache-2.0.

**Schoty is the proposed public name (ADR 0067, pending operator review; trademark search and domain purchase are operator steps).** The current version on `develop` is 2.1.0.

## What it does

- **Issues and planning:** workspaces, private-by-default projects, issue types, custom fields, sub-issues and epics, relations, milestones with release notes, recurring issues, CSV import and export, trash and restore.
- **Workflows:** versioned workflow definitions per project and type, with transition rules, approvals and a list of issues waiting for your approval.
- **Views:** Kanban boards with drag and drop, a ranked backlog, lists, saved views, dashboards, global search (issues and comments) and anonymous read-only public boards.
- **Collaboration:** a rich-text editor with mentions, issue references, images and Markdown paste; comments, attachments, activity that names what changed, an inbox, notification rules and real-time updates.
- **Sign-in and access:** local accounts, passkeys, TOTP with recovery codes, OIDC, roles, project grants, guests, invitations and audit logs.
- **Integrations:** GitHub and GitLab links, CI status, automation rules, webhooks, an MCP server for external agents, AI assistance with your own provider, and a plugin SDK.
- **Operations:** PostgreSQL, scheduled and manual backups with retention and encryption, a restore drill, upgrades by migration, local or S3 storage, and an instance administration page.

Clients: a responsive React web app, and a native iOS app in `apps/ios`. iOS work is currently frozen; contract changes the app still has to adopt are listed in [docs/IOS-DEBT.md](docs/IOS-DEBT.md).

## Install

Follow [docs/INSTALL.md](docs/INSTALL.md). It covers installing from a source checkout or from the signed release image `ghcr.io/masonbesmer/schoty` (verify it with `cosign verify` as INSTALL shows), upgrades, backups and restore.

## Repository layout

| Path | Contents |
|---|---|
| `apps/server` | Go server, CLI and database migrations |
| `apps/web` | React web app and Playwright journeys (`apps/web/e2e`) |
| `apps/agent` | Reference external agent adapter |
| `apps/ios` | Native iOS app (frozen) |
| `packages/api-contract` | The OpenAPI contract, the source of the generated server API and SDKs |
| `packages/editor` | Rich-text editor shared by web and iOS |
| `packages/sdk-typescript`, `packages/sdk-swift` | Generated SDKs |
| `packages/plugin-sdk`, `examples/` | Plugin SDK and an example plugin |
| `packages/design-tokens` | Shared design tokens |
| `deploy/` | Dockerfile, Compose files and the test and drill scripts |
| `docs/` | The specification, ADRs, status and evidence |

## Development

The specification in `docs/` is authoritative. Read [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) before changing anything. Commands are [go-task](https://taskfile.dev) tasks defined in `Taskfile.yml`:

| Task | What it does |
|---|---|
| `task bootstrap` | Install pnpm, npm packages and Go modules |
| `task generate` / `task check-generated` | Run every code generator / fail if generated files are out of date |
| `task lint` | gofmt, go vet, TypeScript typecheck and lint |
| `task test-unit` | Go and TypeScript unit tests |
| `task test-contract` | Generated API and SDKs against the contract |
| `task test-integration` | Server integration tests on a disposable PostgreSQL |
| `task test-e2e` | Browser journeys against a disposable stack |
| `task build` | Server, agent and web builds |
| `task compose-smoke` / `task test-restore` | The two-service Compose install / the backup and restore drill |

Changes go to `develop` by pull request. A change that alters behaviour updates the affected spec document, adds an ADR when it changes a decision, and appends an entry to [docs/STATUS.md](docs/STATUS.md).

## Project documents

[SECURITY.md](SECURITY.md) (report vulnerabilities privately) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [LICENSE](LICENSE) (Apache-2.0) · [NOTICE](NOTICE) · [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) · [docs/SUPPORT.md](docs/SUPPORT.md) · [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) · [docs/PRIVACY.md](docs/PRIVACY.md)

## Specification

| Document | Contents |
|---|---|
| [00-product](docs/00-product.md) | Consolidated three-round requirements, scope and non-goals |
| [01-architecture](docs/01-architecture.md) | Stack, architecture, repo, cross-cutting rules |
| [02-domain](docs/02-domain.md) | Data model, invariants, indexing, deletion, concurrency |
| [03-security](docs/03-security.md) | Tenant isolation, roles, local/passkey/OIDC/mobile authentication |
| [04-api-events](docs/04-api-events.md) | API surface, contracts, real-time events, search |
| [05-workflows-views](docs/05-workflows-views.md) | Issue types, custom fields, workflow publication, ranking and boards |
| [06-web-design](docs/06-web-design.md) | Web app UX, design system, accessibility |
| [07-ios](docs/07-ios.md) | Actual Xcode project, SwiftUI, Duo, editor bridge, signing |
| [08-integrations-ai](docs/08-integrations-ai.md) | GitHub/GitLab, automation, MCP, external agents, plugins, push |
| [09-operations](docs/09-operations.md) | Docker, backups/restore, observability and upgrades |
| [10-implementation](docs/10-implementation.md) | Ordered agent tasks, dependencies, commands and release gates |
| [11-acceptance](docs/11-acceptance.md) | Test matrix, security, performance and acceptance |
| [12-decisions](docs/12-decisions.md) | Assumptions, decisions and the ADR index (ADRs in [docs/adr](docs/adr)) |
| [13-agent-handoff](docs/13-agent-handoff.md) | Copyable autonomous build prompt |
| [14-v0.2](docs/14-v0.2.md) to [18-v0.6](docs/18-v0.6.md) | Tasks and acceptance for v0.2 to v0.6 |
| [19-roadmap-1.0](docs/19-roadmap-1.0.md) | Roadmap to 1.0 |
| [20-v0.7](docs/20-v0.7.md) to [23-v1.0](docs/23-v1.0.md) | Tasks and acceptance for v0.7 to v1.0 |
| [24-v1.0.1](docs/24-v1.0.1.md) to [28-v2.1](docs/28-v2.1.md) | Tasks and acceptance for v1.0.1 to v2.1 |
| [STATUS](docs/STATUS.md) | What was built, when, and with which tests |
| [evidence](docs/evidence) | Release evidence, including the 2026-12-14 pre-production QA run and its proposals under `docs/evidence/v2.1/qa-2026-12-14/` |

**Normative language:** MUST = required, SHOULD = recommended unless an ADR justifies deviation, MAY = optional. Requirements selected by the user take precedence over proposed defaults. Later-phase requirements are not MVP acceptance criteria. Do not quietly drop a requirement because its implementation is difficult.
