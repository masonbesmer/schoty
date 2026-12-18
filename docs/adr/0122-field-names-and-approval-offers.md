# ADR 0122 — Custom field names are unique; inactive fields and approvals are offered only where they apply

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0015 (field names; how the web shows an inactive field) and ADR 0113 (§2: what the Approvals page and the issue menu say)

## Context

The QA run of 2026-12-15 afternoon (agent A07b) found:
- A07b-2 (Minor): several custom fields could share a name, also in another letter case. The name is all that the Filter menu, Group by, a project's "Use X on Task" table and the workflow editor's "X is filled in" rules show, so such fields cannot be told apart. Milestone names became unique in any letter case in ADR 0106.
- A07b-1 (Minor): the issue view offered an inactive field as an editable input; saving a value was refused with "Custom fields.<uuid> was refused (not_applicable)". ADR 0015 says an inactive field keeps its value readable and clearable and takes no new one.
- A07b-5 (Question): fields can only be deactivated, not deleted. ADR 0015 chose this; the settings did not say so.
- A07b-6 (Question): the Approvals page lists issues the person will move themselves, although their own approval never counts for their own move (ADR 0055), and the issue's "…" menu offered Approve on issues whose workflow needs no approval from their status.

## Decision

1. **Unique field names.** A custom field's name is unique per workspace in any letter case: a unique index on `(workspace_id, lower(definition->>'name'))`. Creating or renaming a field to a taken name is 409 `field_name_taken`. Migration 00086 first renames existing duplicates the way migration 00072 did for milestones: the oldest field (by id) keeps its name, each later one gets " (2)", " (3)", … (the first number no other field of the workspace has in any case, the name shortened to 100 characters) and a new version. Down drops the index and keeps the new names. A workspace archive made before this change that still holds two such names is refused on import, naming the index, like any other constraint; rename one and export again.
2. **Inactive fields in the issue view.** An inactive field is shown only on an issue that has a value for it, labelled "(inactive)", read-only with a Clear button; the New issue dialog does not show it. A refused custom field value reads "A custom field is not used on this issue's type or is inactive." instead of the field id.
3. **No deletion.** Unchanged (ADR 0015): values stay. Settings › Types and fields says so, and that renaming an inactive field frees its name.
4. **Approve where it applies.** `WorkflowTransitionPage.approvalsNeeded` (optional, additive) is true when a defined transition from the issue's current status has an `approvals` rule. The web's issue menu offers Approve only then (Withdraw approval stays whenever the person has approved). The Approvals page keeps ADR 0113 §2 (it does not guess who will move the issue) and says that an approval counts only for someone else's move.

Options not chosen: leaving the person's own issues off the Approvals page (the server cannot know who will perform the transition, and a creator is often not the mover); refusing duplicate names only in the web (the API and imports would still create them).

## Consequences

- Scripts that create fields with a name already in use get 409 and must pick another name.
- Contract change additive: the problem code `field_name_taken` and the optional `approvalsNeeded`. iOS: docs/IOS-DEBT.md.
- Tests: `TestFieldNamesMigration` (upgrade with duplicates), `TestFieldNamesUniqueAndApprovalsNeeded`, `api.test.ts`, e2e `qa3-g1.spec.ts`, `v21.spec.ts` (Approve no longer offered on the built-in workflow).
