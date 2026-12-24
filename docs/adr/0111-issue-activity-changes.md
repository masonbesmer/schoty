# ADR 0111 — Issue activity names the fields an edit changed

- Status — Accepted 2026-12-18 (operator review); amended by ADR 0177: attachment entries carry the file's name
- Date — 2026-12-14
- Amended by — ADR 0191 (consecutive description edits are drawn as one row)
- Amends — ADR 0093 (activity values), ADR 0086 (Activity)

## Context

An edit to an issue (`PATCH /issues/{issue}`, bulk edit, automation, rescheduling, a parent detached by trash or move, a milestone deleted, a custom field remapped) writes one `issue.updated` activity entry and audit record. The entry carried only its kind, so the issue view's Activity said "Edited the issue" for every one of them; setting a parent and a milestone read as "Edited the issue" three times (QA finding A17-16). ADR 0093 already gives status changes their values ("Status set to In progress") by joining `issue_status_changes` on the issue version.

## Decision

1. **Storage.** Migration `00078_issue_activity_changes` adds `issue_activity.changes jsonb` (nullable; an array of at most 2 KiB). Entries written before it, and every kind other than `issue.updated`, keep NULL. Workspace export and import copy the column with the row (import fills it with NULL from an older export).
2. **What is recorded.** An `issue.updated` entry lists the changed fields in a fixed order: `title`, `description`, `priority`, `startDate`, `dueDate`, `assignees`, `labels`, `customFields`, `parent`, `milestone`, each as `{"field": name, "to": value}`. `to` is kept only where the value is not content: the priority, the date (`YYYY-MM-DD`), the parent issue's id, the milestone's id; a cleared field has no `to`. Title, description, assignees, labels and custom field values are named but never stored here. A field the request set counts as changed even when the value was already that one. A bulk edit records its field changes for each issue (labels and assignees as named fields); a bulk status change stays an `issue.transitioned` entry. Detaching children records `parent` cleared, deleting a milestone records `milestone` cleared, a custom field remap records `customFields`. A workflow publication's status remapping keeps no changes (its status change has its own history row).
3. **Audit.** The same edit's `issue.updated` audit record gains details `{"changes": [field names]}`, names only.
4. **Contract.** `IssueActivity.changes` (optional, array of `IssueActivityChange {field, to?}`) on `GET /issues/{issue}/activity`. `field` is a string, not an enum, so a later field does not break a client: clients show a field they do not know as a plain edit.
5. **Web.** Activity renders each change: "Priority set to **High**", "Due date set to **Jan 15, 2027**", "Start date removed", "Parent set to **KEY**" (the parent's key from the issue cache; "another issue" when the reader cannot open it), "Milestone set to **v2.2**" (the project's milestone list; "a milestone" when unknown), "Milestone removed", "Title changed", "Description edited", "Labels changed"; several changes of one entry are joined with commas. An entry without changes keeps the bare phrase.

## Consequences

- Old entries stay "Edited the issue"; nothing is backfilled (the audit log never recorded the fields).
- Readers learn ids of a parent and milestone in the same project they can already read; no content is added to the activity or audit log.
- iOS: optional field, ignored until the app reads it (docs/IOS-DEBT.md).
