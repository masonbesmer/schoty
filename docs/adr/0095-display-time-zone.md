# ADR 0095 — Display time zone

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14

## Context

The operator asked (2026-12-14): "local time should be used, not whatever the server time is. Store UTC, allow user to set timezone in settings, default is user system time."

The server already stores every instant as `timestamptz` and sends RFC 3339 UTC strings; it never formats times for the web app. The web app formatted them with `toLocaleString()` and friends, which use the browser's system time zone. The operator views Schoty through a VNC Chrome whose system zone is UTC, so every time looked like "server time". Calendar dates (`YYYY-MM-DD`: due and start dates, `date` custom fields, milestone target dates) have no zone and were already formatted in UTC on purpose so they never move to another day. Some paths used the device zone for "today" (date pickers, calendar and timeline, My work, dashboards' `timeZone` query parameter), and two used UTC (`new Date().toISOString().slice(0, 10)` for a recurrence's default start and the export file name), which was wrong for anyone far from UTC.

## Decision

- **Storage stays UTC.** No timestamp column or API field changes; instants stay `timestamptz` and RFC 3339.
- **Preference.** `UserPreferences.timeZone` (`GET/PATCH /me/preferences`, next to `accent`): an IANA zone name, or `null` meaning "use the device's system time zone", the default. `UserPreferencesPatch.timeZone` follows merge-patch rules: omitted keeps the value, `null` clears it, a string sets it. The server accepts a name only when Go's `time.LoadLocation` knows it (the binary embeds `time/tzdata`, since the runtime image has no zoneinfo) and it is not empty, not `Local` and at most 64 characters; anything else is 422 `validation_failed` on `timeZone`, and a refused request writes nothing (accent included). Migration 00065 adds the nullable column `user_preferences.time_zone` (`CHECK` length 1–64); existing rows get `NULL`. Accent and zone are written by one upsert (`UpdateUserPreferences`). Not audited, like the accent; API tokens cannot call it (ADR 0059).
- **One formatting module (web).** `apps/web/src/time.ts` is the only place the web app turns an instant into text, a day or a `datetime-local` value: `formatDateTime`, `formatDate`, `dayIn`, `today`, `toZonedInput` and `fromZonedInput` use the display zone (the account's zone, else `Intl.DateTimeFormat().resolvedOptions().timeZone`); `formatDay` formats a calendar date in UTC so no zone shifts it. `dates.ts` (`dateAfter`, `shortDate`) builds on it. Components do not call `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString` or `Intl.DateTimeFormat` for dates themselves.
- **Applying it.** The app reads `/me/preferences` after sign-in (as for the accent) and keeps a copy on the device (`schoty:timeZone` in local storage), so the next load starts in the right zone. The zone lives in a small store; `App` subscribes, so a change re-renders the whole tree at once. Queries whose results depend on "today" (My work, dashboard data) put the zone in their query key and send it as `timeZone`.
- **Settings.** Account › Appearance gains "Time zone": "Use this device's time zone (<detected zone>)" or "Choose a time zone" with a searchable list of `Intl.supportedValuesOf('timeZone')` (plus UTC), each labelled with its current offset, and a "Now:" line in the chosen zone. Choosing saves immediately; a refused change is restored.
- **Entry fields.** `datetime-local` inputs (custom date-time fields, date-time filter chips, audit log From/To) are read and written in the display zone; a wall time skipped by a DST change moves forward.
- **Out of scope.** Recurrence and scheduled-automation rules keep their own `timeZone` (the zone the rule fires in); the forms now default it to the display zone. Server-rendered text (notification email) keeps its current format. iOS is frozen (AGENTS.md); it ignores the new field until it catches up (docs/IOS-DEBT.md).

## Consequences

- Every date-time the web app shows follows one setting; a person on a UTC machine can pick their own zone once per account.
- Calendar dates read the same in every zone; tests pin that for zones from UTC−11 to UTC+14.
- Changing the zone re-renders the whole app, which is acceptable for a rare settings change.
- New code that shows a time must use `time.ts`; a reviewer can grep `apps/web/src` for `toLocale` and `DateTimeFormat`, which now appear only in `time.ts` (and for numbers).
- Old iOS builds decode the extra `timeZone` property without error (unknown properties are ignored) and keep showing device time.
