# ADR 0212 — Snooze and archive notifications

- Status — Accepted (the operator's instruction of 2026-12-29, "Do server changes if needed", to close the limits ADR 0208 left; the
  details were chosen while building and are not reviewed by him yet)
- Date — 2026-12-29
- Amends — ADR 0037 (notifications), ADR 0178 (marking several at once), ADR 0167 and ADR 0208 (the Inbox page)

## Context

The Inbox could only mark a notification read or unread (ADR 0037). Tesler's law, flow, selective attention and the Zeigarnik effect
(docs/ux-laws.md) ask for the two triage moves every mail client has: put something away until later, and be done with it while it
stays findable.

## Decision

1. **Two fields per notification, the recipient's own** (migration 00207): `snoozed_until` (a time to come) and `archived_at` (Done).
   A notification is in one place: the **inbox** (neither archived nor snoozed now), **snoozed**, or **archived**; a check constraint
   keeps it from being both. Snoozing ends an archive, archiving ends a snooze.
2. **A snooze ends by time alone.** Every read compares `snoozed_until` with the statement's clock, so no job runs when it ends. A
   notification whose snooze ended after it was last read is unread again (`read_at IS NULL OR snoozed_until > read_at AND
   snoozed_until <= now`), so it comes back unread even if it was read while it slept; the API's `readAt` is absent then, and
   `snoozedUntil` is sent only while the snooze is still to come. A write folds an ended snooze in (it clears it, and the read time when
   the snooze made it unread), so what is stored stays small.
3. **API, in the style of read/unread.**
   - `PUT …/notifications/{id}` takes any of `read`, `snoozedUntil` (a time at most 366 days ahead, or null to end the snooze) and
     `archived` (true or false); at least one, and not a snooze together with `archived: true` (422 on the field). A request that changes
     nothing answers the notification as it is, without an event, so a retry is harmless.
   - `PUT …/notifications` (up to 100 ids) takes the same fields; `updated` counts what changed.
   - `GET …/notifications` and `POST …/notifications/read-all` take `state=inbox|snoozed|archived`, the inbox when absent; Mark all
     read touches only that state. The page says `total` (ADR 0210) and `nextReturnAt`, when the next snooze ends.
   - `Notification` gains `snoozedUntil` and `archivedAt`.
4. **Counts are the inbox's.** `unreadCount`, `kindUnreadCount`, My work's `unreadNotifications` and a push's badge count unread
   notifications in the inbox only: an archived or snoozed one is left out, and a snoozed one counts again once its time passes.
5. **Authorization as for read/unread.** Only the recipient sees or changes a notification; another person's or another workspace's id
   is 404 (or left out of a bulk change), and a notification about an issue the recipient can no longer read is hidden in every state,
   as before. A deactivated person or a revoked member behaves as with read/unread. These are personal marks: no audit record, as
   for read/unread.
6. **Realtime.** A snooze or archive of one notification sends `notification.state_changed` (resource the notification) to the
   recipient only, delivered like `notification.read_changed`; a change of several sends `notification.all_read` as before. A snooze
   that ends sends nothing: clients read again at `nextReturnAt`.
7. **A new notification is new.** Notifications are one row per cause, so a new one about an archived notification's issue arrives in
   the inbox as usual.

## Web

The Inbox's switch has Unread, All, Snoozed and Archived (four options). Each row keeps Mark read or unread and gains Done (Back to
inbox under Archived); a "…" menu holds the snooze choices: Later today (three hours on, at a full hour, while still today), Tomorrow
9:00 (marked recommended), Next week (Monday 9:00) and "Choose a time…", which takes a time typed in words. All of it happens at once
with Undo, which puts each notification back where it was. Keys: E marks read, D or Y marks done (or back from Archived), H opens the
snooze choices. A snoozed row says "Snoozed until Tue 9:00 AM"; each filter has its own empty state with the way back to the inbox. The
badge reads again when the next snooze ends (a timer at `nextReturnAt`, not a poll).

## Consequences

- An older client that does not send `state` sees the inbox only; it cannot snooze or archive, so nothing it made is hidden from it.
- The unread count no longer uses only the unread index: an index on snoozed rows covers the second branch, and one on archived rows
  the Archived list (migration 00207).
