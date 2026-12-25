# ADR 0163 — Projects landing page: your work first

- Status — Accepted
- Date — 2026-12-20
- Amended by — ADR 0189 (§1: New project is outlined; the page has a 72rem column)
- Amends — ADR 0091 (rows: All projects), ADR 0133 (one design language)
- Evidence — operator review of the workspace root ("needs polish"), 2026-12-20: four designs rendered on the dev
  fixture (a ledger table, richer cards, a keyboard launcher, and your work first); the operator chose "your work first"

## Context

The workspace root (`/?workspace=<id>`, the navigator's All projects row, the page after sign-in) showed the workspace
name as its heading, a second "Projects" heading, and one card per project with only its key and name. It said nothing
about where the user's work was, offered no way to create a project, and left most of the panel empty. The product's
primary user runs their own work (PRODUCT.md), so the page they land on should start from that work.

## Decision

1. The page names itself **Projects** (h1) with the number of projects beside it, not the workspace name; the
   workspace stays named by the rail's badge ("Workspace: <name>") and the navigator. For workspace owners and
   admins the header ends with a filled **New project** link to Settings › Projects.
2. **Where your work is:** each project holding open issues assigned to the user is a panel, two to a row where they
   fit, ordered by overdue count, then assigned count, then name. Its head (a link to the project's Board) shows the
   key tile, name, "n assigned to you" and "n overdue" (clock icon, danger colour). Under it, the user's first three
   issues in due order (key, title, short due date; overdue ones in danger colour with a clock icon and "Overdue, due"
   for assistive tech), each opening the issue over this page, then "n more in My work".
3. **Other projects** (or **All projects** when the user has none assigned) follow as one wrapping row of compact
   links: key tile, key, name, and a lock (private) or people (workspace) icon with its meaning in a tooltip and for
   assistive tech. Every project link's accessible name is "<KEY> <Name>".
4. The data is `GET …/me/dashboard`, the query My work already makes (same cache key), so no API change. Assigned
   issues are capped at 100 by that endpoint; counts are of what it returns. Projects with no assigned issues carry no
   activity numbers: the API has no per-project totals.
5. While the dashboard loads the page says "Loading your work…"; if it fails, the error shows and every project is
   listed under All projects. A workspace without projects keeps its first-run text (A01-7).

## Consequences

- The Playwright suite now confirms sign-in landing by the "Projects" heading and a workspace switch by the rail
  badge's name; project entries on this page are links, not buttons.
- The old `.project-grid` / `.project-card` styles are removed.
- The iOS app is unaffected (change freeze); its project list is its own screen.
