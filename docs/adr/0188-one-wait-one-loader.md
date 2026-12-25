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
3. **Every page is painted whole, and the page before it stays till then** (revised 2026-12-25: before, a page drew its
   header at the click and its content later, which is a step of its own). A page change is one step, or two when it is slow.
   - *One mechanism for all pages* (`PageLayer`, `useHeldRoute`). The next page is made outside the document and takes its
     place in the frame in which every first read it asked for has answered or failed, its code included. It has a query
     client of its own over the shared cache, which knows what the page asked for, so a new page or part is waited for
     without being listed. After 350 ms (600 while answers are still coming in) one loader stands for the whole page,
     header included. A read that hangs ends the wait as in decision 6; the page is then drawn with its own loaders.
   - *A page* is what `pageOf` (route.ts) names. Its filter, sort, mode and grouping are not a new page (decision 11), nor is
     an item of Settings, which opens under its list, where something may be typed; it is held in the same way there.
   - *What was answered at once still is*: the navigator marks the new row at the click, and the link pressed reads as
     pressed. On a phone the menu goes together with the page, not before it.
   - *Place and focus*: a new page starts at its top; Back and Forward lead to where it was left. Focus on a link of a menu
     that the next page has too (sections of Settings, tabs of a project) stays on that link.
   - *A page does not go back to its loader later*: a refresh, or a part asked for again, changes in place, because a
     half-written answer may stand there. `/account` and `/admin` follow the same rule in their own frame.
   - *A page that is being left stays as it was*: the form that led on stays off, so it is not sent twice, and what was just
     deleted does not say that it is not available.
   - Code of other pages is fetched once the first page is drawn and the browser is idle, not with Save-Data. A failure
     to do so is not kept: the page asks again when it is opened.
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
5. **Skeletons are the real slots.** They are for a list or board whose read hangs; a page on its way has one loader. The Issues skeleton uses the row's own classes and draws the column names; the
   board's has four lanes with the board's measures. A change to the columns therefore reaches its skeleton.
6. **An issue is painted whole** (revised 2026-12-25, after the owner's review; before, its title and description came
   first and the rest was held back out of sight until the last read was in, which still looked like a page falling into
   place). Title, description, sections, activity and panel become visible in one frame, from every way of opening it.
   - *The page it is opened from stays.* The address changes at the press and the card, row, link or arrow pressed reads
     as pressed (`data-opening`); the board, list or issue stays on screen and in use (`useKept`, keep.tsx). The issue is
     made meanwhile outside the document (`Staged`), so the page there is not styled, searched or read out twice. When
     everything is here it takes its place in one step. After 350 ms (or 600, decision 3) its frame does, with one loader,
     at once and not after another delay. So there is one change, or two when it is slow. An address opened directly has
     the loader of the first page from the start.
   - *Until then it was never open.* The tab keeps the name of the page on screen; focus and scroll stay. Another issue
     or page asked for meanwhile takes the place of the entry in the history, so Back never leads to an issue nobody saw.
     Escape calls it off and leaves what is on screen, also an issue whose sibling was asked for. So does a dialog, menu or
     popover opened from the page that stays: hidden with that page, a dialog would still take every press.
   - *What it waits for* is every first read that its page is drawn from, told by what is read (`drawsIssue`,
     settled.ts), so a new part is waited for without being listed; then the code and the fonts of the formulas and code
     blocks in it, without which they are blank or change their look a moment later. The path, the type, the parent and
     the arrows between sub-issues belong to it. Not waited for: the reads of the "…" menu (watching, transitions) and
     the pictures in a text, which can take any time.
   - *A read that hangs* is waited for 1.5 seconds after the last answer, or three times as long as reads take on this
     connection, at most 3 seconds (it was 5). Then the issue is drawn whole, and that part has one line of its own for
     the rest of the visit: "Loading sub-issues…", then "Show sub-issues", "No sub-issues here." or that they could not
     be loaded, with Try again (`useLate`, late.tsx). The content comes with the press on Show, so a late answer moves
     nothing.
   - *Reads start early.* All parts are asked for together, at the press: the issue itself stands in from the list or
     board that holds it (`knownIssue`), so its parts do not wait for it. A pointer or focus that rests on a link to an
     issue for 100 ms reads it ahead (`warmIssue`), at most once in 400 ms; touch does not. What was read in the last 5
     seconds is not read again when the issue opens, unless a live event says that it changed. The workspace's AI
     providers and agent profiles are read once, a second after it opened, and count as new for a minute.
