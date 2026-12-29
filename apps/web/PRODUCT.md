# Product

<!-- impeccable:product-schema 1 -->

Scope: the Schoty web app (`apps/web`). The specification in `docs/` stays authoritative for behaviour; this file records product truth for design work. The iOS app (`apps/ios`) is out of scope and under a change freeze (see `AGENTS.md`).

## Platform

web

## Users
- **Primary: one person running their own work.** Personal productivity first: someone tracking their own issues, plans and follow-ups in a self-hosted tracker, often the same person who runs the instance. Design for this user before team use. (Confirmed 2026-12-18.)
- **Secondary:** small teams (2–10 concurrent users per installation), workspace administrators, guests with read or comment access, and scoped external agents acting as assignable identities (`docs/00-product.md`).

## Product Purpose
A self-hosted issue tracker: fast like a modern tracker, configurable like an enterprise one, run from two containers on the user's own machine (home server, NAS, Raspberry Pi-class ARM64, Linux or VPS). Hierarchy is workspace › project › issue. Success: the primary user can capture, find and move their work quickly, and hand parts of it to agents without losing control.

## Positioning
**Built for external agents.** Agents are first-class, scoped service principals: assignable like people, driven through an MCP server and an agent-run contract (claim, heartbeat, events, approvals, questions), with the user's own AI provider. People stay in control: approvals gate privileged or external side effects, merges need human approval by default, and budgets and usage are tracked (`docs/08-integrations-ai.md`). (Confirmed 2026-12-18.)

Supporting facts, not the lead claim: self-hosted with no cloud dependency, open source under Apache-2.0, Linear-like speed with Jira-like configurability.

## Operating Context
- Long daily sessions in the board, issue view, My work and Inbox; keyboard-first, command palette on ⌘K / Ctrl K.
- Agent work surfaces: agent runs, approvals waiting on the user, questions an agent asked, usage and budgets.
- Also used on phones through the responsive web app (narrow widths are tested).
- Runs alongside GitHub/GitLab (links, CI status), webhooks and automation rules.

## Capabilities and Constraints
- Issues, types, custom fields, sub-issues, epics, relations, milestones, recurring issues, CSV import/export, trash/restore; versioned workflows with transition rules and approvals; boards, ranked backlog, lists, saved views, dashboards, search, public read-only boards; rich-text editor, comments, attachments, activity, inbox, notifications, real-time updates; local accounts, passkeys, TOTP, OIDC, roles, grants, guests, audit logs; automation, webhooks, MCP, plugins; backups and instance admin.
- Stack: React 19, Vite, TanStack Query, plain CSS, no component library. Tokens in `packages/design-tokens`. No new runtime dependencies for design work.
- Accessible names, roles and keyboard behaviour are a test contract: the Playwright suite in `apps/web/e2e` drives the UI by role and name.
- The Laws of UX govern design decisions (ADR 0208, docs/ux-laws.md); where an earlier ADR or design note disagrees with a law, the law wins. Build screens from the shared parts in `apps/web/src/ux/` (`ux/README.md`).
- Use `ask()` from `confirm.tsx`, never `window.confirm`, and only for what cannot be undone; a reversible action happens at once and offers Undo (`announce(…, { undo })`).
- Visual changes that revise `docs/06-web-design.md` update that doc and add an ADR, and say in `docs/ux-laws.md` which law they serve.
- Terminology: workspace, project, issue, board, backlog, epic, milestone, workflow, transition, approval, agent run, inbox, My work.

## Brand Commitments
- Name: "Schoty" is the proposed public name (ADR 0067, pending operator review).
- Schoty's own design language (ADR 0133): it must not use Atlassian, Huly or other third-party trademarks, icons, fonts or assets.
- Existing visual system and direction: `docs/06-web-design.md`, `docs/ux-modernization/DESIGN-DIRECTION.md`.

## Evidence on Hand
- Fixture stack and seed kit in `qa/` (Atlas Platform, Marketing Site, Starter projects).
- UX audits, journeys and screenshots in `docs/ux-modernization/`.
- No user testimonials, usage metrics or benchmarks exist; do not invent them.

## Product Principles
1. Personal work first: the single user's daily loop (capture, find, move, finish) is the default case; team features must not slow it down.
2. Agents are colleagues with limits: show what an agent is doing, what it needs from the user, and what it costs, and never let it act past its scope without approval.
3. Content over chrome: titles, keys, people and dates are the loudest thing on screen.
4. Fast and keyboard-first; every action reachable without a mouse.
5. The user owns the instance and the data; nothing depends on a cloud service.
6. The Laws of UX govern design decisions (ADR 0208, docs/ux-laws.md): large enough targets, one filled button per view, searchable choices, forgiving input, undo over confirm, a skeleton for every wait, steps and progress for goals, and a designed end to every flow.

## Accessibility & Inclusion
WCAG 2.2 AA target: keyboard navigation and a drag alternative, visible focus, accessible names and live-region announcements, focus trap and restoration in dialogs, colour never the only status signal, 200% zoom, 3:1 non-text contrast, reduced motion, touch-safe inputs (16px fields, no focus-on-open on coarse pointers), targets of at least 32px with a mouse and 44px for touch with 8px between separate targets (ADR 0208). Light, dark and system modes (`docs/06-web-design.md`).
