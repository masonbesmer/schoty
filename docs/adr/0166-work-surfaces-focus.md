# ADR 0166 — My work, Epics and Milestones: a lead line and grouped containers

- Status — Accepted
- Date — 2026-12-21
- Amended by — ADR 0189 (Epics and Milestones in the Issues page's column, My work 72rem); ADR 0192 (edges on progress
  tracks, names never cut, pages without projects)
- Amends — ADR 0083 (Epics, Milestones pages), ADR 0091 (rows: Epics, Milestones), ADR 0133 (BRD-14, BRD-15, IA-10)
- Evidence — operator review of My work (`page=home`), a project's Epics tab and its Milestones tab on the dev fixture:
  "These pages need a redesign. feel barren, flat, dont know where my eyes should go", 2026-12-21

## Context

The three pages drew one flat list each on an otherwise empty panel. My work stacked four due-date buckets and "Recently
created" with the same weight, so Overdue looked like Later; a muted date line was the only introduction. Epics was a
single thin table of nine equal rows with a 4px bar. Milestones mixed open, released and closed milestones in one list,
gave every row five text actions (Issues, Release notes, Release…, Edit, Delete) with Release… in the accent colour on
each, said nothing about time left, and left New milestone under the list with no header action. Neither project page
ended its header with a filled action, which DESIGN.md asks of every project header.

## Decision

All three pages now open with a **summary line** (`.plan-summary`: bold counts in ink, words muted, overdue counts in
danger colour with a clock icon) and draw their items in **bordered groups with a lane-tinted head** (the Issues page's
container from ADR 0165).

1. **My work** (`Personal.tsx`): the weekday and date (`--text-lg`/600), then "n overdue · n due today · n in the next 7
   days · n later" (only buckets with issues; "Nothing overdue" when none), with an "n unread in your inbox" link on the
   right. Each bucket with issues is a bordered group headed by its icon, name and a faint count; Overdue's head is in
   danger colour with a clock, Due today's icon takes the accent. "Recently created by you" moves to a column of its own
   (20–26rem) when the page is at least 64rem wide, its rows showing title and key only; below that it follows the
   buckets. With nothing assigned the page shows an empty state with Browse all issues.
2. **Epics** (`ProjectViews.tsx`): the header ends with a filled **New epic** (the New issue dialog with the Epic type
   chosen; shown when the user may create issues and the project has an Epic type). The summary counts epics, those in
   progress and to do, and child issues done. Epics are grouped by status category (In progress, To do, Backlog, Done,
   Canceled; Done and Canceled start folded, as native `details`), by due date within a group. A row is two lines (title
   over key, the status name when it differs from the group's, and the due date, "Overdue" in danger colour) and the
   whole row is the title's link; at the right a percentage, a 6px bar and "done/total" (`.epic-progress`, unchanged
   text). Under 28rem the bar drops. The page shares the Issues page's centred column (at most 72rem, header contents
   aligned with it), its header inside the page's section as there.
3. **Milestones** (`Milestones.tsx`, project page and Settings › Projects): on the project page the header ends with a
   filled **New milestone** (Settings keeps its button under the list), and the page shares the Issues page's centred
   column as Epics does. The summary counts open, overdue and released or
   closed milestones. **Open** milestones (by target date) and **Released and closed** ones are separate groups. A
   milestone's name is the link to its issues (accessible name "Issues in <name>", replacing the separate Issues link).
   Its dates read as one range ("Nov 21, 2026 – Jan 4, 2027", or "Due <date>" without a start). The bar shows done
   issues and, faded, canceled ones; while the milestone is under way a 2px ink marker stands at today's place between
   its start and target dates, and the text beside the counts says "n days left", "Due today", "n days overdue" (danger,
   clock) or "Starts in n days". Release… takes the accent only once every issue is done or canceled. Edit and Delete
   appear on row hover or focus under a fine pointer (always under touch) and keep their place. Released and closed rows
   are quieter (muted name, 4px bar).

Shared icons gain `clock` and `today` (`@schoty/design-tokens`). `CreateIssue` takes an optional `type` to preselect.
Accessible names and roles the Playwright suite uses are kept: the "Milestones" region and its listitems named by
milestone, the buttons Release…, Release notes, Reopen, Edit, Delete and New milestone, the "Issues in <name>" link,
`.epic-progress` text, and the My work bucket regions by title. No API change; the iOS app keeps its own screens.

## Consequences

- The old `.epic-*` rules in `board.css` and the one-row milestone list styles are removed; `.home-empty` is gone.
- The dev proxy (`vite.config.ts`) can point at a deployed dev instance over https (`SCHOTY_DEV_API`): it then sends
  that instance's Host and Origin so its same-origin check accepts the requests; local targets are unchanged.
