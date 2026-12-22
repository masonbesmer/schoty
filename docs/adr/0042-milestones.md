# ADR 0042 — Milestones and releases

- Status — Accepted; amended by ADR 0174: only an open milestone can be released, so a release date and name are not rewritten; by ADR 0106: names unique in any letter case (migration 00072), a release-notes introduction (migration 00073), canceled issues listed in the release notes; by ADR 0118: release notes list a done issue once, under its done sub-issues
- Date — 2026-12-03

## Context

docs/10 lists releases/milestones for v0.3. docs/15 V3-4 defines them per project, with issue assignment in every edit path, filters, release notes, and export.

## Decision

- Migration 00027 adds `milestones` (project-scoped; name unique per project; plain-text description; optional start and target dates; `open`/`closed`; `released_at` and `release_name` only when closed) with forced row-level security, and `issues.milestone_id` with a composite foreign key `(org_id, project_id, milestone_id)` so an issue can only point at a milestone of its own project. Moving an issue to another project clears it.
- Project readers list and read milestones; project administrators create, replace (PUT with `If-Match`), release, and delete. Release closes the milestone and records the time and optional name; reopening clears the release. Deleting clears the milestone from its issues first, each as a recorded `issue.updated` with a new version, so clients and audit see the change.
- Issues take `milestoneId` on create, update (`NullableMilestoneUpdate`), and bulk edit. Only an open milestone can be newly assigned (`milestone_closed`); an issue already in a milestone that was closed keeps it on unrelated edits.
- Progress counts non-trashed issues by their workflow status category (done, canceled), the same rule as the personal dashboard. Release notes are generated CommonMark: done issues grouped by type name, open issues under "Not included", canceled issues left out; text is escaped like the issue Markdown export.
- Filter kind `milestone` (by id) works in queries and saved views; a milestone in a project the caller cannot read is an invalid filter, like labels.
- `project.milestones_changed` events go to project readers. Milestones are exported before issues and imported with new ids.

## Consequences

- Milestones are not shared across projects; a cross-project release needs a milestone per project.
- Release notes list at most 2,000 issues.
