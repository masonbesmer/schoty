# ADR 0160 — Settings forms never overwrite what they cannot show

- Status — Accepted
- Date — 2026-12-18
- Amends — ADR 0015 (project type bindings), ADR 0034 (issue templates), ADR 0053 (listing of plugin identities)
- Evidence — release QA report 419a3f8a, findings A07-1 (Major M3) and A04-1 (Major M5)

## Context

Two settings forms replaced server state they had not loaded or could not edit. A project manager may not list workspace
field definitions (403), so the project type form rendered no field table and sent `fields: []`, removing every binding,
required flag and default of the type. The template form showed the rich description as flattened plain text and had no
field-value inputs, yet sent the flattened text and no `customFields`, so a rename flattened the description and dropped
the field values (PUT replaces).

## Decision

1. `ProjectIssueTypeInput.fields` is optional. Left out, the server changes only `active` and keeps the bindings; given
   (an empty list included), it replaces them as before. The web form sends `fields` only for the list it showed: every
   workspace field for owners and admins, the type's bound fields (from the project's own type list, which already
   carries their definitions) for project managers, and nothing while the list loads. Defaults, which the form does not
   show, are sent back unchanged.
2. The template form sends a description or field values only when the person changed them. A description stored as
   rich text is kept unless the person chooses to replace it with plain text; field values the form cannot show are sent
   back as stored. The template API is unchanged.
3. Settings tells a plugin's service identity apart from people (A03-3, A03-4, A10-6, A10-12; ADR 0053 unchanged):
   `ServiceIdentity.plugin` is true for an identity an installed plugin manages, and `ProjectGrant.pluginName` names the
   plugin whose identity holds a grant. Access grants show such a grant as the plugin's, with no role menu or Revoke, and
   offer no plugin identity as a grant target or automation "Run as". The identity of an uninstalled plugin stays as the
   tombstone ADR 0053 requires but is no longer listed by `GET …/service-identities`.
4. Names that pickers show alone are unique in any letter case, like field names (ADR 0122): the choices of a select field
   (422 `invalid_definition`), issue types, workflows, Git connections, service identities and a project's pipelines
   (409 `name_taken`, "Another … has this name."). The check runs on create and rename only; names already duplicated stay
   until someone renames them, so no migration renames data. Refusals of a field definition name the input and the limit
   (`DefinitionError`, with a field error), and a bad Git branch template answers 422 `invalid_branch_template`. Token
   expiry and scopes, a refused model-provider URL and an agent missing a pipeline capability carry a field-error message
   that says what is allowed.
5. A workflow that conflicts with a field change or a type binding (409 `incompatible_workflow_binding`) says what is in
   the way: the workflow by name, and the field rule or the issue status that does not fit. Field errors that carry a
   message keep the problem's generic title, so clients that show field errors (the web does) show the specific reason.

## Consequences

Older clients that always send `fields` behave as before. The Swift SDK was not regenerated (iOS freeze); see
docs/IOS-DEBT.md.
