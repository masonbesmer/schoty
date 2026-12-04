# ADR 0050 — Dashboards and board backgrounds

- Status — Accepted
- Date — 2026-12-03

## Context

V5-2 (docs/17) adds configurable dashboards of saved-view widgets and board backgrounds (docs/05 "Later"). docs/17 decisions: backgrounds are a fixed set of named presets stored on the saved view's display, no uploaded images. Widgets must never show what the viewer cannot read.

## Decision

- **Table.** `dashboards` (migration `00036`, RLS, `SELECT, INSERT, UPDATE` for the app role): organization, owner, `scope` (`personal`, `project`, `organization`, the saved view scope names), project for project scope, name (1–200 characters), `widgets` (jsonb array, at most 24, checked by the database as well), `version`, timestamps and `deleted_at`. Deletion is soft, as for saved views, so event delivery can still check the scope of a `dashboard.deleted` event.
- **Permissions.** `access.DashboardPermissions` passes the dashboard's scope to `access.ViewPermissions`, so the rules are the saved view rules: personal read and edit by the owner only (everyone else 404); project read by project readers, edit by project managers on an unarchived project; organization scope read by non-guest members, edit by organization owners and admins. Changing scope needs edit rights on both the old and the new scope; the owner stays the creator.
- **Endpoints.** `GET/POST /orgs/{org}/dashboards` (readable ones, cursor paging), `GET/PUT/DELETE /orgs/{org}/dashboards/{dashboard}` with `ETag`/`If-Match`, `GET …/{dashboard}/data?timeZone=`. API tokens cannot call them (not in `tokenOperations`).
- **Versions.** A stale `If-Match` is 412 `stale_version`, as docs/04 prescribes and every other `If-Match` resource (saved views included) does; missing is 428, malformed 400 (docs/17 evidence amended from "409"). Problems use dashboard wording (`invalid_dashboard`, time zone, version).
- **Widgets.** `kind`, `x`, `y`, `w`, `h` on a 12-column grid: `0 ≤ x ≤ 11`, `1 ≤ w ≤ 12`, `x + w ≤ 12`, `0 ≤ y ≤ 999`, `1 ≤ h ≤ 12`; widgets may not overlap. `view_list` needs `viewId` and `limit` 1–50; `view_count` needs `viewId`, optional `groupBy` `status_category`/`assignee`/`priority`; `calendar` needs `viewId` and `days` 1–60 (today and the next `days − 1` days in the caller's time zone); `my_work` takes no view. Fields a kind does not take are rejected. Any violation is 422 `invalid_dashboard`.
- **View references on save.** Each referenced view must be readable by the editor, else 422 `invalid_dashboard` (the same answer for a view that does not exist, so saving is no existence oracle). On update, a view already on the dashboard may stay even if the editor cannot read it, so an admin can rename a shared dashboard that holds someone's personal view. `GET` shows such ids only to callers who can edit the dashboard; for others, `viewId` is omitted on widgets whose view they cannot read.
- **Data.** One read transaction evaluates each widget with the caller's current authorization. The view is loaded with the saved-view read check; if the caller cannot read it, or it was deleted, the widget is `{kind, status: "forbidden"}` and nothing else: no data, no view name or filter. `forbidden` means only that. A widget that cannot be evaluated is `{kind, status: "error", reason}`: `invalid_filter` when the view's stored query does not parse or its filter or sort is invalid, `invalid_widget` when the stored widget fails validation; it is logged with dashboard and view ids (never filter content) and the other widgets are unaffected. Only database errors fail the request. Otherwise `view_list` runs the saved view's query (its sort, the caller's readable projects) and returns `limit` issues, `total`, `truncated` (more than `limit` match) and `filterRedacted`; `view_count` counts the same matching set (`total` equals the list's), grouped on request, an issue with several assignees counting under each and `none` for unassigned; `calendar` is the V5-1 schedule (ADR 0049) of the view over the day range, with its `truncated`, `milestonesTruncated` and `filterRedacted`; `my_work` is the V2-6 personal dashboard (buckets, created by me, unread count). `filterRedacted` means the view's filter refers to things the caller cannot see, which then match nothing, as for saved view results.
- **Stored widgets.** Widgets are decoded one element at a time; an entry that is not an object of a known kind (only possible by editing the database) is skipped and logged, in `GET` and in data alike, so positions agree and one bad entry cannot fail a read. Deleting does not decode widgets, so a damaged dashboard can still be deleted.
- **Audit and events.** `dashboard.created`, `dashboard.updated`, `dashboard.deleted` audit entries and outbox events in the same transaction. Delivery sends them only to people who can read the dashboard (personal: the owner).
- **Export and import.** Non-personal dashboards are exported (like saved views); personal ones are listed in `ExportExcluded`. The importer rewrites every exported id inside the row, so widget `viewId`s and the project follow the imported rows; a reference to a personal view (not exported) stays dangling and shows as `forbidden` (noted in `ExportExcluded`). The importer rejects (422) a `dashboards` row whose widgets fail the same layout validation as the API, and a `saved_views` row whose display is unreadable or names an unknown background.
- **Board backgrounds.** `ViewDisplay.background` is an optional `ViewBackground` enum defined once in the contract: `slate`, `sand`, `sage`, `sky`, `lavender`, `rose` (solid) and `dawn`, `lagoon`, `meadow`, `dusk` (two-stop linear gradients, top-left to bottom-right). Absent means the default surface. An unknown name is 422 `invalid_saved_view`; an unknown stored value is omitted on read and logged with the view id. Colors (light / dark appearance):

  | Preset | Light | Dark |
  |---|---|---|
  | slate | `#E2E8F0` | `#1E293B` |
  | sand | `#F1E7D0` | `#3A3124` |
  | sage | `#DCE8DC` | `#1F2E22` |
  | sky | `#DCEBF7` | `#172A3A` |
  | lavender | `#E7E1F5` | `#2A2340` |
  | rose | `#F6E0E4` | `#3A1F27` |
  | dawn | `#FDE6D2` → `#F6D5E5` | `#3A2A20` → `#3A2030` |
  | lagoon | `#D4F0EE` → `#D6E4FA` | `#143433` → `#1A2740` |
  | meadow | `#E3F2D5` → `#D2EDE4` | `#22311A` → `#16302A` |
  | dusk | `#E4DDF4` → `#F7DCE4` | `#262040` → `#3A1E2A` |

  Text drawn directly on the background (column headers, counts) uses the default text color, `#1F2328` light and `#F0F3F6` dark; against every color and gradient stop the contrast is at least 11.4:1 (WCAG AA needs 4.5:1). Cards keep their own surface and border, so card text contrast is unchanged; the light presets are close to white (1.2–1.35:1 against a white card), which is why cards keep a visible border.

## Consequences

- Dashboards add no new authorization model: a widget is exactly as visible as its view and the view's results.
- Data cost grows with the widget count (at most 24 queries of bounded size per request). Since the V5-6 review (V56-3) calendar widgets share one budget of 5,000 issues per request (each still at most 2,000; once spent, later calendar widgets return fewer issues with `truncated`), and `GET …/data` allows 60 requests a minute per caller, then `429 rate_limited` with `Retry-After: 60`.
- Clients (V5-4, V5-5) map preset names to the colors above; new presets need a contract change.
