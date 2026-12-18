# ADR 0119 — Boards can hide the closed issues of released milestones

- Status — Accepted 2026-12-18 (operator review: released closed issues stay shown by default; `hideReleased` is opt-in per board)
- Date — 2026-12-15
- Amends — ADR 0112 (boards hide issues closed long ago)

## Context

ADR 0112 lets a board hide Done and Canceled issues by age only: "closed more than 7, 14, 30 or 90 days ago". The QA run of 2026-12-15 (A17-7, a Question) released v2.2.0 with 34 done issues and found the Done column still full: the moment a release fills the column is exactly when the age rule hides nothing, and the shortest choice was a week. ADR 0112 works as designed; the surprise is that its only rule is time, while the owner thinks in releases. The same run (A06-2) found that `POST /issues/query?hideClosedAfterDays=0` was accepted as "none" though the contract says 1–365, and that out-of-range values were refused as `invalid_issue_filter`.

Options considered: (a) a shorter age choice only (1 day): still shows a release's cards for a day; (b) hide the closed issues of released milestones, an option beside the age; (c) hide closed issues of closed milestones too: a milestone closed without a release is not shipped work, and the release action is what the owner did. (b) with (a) as a cheap extra was chosen: no migration, additive contract.

## Decision

1. **Display option.** `ViewDisplay.hideReleased` (optional boolean, stored with the view's display, so no migration). On a board it leaves out every issue whose status is in the `done` or `canceled` category and whose milestone has been released (`milestones.released_at` set by the release action, ADR 0042), at once, whether or not `hideClosedAfterDays` is set; both options together hide an issue that either rule hides. An open issue of a released milestone stays. Absent or false hides nothing, as before.
2. **Where it applies.** As ADR 0112 §2: the board's cards query (every column and the unmapped group, so counts match), and `POST /issues/query` through the optional query parameter `hideReleased`, which the web sends from the board's display when it queries a filtered or sorted board. Lists, dashboards, exports and public boards ignore it.
3. **Who sets it.** As ADR 0112 §3: View options on the board offers, under "Hide Done and Canceled", the checkbox "Also hide those of released milestones", saved to the view with If-Match. View settings, Save as view and Duplicate keep it. The note under the board's header names what is hidden: "Done and Canceled issues closed more than N days ago are hidden.", "… in a released milestone are hidden." or "… closed more than N days ago or in a released milestone are hidden."
4. **A shorter age.** The age choices are 1, 7, 14, 30 and 90 days ("Closed more than 1 day ago"); the contract range 1–365 is unchanged.
5. **Range of `hideClosedAfterDays` on issues/query (A06-2).** An explicit value outside 1–365, 0 included, is 422 `invalid_hide_closed_after_days`; absent still means none. The saved-view path keeps 422 `invalid_saved_view`.

## Consequences

- Releasing a milestone empties its Done and Canceled cards from boards with the option at their next refetch (a release writes an audit record but no real-time event, so a board open elsewhere changes on its next event, focus or reload; the person releasing sees it at once). Reopening a milestone (clearing `released_at`) shows them again.
- A client that sent `hideClosedAfterDays=0` to mean "none" now gets 422; the web never sent it. Clients that do not know `hideReleased` ignore it; iOS saving a view's display drops it (docs/IOS-DEBT.md).
- Hidden issues are still in the Issues page, search, milestones and release notes.
