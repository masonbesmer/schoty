# ADR 0191 — Issue view: one frame, dates that agree, comments that read as they were written

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0085 (conflicts), ADR 0086 (reply box, custom fields), ADR 0088 (New issue on a phone), ADR 0089 §7 (open
  blockers), ADR 0092 (sub-issue rows), ADR 0093 (Status history), ADR 0108 (attachment rows), ADR 0111 (description
  edits in Activity), ADR 0161 §5 (when the panel stands beside the text), ADR 0177 (the conflict notice)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R03, R03b, R03c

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
5. **A status change shows with the server's answer**; until then the row is busy and its lozenge is dimmed.
6. **Custom fields open beside their row**, with the save row always in view. It is still one form for all of them.
7. **A conflict is a warning with two equal choices.** Either destroys somebody's text, so neither is filled. The newer
   version is shown in a box of at most 40% of the window's height.
8. **The panel's last section is "Status history"**, the word used everywhere else.
9. **Posted text and the editor share one set of rules** for lists, tables, dividers, sub- and superscript and formulas.
   A comment shows a formula as text at once and drawn when KaTeX has loaded; pages without a formula never ask for it.
10. **Headings in the editor are in em**: 20px, 16px and, from level 3 down, the text size at weight 600.
11. **Consecutive description edits by one person are one row in Activity** ("Description edited · 4 times"). The record
    on the server is unchanged.
12. **Reply: Cancel stands beside Send.** Edit comment has the insert row, without Attach, and is 46rem wide.
13. **The formatting menu is one row that scrolls sideways** on touch and at 650px or less. The "@" list never covers
    the line that is typed on.
14. **An attachment row** is a 42 by 31.5px picture or a file tile, the name over size and date, and a delete button.
15. **On a phone the New issue header shows the project's key only**, so it takes one row, or two with a template.

## Alternatives not taken

- One small editor for each custom field, editing a comment in place, and folding unset properties: larger changes,
  follow-ups.
- Showing the picked status at once: a refusal is common for a transition and keeps the popup open with its reason.
- Fewer rows in Activity on the server: it would weaken the audit record.
- A progress bar for uploads: the client's `fetch` reports no progress. The Attach button spins instead.
- Moving the date card to its row, a 75-character measure for descriptions, and the other questions of ADRs 0088, 0089
  and 0161: left to the operator.

## Consequences

- On a slow connection the title and description stand alone longer; nothing under them moves later.
- While an address is typed, the words that become the link are marked with the CSS Custom Highlight API. A browser
  without it makes the link all the same and marks nothing.
- No API change.
