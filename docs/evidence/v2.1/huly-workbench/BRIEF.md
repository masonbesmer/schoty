# Shared brief for the ADR 0086 agents (read fully)

Repo: Schoty monorepo. You work in your own git worktree (your cwd). Web client: apps/web/src (React 19, Vite, TanStack Query, TypeScript strict with exactOptionalPropertyTypes). Shared icons: packages/design-tokens/src/icons.tsx (16px stroke SVGs).

Read first: AGENTS.md, docs/adr/0086-huly-workbench-layout.md (the decision you implement), docs/adr/0084-quiet-chrome.md, docs/adr/0085-huly-description-editor.md, the docs/evidence/v2.1/huly-workbench/*.md file for your area, and the operator's marked screenshot(s) in docs/evidence/v2.1/huly-workbench/operator-marks/ (Read them as images). The numbers in the evidence files are Huly's measured sizes/colours in dark theme: match sizes, spacing, radii, order and behaviour 1:1, but express colours with Schoty's design tokens (packages/design-tokens/src/tokens.css: --panel, --sunken, --divider, --line, --muted, --accent etc.) so light and dark themes both work. Don't hard-code Huly's hex values.

## Hard rules
- iOS change freeze: never touch apps/ios, never build iOS.
- No Huly code, SVGs, fonts or assets. Draw icons yourself as simple 16px (or 20px for icon buttons) stroke SVGs in Schoty's style.
- No API / OpenAPI / server / migration changes. Leave out anything with no data source.
- Accessibility: every icon-only button has an aria-label (and a title tooltip); keyboard reachable; visible focus; popovers/menus keep the existing patterns (see the existing Popover/menu components); WCAG contrast; 24px minimum targets (44px under coarse pointer via --target). Axe runs in e2e.
- Files: stay inside the files listed for your area. Put ALL new CSS in your own new file `apps/web/src/css/<area>.css`, imported from your main component. In apps/web/src/styles.css only delete or edit rules inside the line ranges named for your area (other agents edit other ranges of that file in parallel). Put new icons in your own file `apps/web/src/icons/<area>.tsx` (do not edit packages/design-tokens/src/icons.tsx; you may import from it).
- Other agents run at the same time on: navigator (Shell.tsx), issue header + status + properties (IssueDetail.tsx header/state region, IssueProperties.tsx PropertiesAside, Transitions.tsx, IssueMenu.tsx), insert row (Editor.tsx InsertRow), sub-issues (IssueDetail.tsx Children), activity (Activity.tsx). Don't edit their regions. Keep exported component props stable; if you must change a shared prop, add an optional one.
- Write the minimum code that does the job. No speculative abstractions. Reuse existing hooks/components.
- e2e: do NOT run Playwright (the other agents share ports). Instead, grep apps/web/e2e/*.spec.ts for selectors your change breaks (role names, classes, text) and update those specs so they test the new UI. Do not touch apps/web/e2e/*-snapshots (visual baselines are regenerated after the merge).
- Checks you must run and get green: `pnpm install --frozen-lockfile` (once, first), `pnpm -C apps/web typecheck`, `pnpm -C apps/web lint`, `pnpm -C apps/web test`.
- Don't edit docs/06-web-design.md, docs/STATUS.md or docs/IOS-DEBT.md (merged centrally). Do write, in your final report, 3–6 sentences describing the behaviour you implemented, worded for docs/06.
- When green, commit in your worktree: `git add -A && git commit -m "ADR 0086: <area>" -m "<one paragraph>" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`. If commit signing fails ("agent refused operation"), leave the changes uncommitted and say so.

## Report (≤25 lines)
Branch name + commit sha (or "uncommitted"), files changed, e2e specs edited and which selectors changed, check results, anything left out and why, the docs/06 wording.
