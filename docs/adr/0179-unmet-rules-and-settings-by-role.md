# ADR 0179 — What a status change still needs, workflow drafts, and controls by role

- Status — Accepted
- Date — 2026-12-22
- Amends — ADR 0055 and ADR 0155 (failed rules), ADR 0084 (quick add in a status group), ADR 0089 (the status popup),
  ADR 0043 and ADR 0046 (rule and pipeline drafts), ADR 0015 (field defaults), ADR 0035 (resuming a rule)

## Context

The pre-release QA of `develop` f275947 found that a workflow said what a status change needs only after it was refused, and
then without naming the field or counting the approvals; that quick add could not reach every status; that a workflow's draft
could not be dropped; and that several pages offered changes the server always refuses, to viewers, guests, members and, in
an archived project, managers.

## Decision

1. **Unmet rules.** `UnmetRule` names a rule that is not met: its kind, for a field rule the field's id and name, for an
   approvals rule how many are needed, how many count for the caller now and whose. `GET …/transitions` lists them on each
   offered transition (its validator) and each unavailable one (its condition); a refused transition lists them all in the
   problem's `unmetRules`, beside `failedRules`, which is unchanged. Only callers who may change the issue get them. They never
   carry a stored value, and inside a "not" only the kind is said, since the rule asks for the opposite of its parts.
2. **Routes.** `GET …/transitions?to=<status>` adds `route`: the shortest run of defined transitions there whose rules all
   pass for the caller, entering Done and Canceled only at its end, or the rules that stop them. The "+" of a status group
   follows it. Without a route the issue stays in its first status and the message says why; before, it was moved as far as a
   guess from the categories got.
3. **The status popup and the Change status dialog** list statuses by category, then in the workflow's order, each named first
   and its transition after it. A transition that only lacks field values can be picked and asks for them there; they are sent
   with it. One that would be refused is off, with the reason on its own line. The board's transition dialog does the same,
   except that it does not ask for fields. A refused board move shows over the page, naming the issue.
4. **Statuses are listed by category** in every picker, popup and select. Statuses cannot be reordered or coloured in the
   editor in this release.
5. **Workflow drafts.** `DELETE …/workflows/{workflow}/draft` drops the draft of a published workflow; its versions and its
   name stay. Workspace owners and admins, with `If-Match` and a recent sign-in. A workflow never published answers 409
   `workflow_draft_conflict`. The editor keeps "Open transitions", which applies at once, apart from the draft, and names the
   projects and types it affects before it changes.
6. **One place decides what a project's page offers** (`may` in the web client): change issues, manage, or configure, from the
   reader's capabilities and the archived state. It only hides controls. Every request is still checked by the server.
7. **A pipeline or rule is published only when its draft differs** from the live version; the web client turns Publish off.

## Not in this release

- **Pipelines cannot be deleted.** The application's database role may not delete them, and runs keep pointing at their
  versions. Contributors read published pipelines only to choose one for a run; there is no page for them.
- **Default values of fields per project type** (ADR 0015) are kept by the web client and set only through the API.
- **Occurrences during a pause are not recorded.** Resume starts with the next date (ADR 0035); only dates missed while the
  server was down are skipped and can be caught up on. The web client says so.

## Consequences

- Additive API: `Problem.unmetRules`, `AvailableTransition.unmetRules`, `UnavailableTransition.unmetRules`,
  `WorkflowTransitionPage.route`, the `to` parameter, `GrantableUser.kind` and the draft's DELETE. No schema or migration change.
- A custom field that was turned off is left out of a filter in an address, with a note, instead of failing the whole list.
