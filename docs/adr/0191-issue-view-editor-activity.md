# ADR 0191 — Issue view: one frame, dates that agree, comments that read as they were written

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0085 (conflicts, limits on formulas), ADR 0086 (reply box, custom fields), ADR 0088 (New issue on a
  phone), ADR 0089 §7 (open blockers), ADR 0092 (sub-issue rows), ADR 0093 (Status history), ADR 0108 (attachment rows),
  ADR 0111 (description edits in Activity), ADR 0161 §5 (when the panel stands beside the text), ADR 0177 (the conflict
  notice)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R03, R03b, R03c, and REV1-1 and
  REV3-4 of the code reviews

## Context

Between 720 and 840px of view width the properties panel was wider than the text. A due date before the start date was
only refused by the server, and the same value was offered again. Posted comments showed formulas as source, tables
without edges and lists without their numbering, since the editor's styles come with the editor. Every autosave of a
description added a row to Activity.

## Decision

1. **The panel stands beside the text from 60rem of view width** (840px), under it below that.
2. **A label is level with the first line of its value**, and the focus ring of a value is inside it, where it is not
   cut.
3. **Start and due dates bound each other.** Days outside the bound cannot be picked, are struck through as well as
   grey, and one line under the typed date gives the bound. When the server refuses a date the notice offers Change
   date, not Try again.
4. **Open blockers switch the transitions off** until the box that says to change the status anyway is ticked; the popup
   opens on that box. Direct moves (open transitions) are not held back, as before.
5. **A status change shows with the server's answer**; until then the row is busy and its lozenge is dimmed. The lozenge
   has the workflow's own colour for the status, as in every list.
6. **Custom fields open beside their row**, with the save row always in view. It is still one form for all of them.
7. **A conflict is a warning with two equal choices.** Either destroys somebody's text, so neither is filled. The newer
   version is shown in a box of at most 40% of the window's height.
8. **The panel's last section is "Status history"**, the word used everywhere else.
9. **Posted text and the editor share one set of rules** for lists, tables, dividers, sub- and superscript and formulas.
   A comment shows a formula as text at once and drawn when KaTeX has loaded. KaTeX is not part of a page's first load:
   it comes with the editor, which is fetched once the workspace has loaded, and nothing waits for it.
10. **Headings in the editor are in em**: 20px, 16px and, from level 3 down, the text size at weight 600.
11. **Consecutive description edits by one person are one row in Activity** ("Description edited · 4 times"). The record
    on the server is unchanged.
12. **Reply: Cancel stands beside Send.** Edit comment has the insert row, without Attach, and is 46rem wide.
13. **The formatting menu is one row that scrolls sideways** on touch and at 650px or less. The "@" list never covers
    the line that is typed on.
14. **An attachment row** is a 42 by 31.5px picture or a file tile, the name over size and date, and a delete button.
15. **On a phone the New issue header shows the project's key only**, so it takes one row, or two with a template.
16. **Formulas have limits**, the same in the editor and for a reader (`packages/editor/src/formula.ts`), since whoever
    may comment writes what everybody else opens. The formulas of one text are drawn in reading order until they cost
    5,000 together (about the elements they turn into, some 30 medium formulas). Braces nest at most 20 deep, the drawn
    elements at most 80, and a formula that defines a macro is not drawn. What is past a limit shows as its LaTeX
    source. What a formula draws is cut at its own box, so it cannot cover the page: one of its own line scrolls sideways
    when it is wide (and is a tab stop then), one within a line is cut at the text's width.
17. **A fault in one text stays in that text** (`RichBoundary`): in place of a description, comment or template that
    cannot be drawn stand its plain words, under a line that says so, and the page around it works. Blocks nested more
    than 100 deep show as their words, and the spans of one table row stop at 200 columns.

## Alternatives not taken

- One small editor for each custom field, editing a comment in place, and folding unset properties: larger changes,
  follow-ups.
- Showing the picked status at once: a refusal is common for a transition and keeps the popup open with its reason.
- Fewer rows in Activity on the server: it would weaken the audit record.
- A progress bar for uploads: the client's `fetch` reports no progress. The Attach button spins instead.
- Only catching KaTeX's errors: some short inputs do not fail but hold the page for more than 100 seconds.
- Moving the date card to its row, a 75-character measure for descriptions, and the other questions of ADRs 0088, 0089
  and 0161: left to the operator.

## Consequences

- On a slow connection the title and description stand alone longer; nothing under them moves later.
- While an address is typed, the words that become the link are marked with the CSS Custom Highlight API. A browser
  without it makes the link all the same and marks nothing.
- A text with many formulas shows the later ones as source, without a word why. A formula with macros of its own was
  drawn before and is not now.
- A wide formula within a line is cut without a way to scroll it. The way out for its writer is a line of its own.
- When KaTeX's fonts arrive, the words after each formula in a line move sideways. An issue with about 20 formulas shifts
  by 0.07 on desktop and 0.006 on a phone; this was so before the formulas were cut.
- The limit is for one text: many heavy comments on one issue still add up, about 50 to 75ms each.
- No API change.