7. **A failed read says what is missing and offers Try again**: `LoadFailed`, everywhere, `inline` in a lane, a panel
   section or a dialog. The block stays, with focus on its button and "Trying again…", until the answer, also when a live
   event or a return to the window asks again (`keepFailures`). Only names that
   are missing from a list that is there have the quiet line of decision 4 instead.
8. **The theme chosen on the device is applied before the first paint**, by `public/theme.js`, a script of its own
   because the Content-Security-Policy refuses inline ones.
9. **`/account` and `/admin` wait in their own frame**, title included, and the code of a lazy page is fetched beside
   the workspace's data instead of after it.
10. **What decides the chips of New issue is asked for when the pointer or focus reaches its button**, and a second after a
    project's page is there, for the C key and for touch, so that the dialog does not grow a row after it opens.
11. **Rows stay until the next ones are here** (added 2026-12-25). A sort, filter, mode or grouping answers in its control at
    once; the rows, cards and counts are replaced together when the new ones can be drawn (`Stays`, `useStands`). Meanwhile
    they take neither a press nor the keyboard (`useStill`), and fade after 350 ms. After 3 seconds they give way to the
    skeleton, so that a read that hangs, or no connection, cannot hold a list. A board waits for all its lanes and asks again
    for one whose read was dropped. The skeleton is for a list that shows nothing yet or has waited that long.
12. **The first load is the outline, then everything** (added 2026-12-25). The navigator's names and counts, the account and the
    first page come in one frame. After a second a navigator that is ready no longer waits for the page.

## Alternatives not taken

- For decision 6: drawing the title and description first (what the owner saw as falling into place); the loader at once,
  without holding the page (a flash of an empty frame on every quick opening); React transitions with Suspense (every
  read of the issue page would have to be a suspending one, and they would then start one after another); making the
  issue inside the page but not visible (each change to it had the browser style the whole board again, and tests and
  assistive technology found two issues).
- For decision 3: one gate in each page (a list of reads in every page, which the next part forgets to join); a title and a
  skeleton at once (what was there: two steps on four first visits of five).
- Placeholders with a guessed height for each part (a stage graph, a dashboard's widgets): the height depends on the
  data, so they jump anyway.
- A longer delay of 250 to 300ms: the restarts were the defect, not the length.
- A reserved second line in a dashboard's header on phones: wrong for short names and for readers who cannot edit.
- Restoring the scroll position after a reload: it has to agree with anchors, paged lists and the issue view, and is a
  follow-up.

## Consequences

- While a page or an issue gets ready the address names it and the page on screen is still the one before; a script or test
  that reads the page right after the press has to wait for something only the next one has.
- Nothing on a page has a size before it is shown. What measures, scrolls or focuses when it is first drawn depends on
  `useOnScreen()` or a `ResizeObserver` (keep.tsx).
- The page under an open issue has the route without the issue (`PageRoute`), so opening and closing one does not draw it
  again; what has to act when it comes back registers in `uncovered`.
- A page waits for its slowest read. When one read fails or is slow the rest shows later than before, but together. The
  limit of 8 seconds is for names and for the parts of a settings page; what a page is about has none.
- Within a second of a project's page, on a slow connection, New issue opened by the C key can still grow by a row once.
- Specs wait for `.issue-list [data-issue]`, since `.issue-list` also exists while a list loads.
- Still moving, and known: a calendar or timeline that steps to another period on a slow connection changes its height
  once the rows arrive; at 320px the filters of Agents move by one line once.
- The local preview reads 0.011 (desktop) and 0.019 (phone) on every page, because Vite inserts the stylesheet late. The
  figure to judge is that of a production build: 0 on My work, Issues, Board, Inbox, Members and an issue (1280 by 800,
  cold cache, local network).
