# ADR 0171 — Shell states: archived projects, links to what is gone, ended sessions and the phone top bar

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0193 (a page for an unknown workspace; `/account` and `/admin` wait in their own frame)
- Amends — ADR 0011 (how archived projects are reached on the web), ADR 0023 and ADR 0155 (ended sessions), ADR 0072 (the
  phone top bar), ADR 0162 and ADR 0168 (the drawer), ADR 0164 §7 (the loading outline)

## Context

The pre-release QA of `develop` f275947 found states the shell did not handle: a link to a deleted view asked for it for
ever behind "Loading projects…"; an archived project's pages, and any unknown project link, silently showed the Projects
page; a revoked session or a disabled account kept its open tab "Live" for up to a heartbeat, and the client never
noticed a connection that died without closing; every short page scrolled by the length of the navigator's list.

## Decision

1. **Archived projects open read-only.** A project named in the address is looked up in the workspace's active projects,
   then read by id. An archived one opens its Board, Issues, Epics and Milestones as for a reader without write access, under
   a note that it is archived and where a manager restores it. It joins the scope of its own pages only: the navigator, the
   pickers and New issue still list active projects. The Projects page lists archived projects the reader can open in a folded
   group at its end.
2. **Links to what is gone say so.** A refused read (4xx) is an answer and is not retried. A view or project that cannot be
   opened shows one state with its reason and a link to the projects; when a project or issue is in another of the reader's
   workspaces, it links there. The shell waits only for the first answer about a view named in the address, whatever it is.
3. **Ended sessions show at once.** The change that ends a person's sessions wakes their event streams once it commits
   (ADR 0023). The client treats two and a half heartbeats of silence as a lost connection, and a refused connection asks who is
   signed in. "Your session ended" is drawn by the app, so Account, Instance administration and Demo data show it too.
4. **Events refetch what they can have changed.** Comments and attachments refetch their issue, dashboards their data,
   and so on; only projects, published workflows, memberships and unknown kinds refetch everything.
5. **The drawer** is closed by a click beside it that does nothing else, and leaves the account button in the top bar.
6. **The phone top bar** still scrolls away with the page, so lists keep the whole screen, and comes back over the page on
   scrolling up. Opening Menu from there goes to the top; Escape goes back.
7. **The loading outline** draws New issue and the New project buttons as this device last saw them, since they depend on
   a role and projects still loading, and reserves the splitter's place.

## Consequences

- No API contract, schema or migration change. `presence_denied` now carries the issue id it was asked about.
- Opening an archived project costs one more read. A not-available state reads the same id in each other workspace the
  person belongs to.
- Text a person zooms (without page zoom) stacks the issue view's properties sooner: its widths are in rem.
