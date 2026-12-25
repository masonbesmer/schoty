# ADR 0168 — One-column navigator

- Status — Accepted
- Date — 2026-12-21
- Amended by — ADR 0193 (one icon centre and one text edge, a neutral workspace tile, Settings and account in reach on a
  phone)
- Amends — ADR 0086 (navigator, two columns), ADR 0091 (navigator rows and footer), ADR 0162 (mid-width drawer)
- Evidence — operator request, 2026-12-21: "get rid of the double sidebar layout. combine"

## Context

ADR 0086 split the left side into a 68px rail (workspace badge, panel toggle, areas as icon buttons, Settings, account)
and a navigator panel (workspace name, New issue, rows, projects). Two columns of navigation sat side by side, My work
appeared in both, and the areas on the rail were icons only.

## Decision

1. **One column.** The rail goes; its contents join the panel. From the top: the workspace switcher (initials tile and
   name, opening the workspaces menu; still named "Workspace: <name>"), the split New issue button, the areas as rows
   (a `nav` "Areas": My work, Inbox, Approvals, Agents, Dashboards), then My issues · All issues, All projects · Labels,
   Your projects and Views as before.
2. **Counts on rows.** Inbox and Approvals show their count as a small pill at the row's end; the link's name carries it
   ("Inbox 3 unread", "Approvals 2 pending"), as the rail's dots did.
3. **Footer.** Settings as a row, then the account button (initials and name, its menu opening beside it) and the version.
4. **Toggle in the top bar.** The "Sidebar" toggle moves to the start of the top bar. Hidden, the navigator takes no space
   and the account button moves to the top bar; the choice is still remembered per device. From 651px to 1100px the
   navigator is a drawer over the content opened by the same toggle (ADR 0162's behaviour, without a rail beside it).
   Phones keep the Menu button.

## Consequences

- `--rail-width` and the rail styles are removed; the layout's first column is the navigator's width (0 when hidden or a
  drawer), and the content card keeps an 8px gutter on its left when nothing sits beside it.
- e2e: `ux.spec.ts` uses the workspace menu without collapsing; `v12.spec.ts` expects the navigator hidden and the account
  button in the top bar when collapsed; `v02.spec.ts` reads the Inbox count from the link's name; `visual.spec.ts` drops
  the collapsed-rail baselines and its other navigator baselines need regenerating.
- No API change. iOS is frozen and has its own navigation; nothing to record in docs/IOS-DEBT.md.
