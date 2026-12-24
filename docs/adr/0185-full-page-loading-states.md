# ADR 0185 — A page that waits fills the page

- Status — Accepted
- Date — 2026-12-24
- Amended by — ADR 0188 (more pages wait as one; skeletons are the real slots; one delay for one wait)
- Amends — ADR 0164 (decision 6, scoped loading states)
- Evidence — operator review, 2026-12-24, with a screenshot of the Issues page loading (a 14px spinner and "Loading
  issues…" in a corner over six short placeholder rows, in an otherwise empty 1700px panel): "I hate this loading
  screen too. these are all over the app where it shows a tiny loading text. stop that show more full screen loading
  experiences"

## Context

ADR 0164 gave every wait the same state: a 14px spinner beside one line of muted text, at the top left of whatever
waited. For a part of a page that is right. For a whole page it left the content area empty but for one small line.

## Decision

1. **`PageLoading`** (apps/web/src/loading.tsx) is the state of a page that waits. It fills the content area
   (`--page-rest`: the window less the top bar and a page header, at least 14rem) and centres a 2.5rem spinner over the
   text that names what is loading, at `--text-lg` in `--ink`. It is still a `status`, and still fades in after 150ms.
   In a settings panel, the sign-in card or a dialog it is 10rem tall: there the panel is what waits. The app's first
   paint (`.boot`) has the same look.
2. **Pages whose shape is known before their data show it.** `SkeletonRows` (the Issues page, saved list views) and
   `SkeletonBoard` (a board, and a project waiting for its board) fill the same space and fade out at the foot. The
   Issues page's skeleton has ADR 0183's shape (bordered groups; a key, a title over a second line, a date and an age)
   and its page column (ADR 0186 took back ADR 0184's two widths). A column waiting for its cards shows five placeholder cards. The status of a skeleton is
   read by assistive technology and not drawn.
3. **`Loading` stays for a part of a page**: an issue's references and details, sub-issues, the editor, a select's
   options, search suggestions, project notification rules, a workflow version. Its spinner is 1rem.

Pages that now use `PageLoading`: the shell before the session, the workspaces or the projects are known; a project,
view, calendar, timeline or lazily loaded page; an issue; the trash; My work; the inbox; notification settings; epics
and an epic; search results; agent runs and a run; the projects page; and the panels of Account, Tokens, Workspaces,
People, Backups, Workflows, Storage and Audit.

## Consequences

- No layout jump from a loading state: a skeleton clips to `--page-rest` and a loader is that tall, so neither adds a
  scrollbar.
- Tests that wait for `.loading:not(.visually-hidden), .skeleton-line` or for a `status` naming "Loading" keep working:
  the status keeps its class, role and text.
- Visual baselines that catch a loading state change.
- iOS has its own loading states; nothing for it to catch up on.
