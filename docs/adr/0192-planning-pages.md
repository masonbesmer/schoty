# ADR 0192 — Planning pages: quiet bars, whole pages, a chart that says its dates

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0058 (the import's preview), ADR 0162 §5 and §7 (agenda, timeline), ADR 0166 (My work, Epics,
  Milestones), ADR 0176 §9 (the calendar's agenda)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R05 and R07b-15

## Context

The timeline was a wall of solid accent bars whose titles changed colour half way, with bare day numbers that repeated
from month to month. A phone on its side showed one and a third weeks of the calendar. Dashboards drew empty frames that
then changed size, and a dragged tile could add a column to the grid.

## Decision

1. **Timeline bars are a 22% accent tint with ink text**, a 3px accent edge on the first day and a 1px line in 72% of
   the hue. The line is needed: the tint alone is about 1.4:1 against the page, and a bar's end is its due date. Closed
   issues are the same in grey, with a status mark and a struck-through title. The solid accent is for today.
2. **The axis names its months.** Every day when its number fits, else Mondays, else the months by name; the first label
   of each month carries the month; today is always labelled. A dragged bar shows its dates.
3. **The calendar is an agenda also on a short touch screen** (500px or less, with a finger), as it is at 46rem or
   narrower.
4. **While the next period loads the last one stays, dimmed**, instead of a loader. The calendar's grid moves to the new
   days at once, because the keyboard puts the focus there.
5. **A dashboard waits as a page**, header included (ADR 0188 §3), and then draws all its widgets. It asks for itself
   and for its data at the same time. The mark of a late date is not waited for: it comes a moment later and moves
   nothing. In the editor a tile has a neutral edge, and the accent when it is pointed at, focused or held. Delete
   dashboard is at the foot of the editor, away from Save. A dragged tile shows where it will land, dashed where it
   cannot. Lists of counts are at most 24rem wide, so a number is near its word, and the whole row opens it.
6. **Epics and Milestones have the Issues page's column**, 104rem. Progress tracks have a `--control-line` edge, so an
   empty one can be seen. A milestone's name wraps and is never cut.
7. **My work is a 72rem column.** In a workspace without projects My work, My issues and All issues say so, with Create
   a project for those who may, and draw no filters.
8. **The preview of a CSV import starts with how many rows are ready and how many have errors**, and is cards on a
   phone. Focus stays on Preview, as ADR 0129 has it.
9. **A page or list that could not be loaded never reads as empty**: calendar, timeline, epics, milestones and
   dashboards use `LoadFailed`; a dashboard the reader may not see says it is not available.

## Alternatives not taken

- The plain tint without the line: a bar's end would not be visible enough. To get it, delete `--bar-edge` in
  styles.css.
- An axis that stays in view while the page scrolls: the timeline would have to scroll in both directions, and the today
  line and the arrows need a new element for that. Follow-up.
- New dashboard as a button and a dialog, and Undo for a drag that changes dates: follow-ups.
- Two lines for a milestone's name: cutting it would also cut its focus ring and touch area.

## Consequences

- With 44px day and "+n" buttons a month is taller on a touch tablet: 1029px instead of 940px at 768 by 1024.
- A dashboard shows nothing until its slowest answer is in, but for its name when it was opened from the list.
- At 768px a milestone with a long fact ("2 of 20 done, 2 canceled") still takes two lines where its neighbours take
  one.
- Stepping to a period with more or fewer rows still changes the page's height on a slow connection.
