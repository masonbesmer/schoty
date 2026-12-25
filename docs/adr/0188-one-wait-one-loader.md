# ADR 0188 — Nothing moves while a page loads

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0164 §7 and §8 (the first load, an issue's parts), ADR 0185 (which pages wait as one, skeletons)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: the load-stability findings R11-1 to R11-7, and R01-1,
  R01-3, R01-4, R02-7, R03-1, R03-2, R04-2, R04-4, R05-13, R06-1, R06-2, R08-6; and the reviews of the pass, REV1-2,
  REV1-3, REV2-10, REV2-11, REV2-18

## Context

Layout shift was measured on the main routes with a cold and a slow connection. Three causes came back everywhere: parts
of a page that arrived one after the other and pushed those below them down; a scrollbar that appeared with the data and
moved the page sideways; and loaders that replaced each other, each fading in anew. A failed read added a fourth: a page
could sit on its loader for good, or fall back to one when it was asked for again.

## Decision

1. **The scrollbar's room is kept from the start** (`html { scrollbar-gutter: stable }`). Where the system draws classic
   scrollbars a page is about 15px narrower, also when it does not scroll. The strip has the shell's colour, and the
   backdrop's while a dialog is open (`--backdrop-canvas`).
2. **One wait shows one loader.** The 150ms before a loader shows count from the start of the wait and not again from
   each loader that takes over (`waitClock.ts`). The words are the same through the first stages: "Loading Schoty…". The
   settings of a project opened by its address wait behind one loader too ("Loading project…"). Under reduced motion the
   delay stays and the fade goes.
3. **A page drawn from several reads waits for them once.** It shows one `PageLoading` until each has answered or
   failed, then draws whole. It does not go back to the loader later: a refresh, or a part asked for again, changes in
   place, because a half-written answer may stand there. This now also holds for Account, Dashboards and a dashboard,
   Approvals, a run, Labels, Milestones, Members, the Audit log, an open project's settings and `/admin`. A dashboard's
   header waits as well, unless the list it was opened from has said its name already: a name and an Edit button that
   arrive in a drawn header give it a second line on a phone.
4. **Names count as data, and the wait for them ends once.** Issue rows and cards wait for the labels, types, milestones
   and people they name, so no row changes when a name arrives. The wait ends with the first answer or the first failure
   of each lookup, or after 8 seconds when one does not answer at all. In an issue list these count once for each lookup
   for as long as the page is there, not again for each filter, sort or mode. As long as the reader stays on the page with the
   same mode, filter and sort it never goes back to a skeleton or a loader, also when a failed lookup is asked again.
   Lists, the board, epics, My work, dashboards, Approvals and Labels use the one rule, `useLookups` in `settled.ts`; a
   query's `isPending` must not decide this, because a query that failed is pending again each time it is asked. The
   first parts of a settings page have the same limit (`useFirstLoad`). What is missing then is said in neutral words
   ("Status not loaded", "Name not loaded"), not with an id and not with a claim about the person, and one quiet line
   above the list offers Try again (`NamesMissing`). Without its issue types a project's Issues page is one list; the
   groups take its place when the types arrive.
5. **Skeletons are the real slots.** The Issues skeleton uses the row's own classes and draws the column names; the
   board's has four lanes with the board's measures. A change to the columns therefore reaches its skeleton.
6. **An issue is drawn once its data and the editor are here**, inside its own frame with the empty panel beside it. Its
   parts are held back while their reads keep landing, however slow the connection; a read that hangs holds them for 5
   seconds after the last one that landed (it was 1.5 seconds from the start, which let them in one by one on slow
   connections).
7. **A failed read says what is missing and offers Try again**: `LoadFailed`, everywhere, `inline` in a lane, a panel
   section or a dialog. The block stays, with focus on its button and "Trying again…", until the answer. Only names that
   are missing from a list that is there have the quiet line of decision 4 instead.
8. **The theme chosen on the device is applied before the first paint**, by `public/theme.js`, a script of its own
   because the Content-Security-Policy refuses inline ones.
9. **`/account` and `/admin` wait in their own frame**, title included, and the code of a lazy page is fetched beside
   the workspace's data instead of after it.
10. **What decides the chips of New issue is asked for when the pointer or focus reaches its button**, so that the
    dialog does not grow a row after it opens.

## Alternatives not taken

- Placeholders with a guessed height for each part (a stage graph, a dashboard's widgets): the height depends on the
  data, so they jump anyway.
- A longer delay of 250 to 300ms: the restarts were the defect, not the length.
- A reserved second line in a dashboard's header on phones: wrong for short names and for readers who cannot edit.
- Restoring the scroll position after a reload: it has to agree with anchors, paged lists and the issue view, and is a
  follow-up.

## Consequences

- A page waits for its slowest read. When one read fails or is slow the rest shows later than before, but together. The
  limit of 8 seconds is for names and for the parts of a settings page; what a page is about has none.
- With the C key on a slow connection New issue can still grow by a row once.
- Specs wait for `.issue-list [data-issue]`, since `.issue-list` also exists while a list loads.
- Still moving, and known: a calendar or timeline that steps to another period on a slow connection changes its height
  once the rows arrive; at 320px the filters of Agents move by one line once.
- The local preview reads 0.011 (desktop) and 0.019 (phone) on every page, because Vite inserts the stylesheet late. The
  figure to judge is that of a production build: 0 on My work, Issues, Board, Inbox, Members and an issue (1280 by 800,
  cold cache, local network).
