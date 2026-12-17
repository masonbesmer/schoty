# Implementation plan

Packages in dependency order. Owned files are exclusive while a package is in flight; `styles.css`, the tokens and
`Shell.tsx` belong to the lead. Each package keeps accessible names, roles, keyboard behaviour and route parameters.

| WP | Objective | Findings | Owner | Owned files | Depends on |
|---|---|---|---|---|---|
| WP1 | One token system; type, radius, elevation, motion scales | VIS-01–04, VIS-11 | lead | `packages/design-tokens/src/tokens.css`, `css/huly.css`, `accent.ts` | — |
| WP2 | Global primitives: headings, buttons, inputs, menus, dialogs, lozenges, labels, kbd | VIS-05, VIS-07, VIS-08, VIS-14 | lead | `styles.css` | WP1 |
| WP3 | Board lanes and compact cards | BRD-01–05, BRD-08, VIS-09, VIS-12, VIS-16 | lead | `css/board.css` | WP1 |
| WP4 | Shell: navigator, top bar search with ⌘K, header New issue on every page width, collapsed panel inert | VIS-13, VIS-14, IA-04, IA-05, IA-19, RSP-01 | lead | `Shell.tsx`, `css/navigator.css`, `Search.tsx`, `ProjectHeader.tsx`, `Board.tsx` | WP1 |
| WP5 | Issue view: title, sub-issue rows, activity, property panel, phone order | BRD-10–12, BRD-18, RSP-02 | agent G1 | `css/issue-view.css`, `css/subissues.css`, `css/activity.css`, `css/issue-chrome.css`, `css/status-history.css`, `IssueDetail.tsx`, `SubIssues.tsx`, `Activity.tsx` | WP1 |
| WP6 | Settings IA: grouped section nav, project settings entry, danger zone | IA-01 (partial), IA-02 (links), IA-03 | agent G2 | `admin/Settings.tsx`, new `css/settings.css` | WP1 |
| WP7 | Lists and planning pages: rows, group headers, epics, milestones, My work empties | BRD-09, BRD-14, BRD-15, IA-10, IA-16, IA-17 | agent G3 | `IssueRows.tsx`, `Milestones.tsx`, `Personal.tsx`, new `css/lists.css` | WP1 |
| WP8 | New issue dialog, popovers, filter bar focus | BRD-13, BRD-16, INT-01, INT-05, A11Y-01/02 | lead | `css/new-issue.css`, `css/select-popup.css`, `FilterBar.tsx`, `CreateIssue.tsx` | WP2 |
| WP9 | Docs: docs/06 revisions, ADR 0133, COMPONENT-INVENTORY, ACCEPTANCE | — | lead | `docs/` | WP1–8 |
| WP10 | Verification: unit, typecheck, lint, Playwright suite, screenshots, two review passes | — | lead + reviewer agents | — | all |

Acceptance per package: rendered screenshots at 1440 light and dark and 390, axe still 0 violations, the package's e2e
specs pass, no accessible-name change unless recorded in DECISIONS.md.
