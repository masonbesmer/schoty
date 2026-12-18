# UX modernization: project context

Branch `feature/ux-modernization`, cut from `origin/develop` at `e5cd2f1` (v3.0.1 + #54) on 2026-12-16.

## What Schoty is
A self-hosted work-management app (workspace › project › issue) with boards, lists, epics, milestones, workflows,
custom fields, automation, agents, plugins and an iOS app. The web client is `apps/web` (React 19, Vite, TanStack Query,
plain CSS, no component library). Design tokens live in `packages/design-tokens` (`tokens.css`, `icons.tsx`).

## Constraints that bind this work
- `AGENTS.md`: the iOS change freeze. Nothing under `apps/ios/`; web-only changes may leave iOS behind (record in
  `docs/IOS-DEBT.md` only when the iOS app would need to catch up on behaviour, not looks).
- `docs/` is authoritative for behaviour. `docs/06-web-design.md` also fixes many visual details (often "as Huly's").
  The brief allows revising *visual* specifications when usability justifies it; every such revision is recorded in
  `DECISIONS.md` and `docs/06-web-design.md` is updated to match, with an ADR.
- No API, schema or authorization changes. No new runtime dependencies.
- The Taskfile lint step forbids `window.confirm` (use `ask()` from `confirm.tsx`).
- Accessible names are part of the contract: the Playwright suite (`apps/web/e2e`, 40+ specs) drives the UI by role and
  name. Restyling must keep names, roles and keyboard behaviour.

## Code map (web)
| Area | Files |
|---|---|
| Shell, navigator, rail, account menu | `Shell.tsx`, `css/navigator.css`, `css/huly.css` |
| Global styles (forms, buttons, tables, cards, menus…) | `styles.css` (~580 dense lines) |
| Tokens | `packages/design-tokens/src/tokens.css` (ADR 0072/0084) and the `--h-*` layer in `css/huly.css` (ADR 0091) |
| Board | `Board.tsx`, `CardButtons.tsx`, `css/board.css` |
| Issue rows/lists | `IssueRows.tsx`, `IssueList.tsx`, `IssueTable.tsx`, `WorkspaceIssues.tsx` |
| Issue view | `IssueDetail.tsx`, `IssueProperties.tsx`, `Activity.tsx`, `SubIssues.tsx`, `css/issue-*.css` |
| New issue | `CreateIssue.tsx`, `NewIssuePopups.tsx`, `css/new-issue.css` |
| Project header / view toolbar | `ProjectHeader.tsx`, `FilterBar.tsx`, `SaveView.tsx` |
| Personal | `Personal.tsx` (My work, Inbox), `Dashboards.tsx`, `Schedule.tsx` |
| Settings / admin | `admin/*.tsx`, `InstanceAdmin.tsx`, `Account.tsx` |

## Local environment (Windows 11, this session)
- Go 1.27.5, Node 26.15, pnpm 11.10, Docker 29.10 (Docker Desktop). No go-task binary: Taskfile commands are run by hand.
- The checkout needed renormalising to LF before `deploy/Dockerfile` would build (CRLF in `install-pnpm.sh`).
- Disposable stack: compose project `schoty-ux`, app on `:18300`, secrets in `.build/ux-secrets` (git-ignored),
  `SCHOTY_BASE_URL=http://localhost:5173` so the Vite dev server (proxy via `SCHOTY_DEV_API`) is the origin.
- Visual-regression baselines (`e2e/visual.spec.ts-snapshots`) are macOS (`darwin`) only; they cannot be compared here.
