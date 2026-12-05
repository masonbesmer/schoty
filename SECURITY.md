# Security policy

## Reporting a vulnerability

Report privately through GitHub: on https://github.com/masonbesmer/schoty open **Security › Report a vulnerability** (a private security advisory), once private vulnerability reporting is enabled on the repository.

Until it is enabled, open a public issue titled "Security contact request" with no details of the vulnerability; the maintainer will arrange a private channel. Never put vulnerability details in a public issue, discussion or pull request.

Include:

- the affected component (server, web app, iOS app, agent adapter, plugin SDK) and version (image tag, `git describe --tags --always`, or iOS version and build);
- steps to reproduce, or a proof of concept, against your own installation;
- the impact you see (what an attacker gains, and what access they need first);
- any logs, with tokens, passwords, keys and personal data removed.

Do not test against installations you do not run, and do not send backups, exports or secrets.

## Supported versions

Security fixes go into the latest minor release only. Upgrade to it along the supported paths in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md); older releases do not receive fixes.

## Release images

Release images on `ghcr.io/masonbesmer/schoty` are signed with cosign keyless signing by this repository's `publish-image` workflow and carry signed SBOM and provenance attestations. Verify them as [docs/INSTALL.md](docs/INSTALL.md) ("Images, architectures, and offline installs") shows before running them; an image that fails verification did not come from this repository's workflow.

## What to expect

- Acknowledgement within 3 business days.
- Fix targets after confirmation: critical 7 days, high 30 days, medium 90 days, low in a later release. A fix that changes a contract may take longer; you will be told why.
- Coordinated disclosure: the advisory is published with the fixed release, crediting you unless you prefer otherwise.
- No bug bounty.
