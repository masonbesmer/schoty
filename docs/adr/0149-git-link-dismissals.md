# ADR 0149 — An unlinked Git object stays unlinked

- Status — Accepted
- Date — 2026-12-17
- Amends — ADR 0032 (GitHub integration: links by issue key), ADR 0039 (GitLab and private hosts)

## Context

A pull request or commit whose title, branch or message names an issue key is linked to that issue by the webhook and the poller (`source: key`). "Unlink" deleted the link row and kept nothing, so the next delivery or poll matched the key again and recreated the link (QA 419a3f8a A11-2). A wrong automatic link, such as a pull request that only mentions another issue, could not be removed in Schoty.

## Decision

- New table `git_link_dismissals` (workspace, issue, repository, kind, remote id; RLS tenant isolation; `SELECT, INSERT, DELETE` for the app role), migration `00141`. It cascades with the issue and the repository.
- `DELETE …/issues/{issue}/git-links/{link}` deletes the link and records its object as dismissed for that issue in the same statement.
- The key match (webhook, poll, manual refresh) skips a dismissed object for that issue. Other issues the same object names are linked as before.
- Linking the object explicitly (`POST …/git-links`, or creating a branch) removes the dismissal, so key updates apply again.
- Dismissals are not exported: links are not imported either (ADR 0058 import skips them), so a dismissal would have nothing to apply to.

## Consequences

- Unlink means "not this issue" until someone links the object again by hand. The audit entry `issue.git_unlinked` is unchanged.
- No API or contract change.
