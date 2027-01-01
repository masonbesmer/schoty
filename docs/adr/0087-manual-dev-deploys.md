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

## Amendment (2026-12-20): seeded by default

The operator asked that every dev deploy come with QA data instead of seeding by hand. After a successful deploy the
pipeline runs a second step, `seed` (`.woodpecker/seed-dev.sh`, Node 22 image pinned by digest, no socket), which waits
until dev reports the version just deployed and then runs the QA seed kit (`qa/seed/seed.mjs`, from `develop` like the
pipeline) against it through the HTTP API, signed in as the dev administrator. The run variable `SEED=false` skips it.
The dev URL and the administrator's email and password are Woodpecker secrets (`dev_url`, `dev_admin_email`,
`dev_admin_password`) limited to the `manual` event; the password reaches the kit through a file that is deleted after
the run. The step prints the kit's summary and failures, not `accounts.txt` (fixture logins). A seed that cannot start
fails the pipeline after the deploy has already happened; steps the kit skips or fails are reported and do not.

## Amendment (2026-12-30): images from GitHub Actions, deploys into Kubernetes

The operator moved the dev instance from a Docker host managed by Komodo into a Kubernetes cluster and asked that the
pipeline move with it. A cluster cannot run an image that exists only on one host, so the image now comes from a
registry, and Komodo is out of the path. This replaces the third and fourth points of the Decision and the build
argument hand-over of the first amendment; the rest stands.

- **Build.** `.github/workflows/dev-image.yml` builds `deploy/Dockerfile` for every push to a pull request from a
  branch of this repository (and by hand, for a pull request number) and pushes `ghcr.io/<repository>:pr-<number>`,
  one tag per pull request, replaced by each build. It is linux/amd64 only, unsigned, without SBOM or provenance, and
  reports the version `<SCHOTY_VERSION>-dev+<first 8 hex>` as before. The label `org.opencontainers.image.revision`
  holds the full commit. `image.yml` still pushes nothing (ADR 0062), and release and nightly images are unchanged
  (ADRs 0070, 0132). Pull requests from forks get no image.
- **Deploy.** `.woodpecker/deploy-dev.sh` still runs only from `develop`, for the `manual` event, with `PR` or
  `BRANCH`. It waits (at most 30 minutes) until the tag's revision label equals the pull request's head commit, so it
  never deploys an older build of the same pull request, and deploys the image by digest. A `BRANCH` is deployed
  through its open pull request; without one, only a commit that has a nightly image (`nightly-<short sha>`, a merge
  into `develop`) can be deployed.
- **Into the cluster.** The script talks to the Kubernetes API with a service account token that is allowed to change
  the dev instance's Deployment, watch its pods and run commands in them, in that one namespace and nowhere else. It
  asks for a wipe (creates the database `wipe_requested`), sets the image of the `app` and `migrate` containers, and
  waits for the new pod. A step of that Deployment, defined with the cluster and not here, empties the database and the
  volumes before the start when the request exists; so every deploy still starts from an empty database and a plain
  restart keeps the data. The script then creates the dev administrator through `/api/v4/setup` with a token from
  `schoty admin setup-token`; builds older than 4.0.0 (`/api/v2`) can no longer be deployed.
- **Secrets.** `kube_server`, `kube_ca`, `kube_token`, `kube_namespace`, and in the deploy step now also `dev_url`,
  `dev_admin_email`, `dev_admin_password`; all limited to the `manual` event. The Komodo secrets are no longer read.
  Still no homelab address, host name or credential in the repository.

Trade-offs. Any branch of this repository that is a pull request now has a public, unsigned image of its code in the
project's registry namespace; the repository is public, so the code already is. A workflow on a pull request from a
branch of this repository gets a token that can push packages; whoever can push such a branch could already add a
workflow that does. The deploy token can read the dev instance's secrets through its pods, which is why it is limited
to that namespace and the dev instance holds no production secret. Tags of closed pull requests are not removed yet.
The pipeline keeps no Docker socket, no privileged mode and no trusted-repo settings.

## Amendment (2027-01-01): the scripts without Woodpecker

The operator retired Woodpecker and runs the deploy from the CI system that builds for the cluster (Jenkins today).
This replaces the first point of the Decision and the "Secrets" point of the amendment before this one; the rest
stands.

- **No pipeline file here.** `.woodpecker/deploy-dev.yaml` is removed. The two scripts moved to `deploy/dev/`
  (`deploy-dev.sh`, `seed-dev.sh`) and know nothing about the system that runs them: they read their input from
  environment variables, listed at the top of each. The job that calls them is part of the operator's cluster
  configuration, outside this repository, like the wipe step of the dev Deployment.
- **Still from `develop` only.** That job checks out `develop` and runs `sh deploy/dev/deploy-dev.sh` in an image
  with curl, jq and kubectl, then `sh deploy/dev/seed-dev.sh` in a Node 22 image, in the same directory. It never
  checks out the branch being deployed, so what runs with the deploy token changes only through reviewed pull
  requests, as before.
- **Input.** `PR` or `BRANCH`, and `SEED`, are the job's parameters. `CI_REPO` (owner/name on GitHub), `KUBE_SERVER`,
  `KUBE_NAMESPACE`, `DEV_URL` and `DEV_ADMIN_EMAIL` are set by the job; `KUBE_CA`, `KUBE_TOKEN` and
  `DEV_ADMIN_PASSWORD` are its credentials. Still no homelab address, host name or credential in the repository.

Trade-offs. The repository no longer shows how the scripts are called; the top of each script says what it needs, and
someone with another CI system writes those two calls themselves. A change to the scripts cannot be tried through the
job before it is merged into `develop`, as before.

