# Progress

## Phase 0 — discovery (done, 2026-12-16)
- Branch `feature/ux-modernization` from `origin/develop` `e5cd2f1`.
- Local stack `schoty-ux` built from this checkout; fixture owner created through `/api/v2/setup`; demo data through
  `/seed`: Atlas Platform (ATL, 96 issues), Marketing Site (MKT, 12), plus the seeded Starter project.
- Baseline checks (before any change):

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm -r --if-present typecheck` | pass |
| Lint | `pnpm -r --if-present lint` | pass (two parse errors came only from git-ignored scratch scripts in `apps/web/.build/`) |
| Web unit | `vitest run --dir src` (apps/web) | 134 pass, 6 fail: `layout.test.ts` and `time.test.ts` expect `TZ=Europe/Berlin`, which Node on Windows does not apply. Pre-existing and environmental. |
| Tokens unit | `pnpm --filter @schoty/design-tokens test` | 14 pass |
| Editor unit | `pnpm --filter @schoty/editor test` | 130 pass, 3 skipped |

## Phase 1 — audits
- Baseline screenshots: `.build/shots/baseline/` (git-ignored; 56 captures: every surface at 1440×900 light, key
  surfaces in dark and at 1920, 1280, 768 and 390 wide). The capture at 390 wide could not reach "New issue" (see audits).
- Three audit agents in parallel: IA and configuration (`audit-ia.md`), visual and board/issue (`audit-visual.md`),
  interaction and accessibility (`audit-a11y.md`).

## Phase 2 — design direction and plan (done)
- [DESIGN-DIRECTION.md](DESIGN-DIRECTION.md) resolves the audits' disagreements; [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md)
  splits the work into WP1–WP10 with exclusive file ownership.

## Phase 3 — implementation (done)
- Lead: WP1 tokens (`tokens.css`, `huly.css`, `accent.ts`), WP2 primitives (`styles.css`), WP3 board (`board.css`,
  `Board.tsx`), WP4 shell (`navigator.css`, `Search.tsx`, `Shell.tsx`, `ProjectHeader.tsx`), WP8 dialog/popovers/filters
  (`new-issue.css`, `select-popup.css`, `FilterBar.tsx`, `CreateIssue.tsx`), WP9 docs (ADR 0133, docs/06).
- Agent WP5, issue view: `issue-view.css`, `subissues.css`, `activity.css`, `insert-row.css`, `status-history.css`,
  `issue-chrome.css`, `SubIssues.tsx`, `Activity.tsx`, `StatusHistory.tsx`. Lead raised the insert-row rest opacity
  from 45% to 75% (contrast, D-27).
- Agent WP6, settings: `admin/Settings.tsx`, new `css/settings.css`, `admin/Projects.tsx`, `admin/Workflows.tsx`.
- Agent WP7, lists: `IssueRows.tsx`, `ProjectViews.tsx`, `Milestones.tsx`, `Personal.tsx`, new `css/lists.css`. Lead
  reverted milestone dates to ISO (D-23) so the QA A08-10 behaviour and its e2e assertions stand.
- Each package: `tsc` clean, `eslint src` clean, vitest 134 pass / 6 known TZ failures, axe 0 violations on its pages.
- Token contrast (computed): ink 16.5:1 / 14.2:1, muted ≥ 5.98:1, faint ≥ 4.55:1, input borders 3.21:1 / 3.65:1
  (light / dark).
- After screenshots: `.build/shots/after/` (61 captures, same names as baseline).

## Phase 4 — verification and review
- e2e run 1 (fresh disposable stack, `deploy/test-client-auth.sh browser`): stopped in `ux.spec.ts:33` — axe found
  `color-contrast: .avatar` and `target-size: .search-commands`, both introduced here. 8 passed, 152 did not run
  (dependency chain). Fixed (D-34, D-35).
- Review pass 1, two independent reviewers:
  - Code: no correctness bugs or permission leaks; forced-colors "…", phone Tab order, faded icons, search edge,
    accent test coverage, `.milestone` collision, Ctrl+Enter in popups, desktop scrollIntoView. All fixed except the
    phone Tab order, accepted and recorded in ADR 0133 (D-30).
  - UX: weighted 5.55 → 6.95; every journey worked. Inverted segmented controls (D-33), axe (D-34, D-35), blank card row
    (D-41, kept), phone header height and settings strip (D-39), keyboard polish (D-38).
- After the fixes: `tsc` and `eslint src` clean; vitest 134 pass / 6 known TZ failures; `accent.test` 18/18 with the
  lane and overlay surfaces added.
- e2e run 2: the run-1 failures pass; `ux.spec.ts:85` failed — axe read colours mid-transition right after a theme
  switch. Colour transitions removed (D-42); a local axe probe of the same steps is clean in both themes.
- Review pass 2 (fresh reviewer): all six refinements verified in the browser; axe 0 violations in 22 runs (7 surfaces
  × 2 themes at 1440, epics, milestones, board and issue at 390 × 2 themes); forced colors pass. Weighted score 7.4. New
  defect: Settings at 390 panned sideways — fixed (D-43), page width now 390 at 390.
- e2e run 3: 28 passed; `v04.spec.ts:209` — axe caught the dialog mid-fade. Fade removed (D-45).
- e2e run 4: 75 passed; `v21.spec.ts:115` pins the project menu items, and Project settings (D-21) is a deliberate
  addition. The expected list now names it (D-46).
- e2e run 5 (final tree): **161/161 passed** (9.6 min). Visual specs compared against win32 images written in the same
  run, which were deleted afterwards; the darwin baselines still need a refresh on the Mac.

## Phase 5 — delivery
- Commits on `feature/ux-modernization`: `fe46aa8` tokens and primitives; `4ce8993` surfaces; `470d5b6` e2e menu
  expectation; `95bbef7` `--line-hover` token; then the docs commit.
- Not pushed and no PR opened: AGENTS.md reserves pushing for the operator. The PR description is in FINAL-REPORT.md.
