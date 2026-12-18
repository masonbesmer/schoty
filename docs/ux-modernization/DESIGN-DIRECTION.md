# Design direction

Synthesised by the lead from `audit-ia.md`, `audit-visual.md` and `audit-a11y.md` (2026-12-16). It decides where the
audits disagree and binds every implementation package. Recorded as ADR 0133.

## What Schoty should feel like
A calm, dense workbench for people who live in it all day. Content (titles, keys, people, dates) is the loudest thing on
screen; chrome recedes until it is needed. It is its own app: not a re-skin of Jira's palette or Huly's layout, which the
2.1 spec copied value for value and which left two palettes on one screen.

## Principles applied
1. **One palette.** One cool-neutral ramp, one accent (the person's accent preference, blue by default). The `--h-*` names
   stay only as aliases of the tokens (`css/huly.css`), so ADR 0091's layout survives and its colours do not.
2. **Hierarchy by weight and colour, not by boxes.** Three text steps (`--ink`, `--muted`, `--faint`); weights 400/500/600;
   a seven-step type scale (`--text-xs` … `--text-2xl`). Titles are 14–24px/500–600, metadata 12px.
3. **Borders before shadows, surfaces before fills.** Panels and cards are surfaces with hairlines; three shadow steps
   (`--shadow-1` hover/drag, `--shadow-2` menus and popovers, `--shadow-3` dialogs). Radius 4/6/8/12.
4. **Status colour is a mark, not a slab.** Category colours appear on status icons, the 2px rule above a board column and
   the existing lozenges (whose tested colour pairs are unchanged, so the iOS app still matches). No filled column headers.
5. **Empty things draw nothing at rest.** An unset property on a card is an icon-only ghost button that appears on hover or
   focus (always on touch); it keeps its accessible name and its place in the tab order.
6. **Primary action where the eye lands.** Every project page header ends with its primary action ("New issue"), on every
   width (RSP-01, IA-05). One filled button per header.
7. **Discoverable power.** ⌘K/Ctrl K is shown in the search field; settings are grouped by scope; project settings are
   reachable from the project.
8. **Motion only for state change,** 120–160ms, none under reduced motion.

## Resolved disagreements
| Topic | Options in audits | Decision |
|---|---|---|
| Hide empty card properties | display:none (VIS) vs keep visible (spec) | Icon-only and transparent at rest on fine pointers, visible on hover/focus and always on touch. Keeps names, tab order and Playwright visibility. |
| Board column headers | coloured slabs (spec/ADR 0091) vs neutral | Neutral lane header with a 2px category rule and coloured icon. |
| Settings navigation | navigator panel vs left column inside content | Grouped left column inside the content panel (no change to navigator behaviour; route ids unchanged). |
| Default button style | neutral reset (VIS-05) vs keep | Keep the filled default (dozens of forms rely on it) and fix its disabled cursor and hover; restyle secondary/quiet variants. A full `.btn` refactor is deferred (high regression risk, low user value). |
| Landing page after sign-in (IA-09) | My work vs All projects | Unchanged: behaviour, and e2e journeys depend on it. All projects gets a better page instead. |
| Board keyboard model (INT-03) | roving tabindex vs current | Deferred: a behaviour change to a heavily tested surface; recorded as a recommendation. |

## Out of scope (recorded, not done)
Product features the audits suggested (palette issue-key jump, settings search, recent items), the arrow-key board model,
and data-model changes (label colours stay hash-derived). See FINAL-REPORT.md.
