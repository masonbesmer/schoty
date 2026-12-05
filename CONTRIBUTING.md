# Contributing to Schoty

Read [AGENTS.md](AGENTS.md) and the specification in [docs/](docs/); it is authoritative. Follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately ([SECURITY.md](SECURITY.md)), never in an issue.

## Setup

Prerequisites (the `Makefile` header; verified versions in [docs/STATUS.md](docs/STATUS.md)): Go 1.27, Node 24+ with pnpm 11, Docker with Compose (integration tests), Python 3 (`make licenses`), and on macOS Xcode 27.1+ with XcodeGen for the iOS targets.

```sh
make bootstrap   # pnpm (if missing), node_modules, Go modules
make build       # bin/schoty, bin/schoty-agent, web bundle
```

Running a server: [docs/INSTALL.md](docs/INSTALL.md).

## Branches

`develop` is the default branch. Branch each change off `develop` and open the pull request into `develop`. Releases branch off `develop` as `release/X.Y.Z` and go to `main` by pull request; `main` holds only released code. Details: AGENTS.md, "Branches".

## Tests

Run before opening a pull request:

| Command | What |
|---|---|
| `make lint` | gofmt, go vet, TypeScript typecheck and lint |
| `make test-unit` | Go and TypeScript unit tests |
| `make test-contract` | API contract tests (Go, TypeScript, Swift) |
| `make test-integration` | Server against real PostgreSQL in Docker |
| `make test-e2e` | Browser journeys (Playwright) |
| `make test-ios` | iOS build and tests (macOS) |
| `make check-generated` | Generated code is current |
| `make check-licenses` | Third-party license inventory is current and allowed |
| `make verify` | All of the above plus `test-agent` and `build` |

Add tests with the change, including authorization negative cases for anything tenant-scoped.

## Rules

- **API first.** Change `packages/api-contract/openapi.yaml`, then `make generate`; never hand-edit generated files. `make check-generated` must pass.
- **ADRs.** Changes to security, schema, language or core contracts need an ADR in `docs/adr/` (next free number).
- **Dependencies.** Pin exact versions and commit lockfiles; run `make licenses` and commit `THIRD_PARTY_LICENSES.md`. A license outside the allowed list (ADR 0068) needs an ADR change first.
- **No secrets** in Git, logs, fixtures, client bundles or URLs.
- Update `docs/STATUS.md` with the commands you ran and their results.

## Sign-off and license

No Developer Certificate of Origin sign-off is required. Under section 5 of the [Apache License 2.0](LICENSE), any contribution you intentionally submit is licensed under that license, without additional terms; a DCO line would repeat that for a single-maintainer project. This may be revisited by an ADR if the project takes on more maintainers.
