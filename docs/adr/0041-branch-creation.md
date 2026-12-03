# ADR 0041 — Branch creation

- Status — Accepted
- Date — 2026-12-03

## Context

docs/08 allows branch write permission "only for later explicit feature, never broad admin", with "configurable branch name templates (safe sanitization)". docs/15 V3-3 schedules it for v0.3.

## Decision

- Migration 00026 adds `git_connections.branch_creation` (default off) and `branch_template` (default `{key}-{title}`, must contain `{key}`), and allows `branch` links (`remote_id` is the name, `^[A-Za-z0-9._/-]{1,100}$`).
- Turning branch creation on is a connection update by an organization owner or admin and needs recent authentication; it is audited with the template. The credential then needs write access (GitHub Contents write; GitLab `api` scope and Developer role). Schoty never asks for more than that.
- Templates allow letters, digits, `.`, `_`, `-`, `/`, and the placeholders `{key}`, `{title}`, `{type}`; `..` and `//` are refused. Rendering keeps the issue key's case (so pull requests from the branch link back by key), turns title and type into lower-case ASCII slugs, shortens the title to fit 100 bytes, tidies separators left by empty placeholders, and applies git's ref-name rules. A name typed by the user must pass the same rules.
- `GET /issues/{issue}/git-branches?repositoryId=` returns the suggested name and whether creation is on; `POST` creates the branch from the repository's default branch (or a named base) through the provider (GitHub: read the base ref, create `refs/heads/<name>`; GitLab: create branch) and records a `branch` link with the head SHA and the branch URL. Both need contributor access to the issue's project and a repository mapped to it. An existing branch is 409 `git_branch_exists` with no change; creation off is 409 `git_branch_creation_disabled`. The host call happens outside a transaction; access is checked again before the link is written, with `issue.git_branch_created` audit and the usual link event.
- Branch links are not polled or refreshed; pull requests opened from the branch link through their key as before.

## Consequences

- Schoty cannot delete branches; removing a branch link changes nothing on the host.
- Browser evidence uses a fake GitHub host (`cmd/fakegit`, `deploy/compose.fakegit.yaml`) on a private Compose address with its own CA, trusted through `SCHOTY_GIT_PRIVATE_HOSTS` and `SCHOTY_GIT_CA_FILE`, which also exercises B02 in a real deployment shape.
