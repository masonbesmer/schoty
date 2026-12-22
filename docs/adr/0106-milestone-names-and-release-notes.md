# ADR 0106 — Milestone names in any case and release-notes introduction

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0042 (milestones: name uniqueness, release notes)
- Amended by — ADR 0118 (§7, as amended 2026-12-17: release notes list a done parent and leave out its done sub-issues)

## Context

The QA run of 2026-12-14 found milestone names unique only in exact case ("Release 1.0" next to "release 1.0", A08-6; a server check added by the QA fixes refuses new ones but the index did not), and release notes that cannot be edited, show `-\>` for a typed `->`, have no blank line before the second heading, and leave canceled issues out without a word (A17-8). The owner decided on 2026-12-14 to implement the recommendations: a case-insensitive unique index with a migration that renames existing duplicates, an optional release-notes introduction on the milestone, and the small generator fixes.

## Decision

1. **Names.** Migration `00072_milestone_names_any_case` keeps the oldest of names that differ only in case and renames each later one to `name (n)`, the first n from 2 that no milestone of the project has in any case, shortened so the name stays within 100 characters, with a new version; then it replaces the exact unique constraint with a unique index on `(workspace_id, project_id, lower(name))`. A name differing only in case from another milestone's is 409 `milestone_name_taken` from the index (the earlier pre-check is gone); a milestone can still recase its own name. Down restores the exact constraint and keeps the new names.
2. **Introduction.** Migration `00073_milestone_release_notes` adds `milestones.release_notes` (text, default empty, at most 10,000 characters). `Milestone.releaseNotes` returns it; `MilestoneInput.releaseNotes` and `MilestoneRelease.releaseNotes` set it (trimmed; longer or with NUL is 422 `invalid_release_notes`). Omitted keeps the stored text, so existing clients that PUT without it do not clear it; empty clears it. Project administrators write it, like the rest of the milestone; readers of the project read it. The web edits it in the milestone form and in the Release dialog.
3. **Release notes.** The generated CommonMark is: the title, the release date, the introduction verbatim (it is the administrators' own Markdown, raw HTML included: whoever publishes the copied notes somewhere that renders HTML sees it rendered there), the escaped description, done issues grouped by type, then `## Not included` (open issues) and `## Canceled` (canceled issues, previously left out). Every heading after the first follows a blank line. Plain text (titles, type names, the description) is escaped as before except `>`, which is escaped only at the start of the text, where it would start a block quote; `<` stays escaped, so no HTML can form. The issue Markdown export uses the same escaping.

## Consequences

- After the upgrade, milestones that were case duplicates carry a " (2)"-style suffix; issues keep their milestone (the id does not change). Clients holding the old ETag of a renamed milestone get 412 and reload.
- Contract (additive): `releaseNotes` on `Milestone`, `MilestoneInput` and `MilestoneRelease`; the release-notes description says canceled issues are listed. iOS can ignore the field until it edits milestones (docs/IOS-DEBT.md).
- The web's release dialog also lists issues of the milestone whose sub-issues are all done while they are still open (QA A17-7, using `childCounts`), each with a one-click move to done; that needs no server change.
