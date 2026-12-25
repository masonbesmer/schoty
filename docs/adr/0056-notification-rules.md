# ADR 0056 — Notification rules and issue watching

- Status — Accepted; amended by ADR 0105: an issue's creator does not participate in it when an `issue_unfollows` row says so (CSV import's "Don't follow imported issues")
- Date — 2026-12-04
- Amended by — ADR 0194 (a refused notification setting is said in a message that stays, and no longer above the table)

## Context

V7-2 (docs/20 "Notification rules") lets people choose how much they hear about each project and follow single issues. Notifications are written in the cause's transaction by one fan-out (ADR 0037) that skips the actor, rechecks read access and applies per-kind channel preferences (in-app, email, push; ADR 0051).

## Decision

- **Levels.** Table `notification_rules` (organization, user, project, `level` `participating`|`all`|`mute`). No row means `participating`, today's behaviour. `all` adds the people with that level to the recipients of `created` (new kind, in-app only by default), `commented` and `status_changed` for every issue of the project. `mute` drops every kind except `mentioned`, `assigned` and `approval` (agent approval requests are addressed to the person, like assignments) for that project, so it also drops `approved`, `automation` and `agent`.
- **Watching.** Table `issue_watchers` (organization, issue, user). Watchers join the recipients of `commented`, `status_changed` and `approved`; mute still wins.
- **One fan-out.** Recipients are gathered as before (creator and assignees, plus watchers and `all` people), then `notify` checks for each one, in order: not the actor, can read the project now (the same rules as everywhere, `access.ProjectFromRow` on the same facts as `ListProjectAccess`), not muted for a kind other than `mentioned`/`assigned`/`approval`, channel preferences. These facts, the mute rule, the preferences and the user kind come from one query per call (`ListNotificationRecipients`, kept beside `ListProjectAccess`), so a call costs two lookups plus three writes per notification (row, outbox event, its job) however many people follow the project. `created` skips the new issue's assignees and mentioned people, who get `assigned`/`mentioned`.
- **Endpoints.** `GET /orgs/{org}/me/notification-rules` lists the caller's own rules for projects they can read now (rules for projects they lost stay stored but are not listed). `PUT …/projects/{project}` (`{level}`; an unknown level is 422 `validation_failed` with field `level` code `invalid_level`) needs read access to the project, else 404. `DELETE` (204) removes the caller's stored rule for that project id even when they can no longer read it; without a stored rule it needs read access like PUT (404 otherwise), so it reveals nothing about projects the caller cannot see. `GET/PUT/DELETE /orgs/{org}/issues/{issue}/watch` return `{watching}` and need read access to the issue (unreadable, trashed or other organization 404); PUT and DELETE are idempotent. There is no endpoint for another user's rules or watches. None of these operations is in `tokenOperations`, so API tokens get 403 `token_not_allowed`, like notification preferences.
- **Cleanup.** Both tables reference `org_memberships` with `ON DELETE CASCADE`: leaving or removal from the organization deletes the person's rules and watches. Losing project access (team removal, grant revoked, demotion to guest) keeps them; they produce nothing while the person cannot read the project and resume if access returns. Issues and projects deleted for good cascade too.
- **No audit.** Like notification preferences, rule and watch changes are personal settings: no audit record, activity or outbox event.
- **Schema.** Migration `00044_notification_rules.sql`: both tables with tenant RLS (`SELECT, INSERT, UPDATE, DELETE` on rules; `SELECT, INSERT, DELETE` on watchers), indexes `(org_id, project_id)` on rules and `(org_id, user_id)` on watchers and, for the membership cascade of ADR 0055, on `issue_approvals`, and `created` in the notification kind constraints. No triggers. Both tables are in `ExportExcluded` with notifications and preferences ("personal inbox state and notification settings").

## Consequences

- A muted project also silences automation notices and agent run reports about its issues; agent approval requests still arrive.
- The batched recipient query repeats the access facts of `ListProjectAccess`; a change to project access rules has to change both (the access-lost tests fail otherwise).
- Rules and watches survive a temporary loss of project access; delivery stays limited to readers because the check runs at write time and the inbox rechecks on read.
- Web (V7-6) and iOS (V7-7) add the levels and the watch toggle; both already label the `created` kind.
