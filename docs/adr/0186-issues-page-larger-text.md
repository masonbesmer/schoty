# ADR 0186 — Issues page: larger text, same layout

- Status — Accepted
- Date — 2026-12-24
- Amended by — ADR 0187 (avatar initials are one token, 10px, and 11px in the 28px avatar); ADR 0189 (its text sizes
  hold for every issue list; columns drop sooner where dates show)
- Supersedes — ADR 0184, except its decision 7 (the Created column name drops with its column)
- Amends — ADR 0183 (text sizes, column widths and where columns drop)
- Evidence — operator review of ADR 0184 in production (nightly-c15c81a), 2026-12-24: "my problem with the current
  setup was more so that the text was a bit too small. not that it needed to be changed in any other way … revert and
  change the text size and readability of the page. send me 4 different designs and let me choose one." Four text sizes
  were shown beside the original on a backlog with few properties and on a project with every column: (A) grey text
  13px; (B) description 14px, other grey text 13px, brighter; (C) all grey text 14px, brighter; (D) titles 16px, all
  grey text 14px, brighter. The operator chose D.

## Context

ADR 0184 answered "the gray text is uncomfortably small" with larger text and with a different layout: a narrower page
column for lists with few columns, a 75ch description, a 600 title. Only the text size was asked for.

## Decision

The project's Issues page keeps ADR 0183's layout: a page column of at most 104rem, the description as wide as the
title column, the title at 500. On it:

1. **Titles are `--text-lg`** (16px at the default text size), and so are the group names.
2. **Everything else is `--text-base`** (14px): the key, the description, every column, the dates, the ages, the column
   names, the group counts, the sub-issue count, the checklist, Blocked, lozenges, label names, Move to board, and the
   line of key and properties of a folded row.
3. **Nothing is in `--faint`**: `--faint` is `--muted` for the list.
4. **Columns are as much wider as their text**, about a sixth: key and parent 5.5rem, type 6.5rem, status 8.75rem,
   labels 14rem, milestone and custom fields 9.25rem, each date 6.5rem, each age 4.75rem.
5. **Columns drop a little sooner**, so the title keeps its room: milestone and custom fields at 100rem, parent and
   type at 86rem, labels and Created at 72rem. The fold at 52rem is unchanged.

Removed from ADR 0184: the 84rem and 112rem page columns and the stored `issues-wide:<project>` preference, the 75ch
description, the 600 title, the 3rem row, the changed avatars.

## Consequences

- With every column shown on a 2000px window the title column is about 370px wide (490px before): the operator chose
  this with that number in view.
- A row with a two-line description is 74px tall (66px in ADR 0183).
- Avatar initials stay 9.8px: they are not the grey text, and larger initials are cut by the next avatar.
- Other lists keep ADR 0165's sizes. The Issues page visual baselines change and need refreshing.
- iOS keeps its own list; nothing for it to catch up on.
