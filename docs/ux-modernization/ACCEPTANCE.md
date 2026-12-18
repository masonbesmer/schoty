# Acceptance

Criteria for this branch, and how each was checked. Release gates stay in [docs/11-acceptance.md](../11-acceptance.md);
nothing here relaxes them. Results are filled in by the verification phase (see [PROGRESS.md](PROGRESS.md)).

## Must hold (functional and safety)

| # | Criterion | How checked |
|---|---|---|
| A1 | No change to the API, server, auth, permissions or data model. | `git diff --stat origin/develop` touches only `apps/web/src`, `apps/web/vite.config.ts`, `packages/design-tokens/src`, `docs/`. |
| A2 | No change under `apps/ios/`; shared package changes do not reach iOS. | Diff paths; iOS does not import `tokens.css` or `icons.tsx`. |
| A3 | Accessible names, roles and route parameters unchanged, except additions recorded in DECISIONS.md. | Playwright suite (role/name selectors) on a fresh stack. |
| A4 | Every existing control is still present and reachable by keyboard. | Playwright suite; manual Tab walk of board, issue, settings. |
| A5 | No new dependency. | `git diff origin/develop -- '**/package.json' pnpm-lock.yaml` is empty. |
| A6 | Typecheck, lint and unit tests no worse than baseline. | Same commands as the Phase 0 baseline. |

## Should hold (experience)

| # | Criterion | How checked |
|---|---|---|
| B1 | axe WCAG 2.2 AA: 0 violations on home, board, issues, issue, settings, new issue, light and dark. | axe-core run after the change. |
| B2 | Text contrast ≥ 4.5:1 for body and muted text, ≥ 3:1 for input borders and focus ring, both themes. | Token contrast computed from `tokens.css` values. |
| B3 | One palette: no hard-coded colour outside tokens in changed CSS, except documented status/label hues. | `grep` for hex in changed CSS files. |
| B4 | Board at 1440×900 shows more cards per column than baseline. | Before/after screenshots of Atlas board. |
| B5 | New issue reachable on every project board at 390px. | Capture `new-issue` at 390. |
| B6 | Reduced motion disables the new transitions and animations. | `prefers-reduced-motion` rules in `styles.css` and `settings.css`. |
| B7 | Rubric score rises in every weighted category. | FINAL-REPORT.md rubric. |

## Known, accepted

- Visual regression baselines are darwin-only; they need a refresh on a Mac after merge (ADR 0133 consequences).
- Six web unit tests need `TZ=Europe/Berlin`, which Node on Windows ignores; they fail before and after.

## Results (final tree)

| # | Result |
|---|---|
| A1 | Pass: the diff against `origin/develop` touches only `apps/web/src`, `apps/web/e2e/v21.spec.ts`, `apps/web/vite.config.ts`, `packages/design-tokens/src` and `docs/`. |
| A2 | Pass: nothing under `apps/ios/`; the shared package changes are CSS values and one web icon. |
| A3 | Pass: 161/161 e2e. Recorded changes: added "Project settings" menu item (D-21, D-46), "State history" heading (D-29), Commands button (D-08). |
| A4 | Pass: e2e keyboard journeys; review pass 1 and 2 keyboard walks. |
| A5 | Pass: no `package.json` or lockfile change. |
| A6 | Pass: typecheck and lint clean; unit tests 134 pass / 6 known TZ failures (same as baseline); tokens 14/14; accent 18/18. |
| B1 | Pass: 0 violations in 22 axe runs (review pass 2) and in every axe check of the e2e suite. |
| B2 | Pass: computed ratios in PROGRESS.md (faint text lowest at 4.55:1; input borders 3.21:1 / 3.65:1). |
| B3 | Pass with documented exceptions: hex values outside `tokens.css` are the accent test surfaces, the tooltip aliases and the label-dot categorical hues. |
| B4 | Pass, modestly: about 4.4 → 4.9 cards visible in the To do lane at 1440×900 (`screenshots/before|after/board-d1440-light.png`). |
| B5 | Pass: `screenshots/after/board-m390-light.png`. |
| B6 | Pass: reduced motion disables transitions and animations globally. |
| B7 | Not met for one category: seven of eight rose; Functional preservation was scored 10 → 8.5 for presentation reasons (no broken journey; see FINAL-REPORT). |
