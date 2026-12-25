# ADR 0193 — Shell, Account, Settings and instance administration

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0054 and ADR 0180 (audit rows, service identities in Members, `/admin`), ADR 0102 (sessions), ADR 0104
  (the question before a workspace is deleted for good), ADR 0133 (settings layout), ADR 0168 (navigator), ADR 0171
  (unknown workspace, loading frames), ADR 0175 (search results, palette), ADR 0177 (one message for a conflict)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R01, R07, R07b, R08, R08b, R12

## Context

Settings had grown page by page: some opened with a form, some with a list; several had two or three filled buttons, and
each row of six pages ended in red words. The navigator had three text edges. Account was one column of 4,900px with
every session of the past months in the middle.

## Decision

1. **A settings page is: heading, what it is for, the list, the form.** At most one filled button: the create submit
   where the page has one list, the Save where one item is open. Where a page has two lists with a form each, none. The
   form for a new project, workflow, service identity or plugin is hidden while an item is open and keeps what was typed
   in it; an outlined button (New …, Install a plugin) leads back to it, for projects and workflows with a plus, at the
   end of the heading row. **In an editor the filled button is the next step.** In an open automation rule or pipeline
   that is Save draft, and Publish once the saved draft has no problems and differs from the live version. In a workflow
   it is Save draft, and Publish while its preview is open and nothing is typed. The other of the two is outlined, and
   so are the create buttons of a project's lists and the Save of an editor that opens under a row (ADR 0197). Save
   project is filled on the same page, but screens away.
2. **Outside Settings a create form that is always open has an outlined submit** (Dashboards, Labels, `/admin`).
3. **Create submits a form that makes an object; Add attaches or adds a part.** So: Create provider, agent profile,
   connection, type, label; Add column, stage, repository, relation.
4. **A page's parts load together** (in an open project's settings the first ones: a part far below may still have a
   loader of its own), and an empty list says "No … yet." in one muted line.
5. **Account**: Appearance and Password first, workspaces last. Sessions shows this one and the five latest, with Show
   all (n); Sign out all other sessions is in its heading row. Revoked and expired API tokens are behind a button that
   counts them.
6. **A secret shown once takes focus and comes into view**, and says what it is.
7. **Members**: Invite people, in the heading row, leads to the form under the table, which is there also when the open
   invitations cannot be read. A service identity's internal address is not shown. The audit log has fixed columns, one
   line a row where there is room, and shortened ids.
8. **Instance administration is 72rem wide** and also in the account menu. **Settings sections, epics, runs and a view's
   Calendar and Timeline have tab names of their own.**
9. **An automation rule's graph opens at 85% or more, from its trigger**, and not fitted whole. The fit button still
   shows all of it.
10. **Navigator**: icons on one centre (28px) and text on one edge (48px). The workspace tile is neutral: accent is for
    New issue. In the phone menu, and in the drawer of a window 500px or shorter, Settings and the account stay in view
    at the foot.
11. **Reconnecting… never adds a row to the top bar.** The upgrade notice is counted in the shell's height.
12. **An address of a workspace that does not exist or is not open to the reader has its own page**, with a way to one
    that is.
13. **Search results** are columns where there is room; the palette's list keeps one height, so its field does not move.
14. **One message for a conflict.** A form whose thing was changed meanwhile says so once (`Behind`,
    `useEdits().refused`): the choice between the two versions when the edited values differ, else one line that nothing
    was saved. No error stands beside it with the same news. A pipeline's Publish stops when the save it starts with is
    refused. In a workflow Save draft is off until the newer draft is loaded; a change of Open transitions alone does not
    stand in the way.

## Alternatives not taken

- Create forms in dialogs behind a button (13 forms, about 23 call sites in the specs): follow-up.
- A section navigation on Account, a picture of the workflow: follow-ups. One matrix for a project's types and fields:
  became two tables with editors under the rows (ADR 0197).
- Readable sentences for audit codes, and automation faults in the words of the page: the first is a question for the
  operator, the second is in the server.
- App-styled messages for an invalid email instead of the browser's: it belongs to every form and needs its own
  decision.

## Consequences

- Creating a second project while one is open takes one more press.
- With nothing typed and nothing to publish, Save draft keeps the fill and is disabled.
