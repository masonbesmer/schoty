# ADR 0164 — Page-load performance: set-based status categories, compressed reads, scoped loading states

- Status — Accepted
- Date — 2026-12-21
- Amended by — ADR 0188 (§4: the other pages' code is fetched when the browser is idle; §6: a page has one loader, no
  scoped ones, until it is drawn whole; §7: one delay for one wait, the theme before the first paint, the outline is filled
  once; §8: an issue is painted whole, title and description included)
- Amends — ADR 0083 (status-category filters and default boards), ADR 0091 and ADR 0133 (loading text becomes a loading
  state), A08-2 (event-stream refetches)
- Evidence — `apps/server/cmd/pagebench` and a cold-cache browser run, before and after, in
  `docs/evidence/perf-0164/README.md`

## Context

The operator reported that the web app was slow to load and showed no loading animation. Measured on a local
instance with the QA seed kit and 3,000 more issues (`cmd/pagebench`, one request at a time):

- A project's Board took **23 s** of API time: each column's cards took 3.4–7.7 s. The issue query called
  `schoty_status_category(…)` (a SQL function that reads the workflow definition, about 70 µs a call) for every issue,
  and for a board column the planner ran the project's issue scan once per status mapping, so one column made about
  100,000 calls. The Issues page's category lists (backlog, todo, …) took about 200 ms each for the same reason, and
  My work's open-issue filter expanded each issue's workflow JSON.
- A saved-view list asked which projects the caller can read once per view (24 identical queries for one request).
- API JSON was sent uncompressed (the 66 KB My work answer, 50 KB card pages); only static assets were gzipped.
- The web app was one 1.2 MB script (358 KB gzipped), including the workflow graph library and every admin page,
  and drew nothing until it had run.
- Every query of a first page load ran twice: the event stream refetched everything when it first subscribed, while
  the page's first reads were still in flight.
- Loading states were plain "Loading …" text.

## Decision

1. **Status categories as sets.** Issue queries (filters, board columns, backlog, hide-closed and hide-released) test
   an issue's status category with two uncorrelated lookups of (project, type, status) built once per query
   (`categorizedStatuses`), which PostgreSQL runs as hashed subplans. The expression keeps
   `schoty_status_category`'s NULL result for a status its workflow lacks (`CASE … THEN true … THEN false END`), so
   `not`, `or` and `NOT (… AND …)` around it behave as before. My work's open-issue filter uses the same set. The SQL
   function stays for the migrations and queries that use it once per row of a small set.
2. **Project access once per transaction.** Inside a workspace transaction under the shared workspace lock
   (`inWorkspace` without `write`) `issueProjects` remembers its answers. Everything that changes project access
   (grants, creating, editing or archiving a project, member roles) takes the exclusive lock, so the answer cannot
   change while the shared one is held; transactions under the exclusive lock still ask every time.
3. **Compressed API reads.** Text responses (JSON, problem JSON, CSV, Markdown, plain text) of `GET` requests and of
   `POST …/issues/query` are gzipped (level 1) when the client accepts gzip and the body reaches 1 KiB. Writes are never
   compressed: responses that show a secret once (new tokens, invites, recovery codes) come from writes, so a
   compression side channel (BREACH) has nothing to measure. ETags are unchanged: they name the resource version for
   `If-Match`, not the bytes. `Vary: Accept-Encoding` is set on every eligible response.
4. **Smaller first download.** Settings (with the automation graph), Agents (with the stage graph), Calendar,
   Timeline, Dashboards, Account, Instance admin and Seed load when first opened (`lazyComponent`), with the same
   reload notice as the editor when a chunk is gone after an upgrade (A14-2). `index.html` shows a spinner with
   "Loading Schoty…" until the app renders.
5. **One read per query on first load.** The event stream holds the workspace's reads (`GET` and the issue query) in
   the API client until its first subscription, at most 400 ms (`SUBSCRIBE_WAIT_MS`). Reads let go by the subscription
   are newer than the stream's start, so on subscribing the stream refetches only data read before it was created
   (each query's fetch start is recorded by `trackFetchStarts`). If the wait runs out, the connection fails or access
   is refused, the reads go ahead and the first subscription refetches everything, as before (A08-2's guarantee holds
   either way).
6. **Scoped loading states.** `Loading` (apps/web/src/loading.tsx) replaces the plain loading text: a 14 px spinner in
   the accent colour beside the same text, still a `status`, fading in after 150 ms so a quick answer never flashes it.
   Only the region that waits shows one. A board waiting for its columns shows three placeholder columns; a column
   waiting for its cards shows placeholder cards; a project's issue list shows placeholder rows. Placeholders are
   hidden from assistive technology; the status beside them names what is loading. Under `prefers-reduced-motion` the
   spinner and placeholders stand still (the existing rule stops all animation).
7. **A shell that keeps its shape on first load** (added 2026-12-21). After a refresh the page went through four
   layouts: a centred "Connecting…" card, a top bar without its controls over a full-width "Loading workspaces…", the
   same without a navigator over "Loading projects…", then the navigator pushing the content 280px right and growing
   rows as saved views arrived. Now `ShellOutline` (Shell.tsx) draws the top bar, the navigator (its fixed rows,
   placeholder project rows) and the content card where they will be, sized from the stored navigator preferences,
   from the first render of `/` until the workspaces and the upgrade notice are known; then `NavigatorOutline` keeps
   the navigator until the projects, the saved views and a saved view opened by address have loaded, all in parallel.
   The outline's controls are `inert`; the content card's `Loading` names what is loading. The editor chunk is
   fetched once the workspace shows (`LazyEditor.preload()`), and a chunk already loaded draws at once instead of a
   Suspense fallback, so an issue's description no longer grows from a loading line into the editor.
8. **An issue's parts appear together** (added 2026-12-21). Sub-issues, attachments, references, assist, agent runs,
   Git and plugin links, activity and the properties read on their own, and each pushed what was below it down as it
   landed. They still read in parallel, but stay hidden behind one "Loading issue details…" under the description until
   the first reads are in (`useSettled`, settled.ts), for at most 1.5 s, so a slow read cannot hold the issue back.
   Title and description show at once; a comment link (`#comment-…`) does not wait, since it scrolls to its comment.

## Consequences

- Board: 23.2 s → 0.29 s of API time per page (each column 3.4–7.7 s → about 30 ms); Issues: 1.1 s → 0.20 s; My
  work 74 → 43 ms; responses 5–7× smaller on the wire. In the browser, a cold-cache Board shows its cards after 1.4 s
  instead of 12.7 s (`docs/evidence/perf-0164`).
- The first script is 714 KB (208 KB gzipped), down from 1,234 KB (358 KB).
- No API contract, schema or migration change; the iOS app (change freeze) gets the compressed reads through
  URLSession's automatic gzip handling and needs nothing (no IOS-DEBT entry).
- Search is unchanged (about 250 ms for a word in every title of 3,000 issues): its full-text and trigram operators
  are not leakproof, so under row-level security PostgreSQL cannot use their GIN indexes. Fixing that needs a stored
  search vector or a decision about leakproof operators: a follow-up, not part of this ADR.
- `task bench-pages` runs `cmd/pagebench` against any running instance (read-only) to measure a later change.
