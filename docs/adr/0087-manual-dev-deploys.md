# ADR 0087 — Manual pull request deploys to the operator's dev instance

- Status — Accepted
- Date — 2026-12-12

## Context

On 2026-12-12 the operator asked for a way to "select a PR and deploy" it to a dev environment with a Woodpecker CI pipeline stored in the repository, triggered by hand from Woodpecker, with local accounts on the dev instance. GitHub Actions stay the project's CI and release path (ADRs 0062, 0070); they build images on pull requests but push nothing.

The operator's Woodpecker agent can reach the Docker socket of the host that runs the dev instance. AGENTS.md treats branches, workflows and plugins as untrusted input, so a pipeline that runs from the branch it deploys, or that mounts the socket, would let any branch run code as root on that host.

## Decision

- `.woodpecker/deploy-dev.yaml` runs only for the `manual` event on `develop`. The operator runs it with the variable `PR=<number>` (or `BRANCH=<name>`). The pipeline file and `.woodpecker/deploy-dev.sh` therefore always come from `develop`, which changes only through reviewed pull requests, never from the branch being deployed.
- The script resolves the pull request's head commit through the GitHub API and refuses closed pull requests, pull requests from forks, and branch names outside `[A-Za-z0-9._/-]`.
- It does not build or deploy itself. It calls one Komodo Action with the branch, the commit and a label. The Action, configured outside this repository, pins the Komodo build to that commit, builds the image with `deploy/Dockerfile` on the dev host (kept local, never pushed to a registry), and redeploys the dev stack. The pipeline has no Docker socket, no privileged mode and no trusted-repo settings.
- The Komodo URL and API key are Woodpecker secrets limited to the `manual` event. The key belongs to a Komodo service user allowed only to run that Action and read its updates.
- No homelab address, host name or credential is in the repository.

## Consequences

- One dev instance: the last deploy wins. Every deploy starts from an empty database: the dev stack removes its volumes before deploying and then creates a dev administrator through `/setup`, with `SCHOTY_SEED_STARTER=true`. Migrations therefore always run from zero, and a branch with older migrations can follow a newer one (the server would otherwise refuse a newer schema, docs/INSTALL.md "Upgrades").
- Branches created before this ADR can still be deployed, because the pipeline runs from `develop`.
- Releases, signed images and the GitHub Actions gates are unchanged.

## Amendment (3.1.0, QA finding A14-6)

The dev build reported a stale version ("2.1.0-dev") set in the dev stack's own configuration. The script now also passes `VERSION`, read from the deployed commit's `SCHOTY_VERSION` default in `Taskfile.yml` and suffixed `-dev+<first 8 hex of the commit>` (for example `3.1.0-dev+419a3f8a`), and the Action must use it as the `VERSION` build argument of `deploy/Dockerfile` instead of a fixed value. The script refuses to deploy when it cannot read the version.
