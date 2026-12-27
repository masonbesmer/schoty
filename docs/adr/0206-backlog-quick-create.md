# ADR 0206 — Quick issue creation in the backlog

- Status — Accepted (the owner asked for it in SHOT-4 and approved the plan on 2026-12-27; the details were chosen while building and are not reviewed by him yet)
- Date — 2026-12-27
- Amends — ADR 0084 (quick add closes after Enter; the Backlog mode's empty state)

## Context

SHOT-4: "quick issue creation, jira like. backlog mainly is the area where i want quick issue creation". Until now the only inline way to create
an issue on the Issues page was the small "+" on a status group's header (ADR 0084). It shows only on hover under a fine pointer, opens a title field
at the top of the group, always makes a Task, and closes after one Enter, so ten issues take ten trips to the "+". Jira's backlog has a
"+ Create issue" row at the foot of the backlog: a type picker and a summary field, Enter creates and the field stays for the next one.

## Decision

1. **A row at the foot of the backlog.** In the Issues page's Backlog mode, for people who may change issues in the project (`may(project).edit`),
   the Backlog group ends with a full-width quiet button "Create issue" (accessible name "Create issue in Backlog"). It turns into the composer in
   place. It is also there when the backlog is empty, under the empty state. Read-only members and archived projects get neither it nor the "+".
2. **Where new issues land.** The backlog is in backlog rank (`board_ranks` rank, ascending, nulls last, then id). A new issue has no rank, so it
   comes after every ranked issue and after older unranked ones: at the end, where the composer is. The header's "+" in Backlog mode opens the same
   composer at the foot. In the other modes and groups the composer stays under the group's header, as before, since those lists are newest first.
3. **A type picker.** The composer is a native select of the project's active issue types (shown when there is more than one) and the title. It starts
   with the type chosen last in that project's composer on this device (`schoty:quick-create-type:<project>`, like the groups' fold state), else
   Task. The issue is created with that `type`; in a status group whose status the type's workflow lacks, it goes to that workflow's first status of
   the same category (Backlog stays Backlog).
4. **Rapid entry.** Enter creates the issue and keeps the composer open with an empty, focused title, and announces "Created KEY in <status>." The
   title is disabled only while the request runs. Escape closes it and gives focus back to the button that opened it; leaving it while the title is
   empty closes it too (not for its own controls, the button that toggles it, or a switch to another window).
5. **Several lines pasted.** Pasting two or more non-empty lines into the title asks "Create N issues, one per line?" with **Create N issues** and
   **Paste as one title**. Lines are trimmed, empty ones dropped, each cut at 500 characters, at most 50 issues a paste (the message says how many
   lines were left out). They are created one after another with the chosen type; the button says how far it got, and a refusal stops there, says
   how many were made and keeps the rest for another try.
6. **A refused create.** The title stays, the server's message shows in the composer, and **Open full form** opens the New issue dialog for the
   project with that type and title, where required fields can be filled in. Creating there clears the composer.
7. **Web only.** `IssueCreate` already takes `type`; there is no API, schema or server change.

## Alternatives

- **The composer at the top of the backlog**: new issues would then appear far from where they were typed; Jira puts it at the foot.
- **A type chip with the select popup**: the native select is keyboard and screen-reader friendly, works on phones and needs no popup in a list row.
- **Priority and assignee in the composer**: Jira keeps the inline row to type and summary; the full form has the rest.
- **One request for a pasted batch (bulk create)**: there is no bulk-create endpoint, and 50 sequential creates are quick enough.

## Consequences

- Typing a backlog is Enter after Enter; the composer stays until Escape or the focus leaves it empty.
- The last chosen type is per device, not per person.
- The iOS app has no such composer (IOS-DEBT).
