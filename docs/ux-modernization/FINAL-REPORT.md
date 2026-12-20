# UX modernization — final report

Branch `feature/ux-modernization` from `develop` `e5cd2f1`. Web only: `apps/web/src`, `packages/design-tokens/src`,
`apps/web/vite.config.ts` and docs. No server, API, auth, permission, data-model or dependency change; nothing under
`apps/ios/`. Design record: [ADR 0133](../adr/0133-one-design-language.md); every smaller call is in
[DECISIONS.md](DECISIONS.md) (D-01..D-44); finding-by-finding status in [AUDIT.md](AUDIT.md).

## What changed for people using it

- **One look, light and dark.** A single token set (surfaces, ink/muted/faint text, lines, accent, status and category
  colours, shadows, radii, type and space scales). Every `--h-*` variable is now an alias. Body, muted and faint text
  pass 4.5:1 and input borders 3:1 in both themes.
- **Boards.** Quiet lanes with a 2px category rule and a count pill; compact raised cards with a stronger title; unset
  properties out of sight until the card is hovered or focused (still one click and in the Tab order); "No issues" in
  empty lanes; New issue in the header of every project board, so phones can create from the board.
- **Lists and planning.** Rows keep a slot per property so dates, labels and avatars line up; sticky, fill-free group
  headers; epics show one progress bar; milestones are one row each with a bar; My work shows only sections that have
  issues; Mark all read is disabled at 0 unread.
- **Issue view.** 24px title; sub-issue titles no longer cut while chips survive; lighter activity; on phones the
  properties come right after the description; no more page scroll on every issue.
- **Creating issues.** Lighter dialog with pill chips; Ctrl/⌘+Enter creates from anywhere (not from inside an open
  picker), and the shortcut is shown.
- **Finding things.** The search field shows a Commands button with the palette shortcut; the project "…" menu has
  Project settings; Settings is a grouped section list instead of 15 flat tabs; help text links to the settings it
  names; destructive project actions sit in a Danger zone.
- **Keyboard and assistive tech.** Focus returns to a filter chip after its popup closes; the "…" icon survives Windows
  High Contrast; selected view buttons show in forced colors.

## Scores

Heuristic, 1–10, by independent reviewers who did not write the code (not user research). Pass 1 scored baseline and
the first implementation; pass 2, a fresh reviewer, scored the refined result.

| Category | Weight | Baseline | After pass 1 | Final (pass 2) |
|---|---:|---:|---:|---:|
| Usability and cognitive simplicity | 25% | 5 | 7 | 7.5 |
| Information architecture and discoverability | 15% | 5 | 7 | 7 |
| Workflow efficiency | 15% | 6 | 7 | 7 |
| Visual design and consistency | 15% | 5 | 7 | 7.5 |
| Interaction quality | 10% | 6 | 7 | 7.5 |
| Accessibility | 10% | 6 | 6 | 8 |
| Responsive behavior | 5% | 4 | 6 | 6.5 |
| Functional preservation | 5% | 10 | 9 | 8.5 |
| **Weighted total** | | **5.55** | **6.95** | **7.4** |

Functional preservation is scored below baseline by both reviewers for presentation reasons (pass 1: the inverted
selected state, since fixed; pass 2: issues created from the board land in Backlog, which is the specified behaviour
and unchanged). No reviewer found a broken journey.

## Evidence

- Before/after pairs (1440 light unless named): `screenshots/before/` and `screenshots/after/` — board (light, dark),
  issues list, issue view, New issue dialog, Settings › Projects, My work, milestones, board and issue at 390.
  The full sets (56 before, 61 after, every surface and viewport) are in the git-ignored `.build/shots/`.
- axe-core, WCAG 2.2 AA: 0 violations in 22 runs after the refinements (review pass 2).
- Checks on the final tree: see the table below.

