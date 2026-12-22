# ADR 0037 — In-app and email notifications

- Status — Accepted
- Date — 2026-12-03

## Context

docs/08 asks for a unified inbox for assignments, mentions, reviews and updates, notification preferences, read/unread, reauthorization at delivery, deduplication, no stale sensitive payload, and optional SMTP. docs/03 lists notifications among the surfaces that must not leak across projects or organizations. Push notifications are later (v0.5).

## Decision

- **What creates a notification.** Four kinds, written in the same transaction as their cause: `assigned` (people newly added as assignees, including at creation and by templates, bulk edit and recurrence), `mentioned` (people newly mentioned in a description or comment), `commented` (the issue's creator and assignees when someone comments, except people mentioned in that comment), `status_changed` (creator and assignees on every workflow transition, including board moves and bulk edits). Reviews arrive with releases and agents later.
- **Who receives it.** Never the actor. Only people who can read the issue at that moment, by the normal project rules. `UNIQUE (org, recipient, kind, cause)`, where the cause is the issue plus the transaction ID, so a second hook in one transaction cannot duplicate a notification. Idempotent replays do not re-run mutations, so they create nothing.
- **Preferences.** Per user, organization and kind: in-app and email. Defaults: in-app on for all kinds; email on for `assigned` and `mentioned`, off for `commented` and `status_changed`. A kind with both channels off creates nothing.
- **Reading.** `/orgs/{org}/notifications` lists the caller's in-app notifications on issues they can read now (non-trashed, readable project); unread counts use the same filter. A notification on an issue the caller lost access to disappears from the list and the count, and marking it is 404. Rows carry IDs only; issue key and title are joined at read time, so nothing stale or private is copied.
- **Real time.** `notification.created` is delivered only to the recipient, after the same project check. So are `notification.read_changed` (mark read or unread; resource the notification) and `notification.all_read` (mark all, or several at once, ADR 0178; resource the recipient's user id, delivered to that user only), so the recipient's other tabs and devices update the inbox and badge (QA A09-3).
- **Email.** Optional. With `SCHOTY_SMTP_URL` (smtps:// or smtp:// with mandatory STARTTLS; plain only for a loopback relay; certificates always verified), `SCHOTY_SMTP_FROM`, and a password from `SCHOTY_SMTP_PASSWORD_FILE`, notifications whose recipient wants email are marked `pending`. A River job every 15 seconds finds pending rows (`pending_notification_emails`, SECURITY DEFINER, identifiers only), rechecks active membership, project access, trash, and the preference inside the organization scope, then sends a plain-text message with the actor's name, the kind, the issue key, title and a link: never descriptions or comment text. Sending is at least once; a 5xx reply, an invalid address, or five failures marks the row `dropped`. Without SMTP nothing is queued and clients see `emailAvailable: false`.

## Consequences

- Notification volume follows activity; there is no digest yet.
- Titles appear in email; administrators who consider titles sensitive should not configure SMTP.
- Retention is not yet configurable; notifications stay until their organization is deleted.
