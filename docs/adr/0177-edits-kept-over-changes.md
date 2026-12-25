# ADR 0177 — Edits kept over other people's changes, and attachment names in Activity

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0191 (the conflict notice is a warning with two equal choices); ADR 0193 §14 (a settings
  form says a conflict once)
- Amends — ADR 0085 (description conflicts), ADR 0111 (activity content), ADR 0088 (template values)

## Context

docs/04 says a conflict keeps the local draft and never overwrites silently. QA of f275947 found places where the web broke that. Board card popups sent the version of an issue view closed earlier and failed until it left the cache. View settings and Edit columns sent the version of the last refetch, so they undid a change the person never saw. Project settings were rebuilt on every new project version, which dropped what was typed in the rule, pipeline and template editors below. A change of any other field stopped the description's autosave.

## Decision

1. **A save says what it started from.** An editor keeps the version it opened with, or one it rebased on, and sends that in `If-Match`; never the version of whatever was fetched last.
2. **Another field is no conflict.** After a 412 the web reads the issue again. When nothing the patch sets has changed since the edit began, it sends the patch again with the new version (`conflict.ts`, at most twice). A change relative to the issue (one assignee more) is made again from the new version. Comments, attachments and relations replace nothing and are sent again in the same way (`atLatest`).
3. **The same thing changed: the person chooses.** Nothing is saved; the edits stay on screen with "Save my edits over the newer version" and "Discard my edits and load it" (`Conflict.tsx`). A one-field dialog says what the field is now, and a second Save replaces it.
4. **Editors outlive refetches.** Forms are keyed by what they edit, not by its version. `useEdits` takes in a new version when nothing was typed or only something else changed. Projects, rules, pipelines and the workflow draft use it.
   What this tab saved itself since is no conflict either, also when the issue was closed and opened again in between, and nor is a mentioned issue's new title or status. A property (priority, dates, milestone) is saved from the issue as it was when it was picked, so trying a failed save again asks too; assignees and labels are put on or taken off the list as it is by then.
5. **Leaving asks.** Rule, pipeline, dashboard, workflow and issue type edits ask before a link, Back, reload or sign-out drops them (`useLeaveGuard`). Edit comment asks before it closes over a changed text. Titles, descriptions, comments and custom field values not saved yet are kept for the tab instead, and only leaving the page asks.
6. **An issue trashed while open** shows the text typed on it and not saved, for copying, and Restore to those who may use it.
7. **Attachment names in Activity.** `attachment.created` and `attachment.deleted` entries record one change `{"field": "attachment", "to": <file name>}`. It is the one content value Activity stores: everyone who reads the issue saw the name in its list, and without it the entries of several files cannot be told apart. It stays after the file is deleted. Older entries keep the bare phrase. The audit log is unchanged.
8. **Template values are shown.** The New issue dialog shows everything a template sets, a start date and field values included, and sends what it shows. A chip the person set keeps its value when the template changes.

## Consequences

- Two people changing different fields of one issue at once both succeed. Two changing the same field are asked, as before.
- The server is as strict as before: every write still needs the current version.
- No migration: `issue_activity.changes` exists since ADR 0111.
- iOS: a field it does not know reads as a plain edit (docs/IOS-DEBT.md).
