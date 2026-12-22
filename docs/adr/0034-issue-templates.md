# ADR 0034 — Issue templates

- Status — Accepted; amended by ADR 0174: an explicit null start or due date also wins over the template
- Date — 2026-12-03

## Context

v0.2 adds issue templates per project and type (docs/14-v0.2.md, V2-1). docs/05 says subtasks must not inherit private field values "without explicit template", and docs/02 lists `issue_templates` as a later table. Templates also feed recurring issues (V2-2).

## Decision

- **Storage.** `issue_templates` holds the values a person would send to `createIssue`: name, type key, title, description (canonical editor JSON), priority, assignee and label ID arrays, typed field values (the `IssueFieldValues` JSON), and optional start/due offsets in days. Arrays are not foreign keys: a template is a saved request, not a relationship the database keeps alive.
- **Validation at use.** `createIssue` with `templateId` loads the template of the target project and fills only the values the request left out (an explicit empty list or null date wins). The merged request then runs the normal create path, so a label that no longer applies, an assignee who lost project access, or an unbound field fails with 422 instead of being dropped silently. Saving a template validates the type binding, references, offsets, and document so administrators see problems early, but that check is advisory.
- **Authorization.** Listing and reading require permission to create issues in the project (readers without it get 403, people without the project 404). Creating, replacing (`PUT`, `If-Match`) and deleting need project administration on an active project. A template of another project is "unknown" (422 on `templateId`), so templates never cross projects.
- **Events.** Changes emit `project.template_created|updated|deleted` on the project resource, delivered to people who can create issues there. Deleted rows need no lookup at delivery.
- **Offsets.** Offsets count from a base date: today in UTC for interactive creation (clients prefill the local date), the occurrence date for recurrence.
- `title` on `IssueCreate` is now optional; the server still requires a non-empty title after the template is applied.

## Consequences

- Templates are exported once V2-8 adds them to the export allowlist.
- A recurrence rule references its template with a foreign key; deleting a template in use returns 409 `template_in_use`.
