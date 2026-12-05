# ADR 0068 — License: keep Apache-2.0

- Status — Accepted; signed by the operator 2026-12-06 (docs/evidence/v1.0/operator-signoff.md item 3.2)
- Date — 2026-12-05

## Context

Schoty has shipped under Apache-2.0 since P0-2 (`LICENSE`). docs/12 asks for the license to be confirmed before release. v1.0 adds `NOTICE` and a generated third-party inventory (`THIRD_PARTY_LICENSES.md`, `make licenses`).

## Decision

Keep Apache-2.0. `NOTICE` names the project and points to the inventory. `make check-licenses` (CI and `make verify`) fails when the inventory is stale or a shipped dependency's license is outside the allowed list: MIT, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, MPL-2.0 (file-level copyleft; fine to use unmodified), 0BSD, CC0-1.0, Unlicense. Allowing another license changes that list (`scripts/licenses.py`) and this ADR.

Reasons: every release so far is Apache-2.0; it carries an explicit patent grant; it is compatible with App Store distribution; every shipped dependency's license is compatible with it (inventory of 2026-12-05: MIT, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, and MPL-2.0 for River only).

## Alternatives considered

- **AGPL-3.0.** Network copyleft would stop closed hosted forks, but deters adoption and adds friction with App Store distribution terms.
- **MIT.** Simpler, but no patent grant.
- **MPL-2.0.** File-level copyleft adds obligations for little gain in a self-hosted product.

## Consequences

- Contributions are licensed under Apache-2.0 section 5 (CONTRIBUTING.md).
- MPL-2.0 dependencies (River) are used unmodified; modifying their files would require publishing those files' source.
- Operator review: confirm the license before the public 1.0 release.