| Check | Result |
|---|---|
| Typecheck (`tsc -p .`, apps/web) | pass |
| Lint (`eslint src`, apps/web) | pass |
| Web unit (vitest, `TZ=Europe/Berlin`) | 134 pass, 6 fail — the same 6 time-zone tests that fail at baseline on Windows (Node ignores `TZ` there) |
| `accent.test` | 18/18, now also covering lane and overlay surfaces |
| Playwright e2e (fresh disposable stack, `deploy/test-client-auth.sh browser`, final tree) | 161/161 passed in 9.6 min (run 5). `visual.spec.ts` ran against win32 images written in that same run (`--update-snapshots=missing`), so it proves nothing about appearance; the darwin baselines need a Mac refresh. Runs 1–4 each stopped on a real defect, all fixed (PROGRESS.md). |

## Not done, and why

- **Board arrow-key navigation (INT-03), drag feedback (BRD-07), column widths (BRD-05).** Each touches the drag and
  keyboard-move behaviour the e2e suite covers; worth a dedicated change.
- **One date format (VIS-10).** Milestone dates stay ISO by an earlier QA decision (A08-10) that e2e asserts; unifying
  formats is a spec decision.
- **Navigator project click (IA-06), landing page (IA-09), page switchers (IA-08), terminology (IA-15).** Behaviour or
  naming changes that the spec and tests pin; recommended below.
- **Class consolidation** (`.btn`, `.prop-chip`, …) from the component inventory: churn without a visible change.
- **Phone Tab order on the issue view** follows the DOM, not the new visual order (ADR 0133 consequences).
- **Hidden unset card chips still take their row** on some cards (D-41).

## Recommendations (next changes, in order)

1. Unify date display through `time.ts` and revise the QA A08-10 assertion with it (VIS-10).
2. Board keyboard model: arrow keys between cards and columns, with drag feedback (INT-03, BRD-07).
3. Make a navigator project name open its board (IA-06) and land sign-in on My work (IA-09), with spec and e2e updates.
4. Move the issue properties panel in the DOM at ≤720px so phone Tab order matches what is drawn.
5. Phone header: put New issue on the breadcrumb row (review pass 2: ~270px before the first card at 390).

## Before merging

- Refresh the macOS visual baselines on the Mac that owns them (`PLAYWRIGHT_ARGS=--update-snapshots task test-e2e`);
  `visual.spec.ts` compares against darwin images and cannot be refreshed from Windows.
- ADR 0133 is Proposed; accept it in review.

After e2e run 5, one value-identical change landed: the hover border colour became the `--line-hover` token
(`95bbef7`); typecheck, lint and the tokens tests pass on it.

## Pull request description (prepared, not opened)

**Title:** One design language: UX modernization of the web app (ADR 0133)

**Body:**

> Web-only UX modernization from independent audits (visual, IA, accessibility), with every decision recorded in
> `docs/ux-modernization/DECISIONS.md` and the design in ADR 0133 (Proposed).
>
> - One token palette for light and dark; `--h-*` variables become aliases.
> - Boards: quiet lanes, compact cards, unset properties on hover/focus, New issue on every project board, "No issues".
> - Lists: aligned row slots, sticky group headers, epic progress bar, milestone rows, My work hides empty sections.
> - Issue view: stronger title, sub-issue titles kept, phone order, no page overflow.
> - New issue: Ctrl/⌘+Enter, shown beside Create issue. Search shows the Commands shortcut. Project "…" menu has
>   Project settings. Settings sections grouped; Danger zone; cross-links.
> - Accessibility: axe 0 violations; forced-colors glyphs; contrast-checked tokens; focus returns to filter chips.
>
> No server, API, schema, auth, permission, dependency or iOS change.
>
> **Checks:** typecheck and lint clean; unit 134 pass (6 TZ tests fail on Windows as at baseline); e2e 161/161 on a
> fresh stack. One e2e expectation extended (`v21.spec.ts:115`, the new menu item).
>
> **Before merge:** refresh the darwin visual baselines on the Mac (`PLAYWRIGHT_ARGS=--update-snapshots task test-e2e`).
> Rubric (independent reviewers): 5.55 → 7.4. Screenshots: `docs/ux-modernization/screenshots/`.
>
> 🤖 Generated with [Claude Code](https://claude.com/claude-code)
