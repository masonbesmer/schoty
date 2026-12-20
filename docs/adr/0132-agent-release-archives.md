# ADR 0132 — Release archives for the agent adapter, and an IPA switch in nightly

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-16
- Amends — ADR 0048 (reference agent adapter: how it is distributed), ADR 0079 (self-hosted runner setup, step 3)

## Context

`schoty-agent` (ADR 0048) is the only way to run agents, and since ADR 0079 it also has to be on every self-hosted runner host: the runner's `--exec-path` wrapper and the Claude Code `Stop` hook are modes of the same binary (`exec-wrapper`, `hook stop`). Nothing publishes it. Releases carry the signed server image (ADR 0070) and no files; nightly prereleases carry the image reference and, outside the iOS freeze, an IPA. An operator builds the adapter from source and copies it to each host, and nothing says which version a host runs. The wrapper and the hook talk to the adapter's callback API (`/v1/session/settings`, `/v1/session/stop`), so runner hosts and the adapter host should run the same build.

Nightly's IPA job was turned off for the iOS freeze with a hard-coded `if: false && …`, so turning it back on, even for one build, needs a workflow change.

## Decision

**Version stamp.** `apps/agent` gains `var version = "dev"`, set at build time with `-ldflags "-X main.version=…"`. `schoty-agent version` (also `-version`, `--version`) prints `schoty-agent <version>`, and the adapter logs it at start. Builds by `task build` stay `dev`.

**Archives.** `scripts/agent-dist.sh <version> <dir>` (also `task agent-dist`) builds `schoty-agent_<version>_<os>_<arch>.tar.gz` for linux/amd64, linux/arm64, darwin/amd64 and darwin/arm64: a static binary (`CGO_ENABLED=0`, `-trimpath`, `-buildvcs=false`, stripped), `selfhosted/schoty-claude` and `selfhosted/settings.json` as templates, `LICENSE` and `NOTICE` (the adapter has no dependencies outside the standard library). `SHA256SUMS` lists the archives. Archives are reproducible for a commit, Go version and `SOURCE_DATE_EPOCH` (default: the commit time): sorted entries, owner 0, normalized modes, fixed mtimes, `gzip -n`. Windows is not built: the adapter relies on process groups and Unix sockets.

**Releases.** `.github/workflows/release-agent.yml` runs when a release of a `vX.Y.Z` tag is published (not a prerelease), and by hand from `main` with a `ref` for an existing release (to backfill tags made before this workflow, or repair one). It builds from the tag with the Go version the other workflows pin (on a dispatch the build script comes from `main`, so tags made before it existed can be built), signs `SHA256SUMS` with cosign keyless through GitHub OIDC into `SHA256SUMS.sigstore.json` (cosign 3, as ADR 0070), adds a GitHub build provenance attestation for each archive, and uploads the archives, `SHA256SUMS` and the bundle to the release (`--clobber`, so a re-run replaces them). It needs `contents: write`, `id-token: write` and `attestations: write`; nothing else in the repository gets them. The `release` event must be allowed by the repository's Actions policy (ADR 0070 lists `push`, `pull_request`, `workflow_dispatch` and `pull_request_target`); if it is not, a dispatch after publishing the release does the same.

Triggering on the release, not the tag push, is deliberate: release notes are written after the tag (STATUS, release runbook), so at tag push there is no release to attach to, and creating one from the workflow would race the person writing it.

**Nightly.** A new `agent` job builds the same archives as `nightly-<sha7>` (unsigned, like nightly images), and the `release` job uploads them and `SHA256SUMS` to the nightly prerelease. The IPA job runs only when asked: the `ipa` input of a manual run, or the repository variable `NIGHTLY_IPA=true` for every merge. Both are off by default, so the freeze (AGENTS.md) holds without a code change, and lifting it is a setting, not an edit. The release job needs the image and agent jobs and accepts a skipped IPA job; when the IPA was built it is uploaded with its checksums as `SHA256SUMS-ipa`.

**Install path.** INSTALL documents downloading and verifying a release archive (`sha256sum -c`, `cosign verify-blob` with the workflow identity, or `gh attestation verify`) and installing the binary to `/usr/local/bin/schoty-agent` on the adapter host and every runner host from the same release. Runner hosts copy the templates from the archive. Building from source stays documented.

## Alternatives

- **A separate repository or package for the wrapper**: the wrapper is not separate code, and a separate release cycle would let runner hosts and the adapter drift across callback API changes.
- **Debian/RPM packages (nfpm) or a container image**: worth adding when there is a second operator; the archive already carries everything, and a package would also need a place to host it.
- **Build on tag push and create the release**: races the hand-written release notes; publish-image keeps the tag-push trigger because the image has no such dependency.

## Consequences

- Each release vX.Y.Z from the first one after this ADR carries signed adapter archives; v3.0.0 and earlier get them only by a dispatch from `main` once this workflow is there.
- Operators can check that a runner host and the adapter host run the same build (`schoty-agent version`); the adapter does not yet refuse a wrapper of another version.
- The IPA stays off in nightly; turning it on is the operator's call (variable or input), recorded in AGENTS.md when the freeze lifts.
- No server, API, schema or iOS change.
