# ADR 0165 — Issues list redesign: two-line rows in group containers

- Status — Accepted
- Date — 2026-12-21
- Amends — ADR 0084 (one-line issue rows), ADR 0133 (one design language), ADR 0162 §3 (one-line rows above 54rem and its
  54, 58, 64 and 24rem steps)
- Amended by — ADR 0176 (where start or updated dates show, §4 applies from 70rem down); ADR 0189 (ADR 0186's text sizes
  in every issue list, 24px avatars, tinted selection, the labels that fit and "+n")
- Evidence — operator review of the project Issues tab (`&tab=issues`): "It feels too cluttered", then "change the
  entire design of the page. I want each issue row to be taller", 2026-12-21; the operator approved the rendered result

## Context

A row of the Issues list was one 40px line carrying priority, key, type name, title, child count, a grey parent-key
box, up to three outlined label pills, due date and avatars, with a red or orange priority icon on about half the rows.
Groups were separated only by a gap and a hairline. With 30 rows on screen nothing led; the titles competed with every
other shape on the line.

## Decision

Rows (`IssueRows.tsx`, `css/lists.css`), wherever issue rows are drawn:

1. A row is two lines, at least 3.75rem tall. A `.row-main` holds the title (`.row-title`, 1rem/500, ellipsis) and,
   under it, a quieter `.row-sub` line (faint, `--text-sm`): key, status lozenge when ungrouped, type icon and name
   (Task draws none), parent key, child count, checklist, up to three labels, custom fields. Items that do not fit the
   sub line drop whole rather than being cut.
2. Labels are their colour dot and name with no outline; parent key and child count are plain faint text.
3. Only Urgent keeps the danger colour; High, Medium and Low priority icons are muted and told apart by shape, tooltip
   and the hidden "Priority: …" text.
4. Dates and avatars stay in fixed right-hand slots (BRD-09); avatars are 1.75rem. At 40rem or narrower they move to a
   line of their own under the sub line, so the title keeps the width; at 30rem the title may take two lines.
5. Group headers show the status icon, name and a faint count (no pill), 2.75rem tall.

On a page of issues (`section:has(> .view-head ~ .issue-list)`: the Issues page and saved list views) each group is a
bordered container (`--line`, `--radius-md`) with a `--lane` header, 1rem apart. Lists inside other panels (My work)
stay flat, so no card nests in a card. The shared project header is unchanged.

Accessible names, roles, keyboard behaviour and the classes the Playwright suite uses (`.issue-row`, `.row-title a`,
`.row-key`, `.row-meta`, `.row-status`) are unchanged. The `list-fields-*` visual baselines are refreshed. No API or
iOS change; the iOS list keeps its own design.
