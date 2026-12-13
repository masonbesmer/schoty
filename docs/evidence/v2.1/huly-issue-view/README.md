# Huly full-screen issue view measurements (ADR 0089)

Measured 2026-12-13 from the self-hosted Huly tracker (0.7.426), light theme, 2560×1222 window, an issue with a parent, relations and comments, via computed styles. CSS pixels; Schoty writes them as multiples of `--px` (1rem/14) in `apps/web/src/css/issue-view.css`. No screenshot is kept: it shows private issue titles and people's names.

## Panel
- `.popupPanel` fills the workbench right of the navigator (2155×1186), border 1px rgba(0,0,0,.06), white.
- Header `.hulyHeader-container` 56px, padding 0 16px, border-bottom 1px rgba(0,0,0,.06). Left: close 32×32 (20px icon), 4px, divider 1×32 rgba(0,0,0,.06) margin 0 8px. Breadcrumb 14px, gap 4px: project icon 16px + 6px + name (.8), "›" with 8px either side, parent key, "/", key, "(Issue)". Right: five 32×32 icon buttons 8px apart (more, link, settings, layout, aside toggle pressed).
- Body: main column 1752px wide (scrolls) | separator 1px rgba(0,0,0,.06) full height | aside 400px (min and max 400, scrolls).

## Main column
- `.popupPanel-body__main-content` max-width 864px, centred, padding 32px 0, flex column.
- Parent card (`mb-6`, 24px under): box 35px tall, border 1px rgb(223,225,228), radius 4px; item 1 padding 6px 12px: status icon 16px + 8px, key (14px/21px) + 8px, title (rgb(40,42,48)); item 2 padding 6px 12px: count, list icon (8px), chevron (6px) — hover lists the parent's sub-issues. Then a 32px regular button 8px after the box.
- Title `.antiEditBoxInput` 20px, 27px tall, weight 400, borderless.
- Description `mt-6` (24px): 14px/21px, rgba(0,0,0,.8).
- Insert row under the description (attach, video, table, mention, emoji, more).
- Sub-issues `mt-6`: with none, a "+ Add sub-issue" button 32px (13px) in a 32px row.
- Activity `.antiSection` `mt-6`: header 40px — 16px icon, title "Activity" 16px, an "All" tag 30px, a filter button 28px; composer box 88px (+16px) with "Start typing…"; entries.

## Aside
- 12px space, then `.popupPanel-body__aside-grid` padding 16px 32px (x 2134 → 2470 = 336px): label 128px (14px, muted), value 192px buttons 32px tall (13px, 6px radius), rows 36px apart.
- Rows: Status · Blocked by (tag: issue icon + key, × at the row end) · Related (same) · Priority · Created by · Assignee · Labels | divider across 400px | Component · Milestone | divider | Task type · Estimation · Spent time · Remaining time | divider | Collaborators (avatars, "2 members") | divider | "State History:" then status rows with durations.

## Aside popups (measured the same day)
- All are Huly's `selectPopup` (as in ADR 0088's chips), placed under the button: Status 180×211 (no search; all statuses, the current checked), Priority 212×226 ("Set priority…"), Assignee 212×288 ("Assignee"), Labels 245×317 ("Search..."), Milestone 212×96 ("Select Milestone"). Dates open the 584px two-month card.
- Labels with none set: a "tag-button" 99×32, 14px, radius 16px, padding 0 10px 0 8px, transparent.
