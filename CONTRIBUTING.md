# Contributing to Schoty

Read [AGENTS.md](AGENTS.md) and the specification in [docs/](docs/); it is authoritative. Follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately ([SECURITY.md](SECURITY.md)), never in an issue.

## Setup

Prerequisites (the `Taskfile.yml` header; verified versions in [docs/STATUS.md](docs/STATUS.md)): [go-task](https://taskfile.dev) 3.55 (`brew install go-task` or `go install github.com/go-task/task/v3/cmd/task@v3.55.0`), Go 1.27, Node 24+ with pnpm 11, Docker with Compose (integration tests), Python 3 (`task licenses`), and on macOS Xcode 27.1+ with XcodeGen for the iOS targets.

```sh
task bootstrap   # pnpm (if missing), node_modules, Go modules
task build       # bin/schoty, bin/schoty-agent, web bundle
```

On Windows, `.gitattributes` keeps the files the Linux image, containers and scripts read (`*.sh`, `Dockerfile`, YAML, SQL, Go, everything under `deploy/`) at LF whatever `core.autocrlf` says; `apps/server/internal/tenancy/testdata/csv/jira.csv` stays CRLF on purpose. Do not renormalise other files.

Running a server: [docs/INSTALL.md](docs/INSTALL.md).

## Branches

`develop` is the default branch. Branch each change off `develop` and open the pull request into `develop`. Releases branch off `develop` as `release/X.Y.Z` and go to `main` by pull request; `main` holds only released code. Details: AGENTS.md, "Branches".

## Tests

Run before opening a pull request:

| Command | What |
|---|---|
| `task lint` | gofmt, go vet, TypeScript typecheck and lint |
| `task test-unit` | Go and TypeScript unit tests |
| `task test-contract` | API contract tests (Go, TypeScript, Swift) |
| `task test-integration` | Server against real PostgreSQL in Docker |
| `task test-e2e` | Browser journeys (Playwright) |
| `task test-ios` | iOS build and tests (macOS) |
| `task check-generated` | Generated code is current |
| `task check-licenses` | Third-party license inventory is current and allowed |
| `task verify` | All of the above plus `test-agent` and `build` |

Add tests with the change, including authorization negative cases for anything tenant-scoped.

## Rules

- **API first.** Change `packages/api-contract/openapi.yaml`, then `task generate`; never hand-edit generated files. `task check-generated` must pass.
- **ADRs.** Changes to security, schema, language or core contracts need an ADR in `docs/adr/` (next free number).
- **Dependencies.** Pin exact versions and commit lockfiles; run `task licenses` and commit `THIRD_PARTY_LICENSES.md`. A license outside the allowed list (ADR 0068) needs an ADR change first.
- **No secrets** in Git, logs, fixtures, client bundles or URLs.
- Update `docs/STATUS.md` with the commands you ran and their results.

## Sign-off and license

No Developer Certificate of Origin sign-off is required. Under section 5 of the [Apache License 2.0](LICENSE), any contribution you intentionally submit is licensed under that license, without additional terms; a DCO line would repeat that for a single-maintainer project. This may be revisited by an ADR if the project takes on more maintainers.
