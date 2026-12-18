# ADR 0142 — CSV import places issues in any status and milestone, reads Markdown, and says what will run

- Status — Accepted
- Date — 2026-12-17
- Amends — ADR 0058 (Status, Values, Unknown status), ADR 0105 §1 (closed milestones), ADR 0118 §1 and ADR 0129 (the description column is Markdown again)

## Context

QA report 419a3f8a found that a Schoty export did not import back into its own project when issues sat in a closed milestone or in a status the workflow reaches only in several steps (A08-6: 36 of 126 rows failed with `milestone_closed` and `status_unreachable`); that automations run on imported rows and change what the file said without the preview saying so (A08-7); that descriptions written in Markdown were stored as literal source (A17-11); that a header cell with spaces around it could be mapped but not previewed (A08-1); and that a semicolon- or tab-separated file showed as one column with no hint (A08-5). The owner decided: an import is not a workflow move and places issues directly in any status and milestone, open or closed, and the preview says so; the preview says automations run; descriptions are parsed as Markdown with the MCP parser (ADR 0140).

## Decision

1. **Status.** A row's status (by name or id, any letter case) must be one of the bound workflow's statuses. The issue is created through the normal create path and then placed in that status directly (`moveDirectly`, audit `issue.transitioned`, quiet as in ADR 0105): transitions, their conditions and validators do not apply. A status the workflow does not have is `status_unreachable` ("is not a status of this issue type's workflow"); `statusFallback: initial` imports such a row at the initial status and reports `statusFallback: true`.
2. **Milestone.** Any milestone of the project, open or closed, by name in any letter case; `milestone_closed` is no longer a row error. An unknown name stays `unknown_milestone`. Elsewhere (issue edits, bulk edit) a closed milestone is still refused.
3. **Description.** The `description` column is Markdown, parsed with `richtext.FromMarkdown` (ADR 0140); the export writes it with `richtext.Markdown`, which now escapes only characters that would read as Markdown, so plain text exports nearly unchanged, formatting survives a round trip, and the round trip is exact. Mentions export as `@Name` text and issue references as their key.
4. **Headers.** Mapping and field-mapping keys are trimmed as the file's headers are; two keys that trim alike are `invalid_mapping`. The web trims headers it reads.
5. **Preview.** The import page says rows go straight to the status and milestone the file names, that descriptions are read as Markdown, and, once previewed, that the project's automations run on each new issue and may change assignees, labels, dates or status. A file whose header row is a single column holding semicolons or tabs gets a line saying Schoty reads comma-separated files.

Authorization is unchanged: contributors and above import (ADR 0058), within the workspace and project of the route.

## Consequences

- A Schoty export imports back into its project whatever the issues' statuses and milestones.
- A contributor can import issues into statuses that a workflow condition or validator would not let them reach by a move; workflow rules govern moves of existing issues, not where an import records work to stand. Projects that rely on a transition rule as a control should keep imports to managers by granting contributor access deliberately.
- Text in a CSV description that happens to be Markdown (`**x**`, `# x`, a leading `- `) is now formatted.
