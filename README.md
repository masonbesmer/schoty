# Project Schoty — product and architecture baseline

**Schoty is the proposed public name (ADR 0067, pending operator review; trademark search and domain purchase are operator steps).** Specification revision 1.0, 2026-11-28. This package is a development specification, not a working implementation. Start in an empty Git repository by copying these files into its root. No existing repository or signing account has been accessed.

## Project documents

[SECURITY.md](SECURITY.md) (report vulnerabilities privately) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [LICENSE](LICENSE) (Apache-2.0) · [NOTICE](NOTICE) · [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) · [docs/SUPPORT.md](docs/SUPPORT.md) · [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)

Install: [docs/INSTALL.md](docs/INSTALL.md), from the source checkout or the signed release image `ghcr.io/masonbesmer/schoty` (verify it with `cosign verify` as INSTALL shows).

## How to use this package
1. Read `AGENTS.md`, then `docs/00-product.md` and `docs/01-architecture.md`.
2. Execute Phase 0 in `docs/10-implementation.md`; record evidence and resolved decisions before proceeding.
3. Build the product in dependency order, passing each phase gate. Keep `docs/STATUS.md` current.
4. Use `docs/11-acceptance.md` as the release checklist. Never mark a feature complete without its required tests.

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
| [12-decisions](docs/12-decisions.md) | Assumptions, open decisions, proof-of-concept blockers and sources |
| [13-agent-handoff](docs/13-agent-handoff.md) | Copyable autonomous build prompt |
| [14-v0.2](docs/14-v0.2.md) | v0.2 tasks and acceptance |
| [15-v0.3](docs/15-v0.3.md) | v0.3 tasks and acceptance: GitLab, private hosts, branches, milestones, CI checks, automation |

**Normative language:** MUST = required, SHOULD = recommended unless an ADR justifies deviation, MAY = optional. Requirements selected by the user take precedence over proposed defaults. Later-phase requirements are not MVP acceptance criteria. Do not quietly drop a requirement because its implementation is difficult.
