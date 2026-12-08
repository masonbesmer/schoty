# ADR 0076 — go-task (Taskfile.yml) replaces the Makefile

- Status — Accepted
- Date — 2026-12-07

## Context

The developer and CI interface (docs/10-implementation.md, "target command interface") was a GNU Makefile: 38 phony targets that each run real tools. Make added nothing a task runner needs: no target produced a file, and recipes leaned on `$$` escaping, `\` continuations and bash-only `PIPESTATUS`. The operator asked to switch to go-task.

## Decision

- `Taskfile.yml` at the repository root replaces the `Makefile`; the `Makefile` is deleted. Every target keeps its name: `make X` becomes `task X`. `task` alone runs `verify` (the old default goal). `task --list` shows every task with a description.
- Commands run in go-task's built-in POSIX shell with `errexit`, `nounset` and `pipefail` (the Makefile's `bash -eu -o pipefail`). Prerequisites run in order as `cmds: - task: …`, never as `deps` (parallel).
- Variables keep Make's `?=` behavior: `SCHOTY_VERSION`, `GITHUB_TOKEN_FILE`, `GITHUB_FIXTURE_REPO`, `GITHUB_APP_DIR`, `IOS_DD` and `IOS_TEST_ARGS` take the environment or the command line (`task build SCHOTY_VERSION=1.2.1`). Variables the scripts read (`SIMULATOR_ID`, `SCHOTY_UPGRADE_FROM`, `PLAYWRIGHT_ARGS`, …) still pass through the environment.
- Recipes that bring up a disposable Compose project and then tear it down record the test status with `&& status=0 || status=$?` (as `test-agent` already did), so `down` runs when the tests fail. The Makefile's `test-integration` and `test-github-live` exited before `down` under `-e` on a failing test.
- go-task is pinned at v3.55.0. CI installs it with `go install github.com/go-task/task/v3/cmd/task@v3.55.0` (module checksums verified against the Go checksum database) after the SHA-pinned `actions/setup-go`, in every job that calls `task`.
- Historical evidence (`docs/evidence/`, task log entries in `docs/STATUS.md`) keeps the `make` commands that were actually run.

## Consequences

Contributors install go-task (CONTRIBUTING.md). Upgrading go-task is an explicit diff to the three workflow pins and this ADR. A target name used with `make` in an old note runs unchanged with `task`.
