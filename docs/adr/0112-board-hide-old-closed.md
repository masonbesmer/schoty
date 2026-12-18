# ADR 0112 — Boards can hide issues closed long ago

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0083 and ADR 0096 (the default board shows Done and Canceled), ADR 0074 (view display)
- Amended by — ADR 0119 (boards can also hide closed issues of released milestones; age choices from 1 day)

## Context

A project's default board shows To do, In progress, Done and Canceled (ADR 0096), and its filter is fixed (ADR 0083). After a release the Done column held all 22 released cards and grows with every release (QA finding A17-12); Huly hides completed issues after a while. A saved view with a status filter works around it but hides recent Done cards too.

## Decision

1. **Display option.** `ViewDisplay.hideClosedAfterDays` (optional integer 1–365; 422 `invalid_saved_view` outside) is stored with the view's display, so no migration. On a board it leaves out every issue whose status is in the `done` or `canceled` category and that entered that status more than that many days ago: the time of its latest `issue_status_changes` row (ADR 0093), or its creation when it never changed status. Reopening an issue shows it again; closing it again starts the count anew. Absent shows every issue, as before.
2. **Where it applies.** The server applies it in the board's cards query (`GET …/views/{view}/cards`, every column and the unmapped group), so column counts match. It is a display rule, not a filter node: the view's query and its `IssueFilter` stay unchanged, and no client reading a saved query meets a new filter kind. A board shown with extra filter chips or a sort is queried by the client through `POST /issues/query`; that endpoint takes the same value as the optional query parameter `hideClosedAfterDays` (1–365, 422 otherwise), which the web sends from the board's display. Lists, dashboards, exports and public boards ignore the option.
3. **Who sets it.** Anyone who may edit the view (as for card properties, ADR 0091): View options on the board offers "Hide Done and Canceled": Never, or closed more than 7, 14, 30 or 90 days ago; it saves the view with If-Match. View settings and Save as view keep the stored value. The board says "Done and Canceled issues closed more than N days ago are hidden." under its header while the option is on.
4. **Default.** New and existing boards, the default board included, start without it; ADR 0096's default board is unchanged.

## Consequences

- The cutoff moves with the clock: a card leaves the board on the day it passes the limit, without an event; clients see it at their next refetch.
- Hidden issues are still found in the Issues page (Done and Canceled groups), search and milestones.
- iOS ignores the option until it reads it (docs/IOS-DEBT.md); its boards still show every card.
