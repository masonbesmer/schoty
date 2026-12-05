# ADR 0070 — Signed release images on ghcr.io

- Status — Accepted
- Date — 2026-12-06

## Context

Since v0.8 `make image-oci` builds the release image for `linux/amd64` and `linux/arm64` with BuildKit SPDX SBOMs, provenance and `SHA256SUMS` into a local OCI archive, and the `image` workflow keeps it as an artifact; nothing is pushed (ADR 0062). The v0.9 security review recorded CL-7 (info): release images are not signed. The v1.0 sign-off waived signing and publishing post-1.0. On 2026-12-06 the operator decided to publish signed images to `ghcr.io/masonbesmer/schoty` now (docs/24-v1.0.1.md).

## Decision

- **Workflow.** `.github/workflows/publish-image.yml` runs on pushes of release tags (`v[0-9]+.[0-9]+.[0-9]+`) and on `workflow_dispatch` with a `ref` input. It accepts only release tags `vX.Y.Z`, and a dispatch only from `main`, so only workflow code that reached `main` or a release tag publishes. The repository's Actions event policy allows `push`, `pull_request`, `workflow_dispatch` and `pull_request_target`; the workflow uses only the first and third.
- **Permissions.** `contents: read`, `packages: write` (push to GHCR with `GITHUB_TOKEN`), `id-token: write` (OIDC token for Fulcio). Actions pinned by commit SHA, cosign pinned to a release. Checkout keeps no credentials.
- **Build.** The settings of `deploy/image-oci.sh`: `deploy/Dockerfile`, `linux/amd64` and `linux/arm64`, `--sbom=true`, `--provenance=mode=min`, `VERSION` from the tag. The build command lives in the workflow rather than a script, so dispatching it for an older tag builds that tag's Dockerfile with the current publishing steps.
- **Tags.** `X.Y.Z` always; `X.Y` when the tag is the highest release of its minor line; `latest` when it is the highest release overall. Publishing an older release later (v1.0.0 after v1.0.1) never moves `X.Y` or `latest` back.
- **Signing.** cosign keyless: the job's GitHub OIDC token gets a short-lived Fulcio certificate naming `https://github.com/masonbesmer/schoty/.github/workflows/publish-image.yml@<ref>`, and the signature is logged in Rekor. The image index and every manifest in it are signed (`--recursive`). Each platform image gets two signed in-toto attestations: the SPDX SBOM (`spdxjson`) and the SLSA provenance BuildKit wrote for it (predicate type taken from the build, SLSA v1 with current BuildKit). Users verify with cosign v3 or later (the signatures and attestations use the Sigstore bundle format) via `cosign verify` / `cosign verify-attestation` against that identity and the issuer `https://token.actions.githubusercontent.com` (docs/INSTALL.md).
- **Compose.** `compose.yaml` keeps building `schoty:local` by default; `SCHOTY_IMAGE` (already supported) selects a published image, run with `docker compose pull` and `up --no-build`.
- The `image` workflow and `make image-oci` stay unchanged as the build check on pull requests and branches.

## Alternatives

- **Key-based signing** (a key the operator holds): needs key custody and rotation, and a secret in Actions. Keyless ties the signature to this repository's workflow and ref instead.
- **`actions/attest-build-provenance`**: needs `attestations: write`, outside the operator's permission set, and stores attestations in GitHub rather than next to the image.
- **Pushing the OCI archive from `make image-oci`**: needs an extra copy tool (skopeo, crane) to preserve the attestation manifests; building with `--push` is one step.

## Consequences

- CL-7 is fixed in v1.0.1 (docs/evidence/v0.9/security-review.md, ADR 0065, docs/evidence/v1.0/operator-signoff.md item 7.1).
- A new GHCR package is private; anonymous pulls and verification need the operator to make it public once (Package settings › Change visibility).
- Rekor entries are public: they reveal the repository, workflow, ref and image digest, all of which are public anyway.
- A release tag that fails the workflow is retried with a dispatch from `main` (`ref=vX.Y.Z`); a dispatch identity reads `@refs/heads/main`, which the documented identity pattern accepts.
