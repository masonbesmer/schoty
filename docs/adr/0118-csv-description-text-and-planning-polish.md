# ADR 0118 — CSV descriptions as plain text, header guesses, and release notes without duplicated epics

- Status — Accepted 2026-12-18 (operator review); §1 superseded by ADR 0142: the description column is Markdown again, with minimal escaping; §1 and §5 amended by ADR 0129: the importer drops the formula guard, links keep their address, "Next:" names the rule's zone
- Date — 2026-12-15
- Amends — ADR 0105 §2 (the export's `description` column is Markdown), ADR 0058 (importer's column guesses, row errors), ADR 0106 §3 (release notes), ADR 0042

## Context

The QA run of 2026-12-15 found that a CSV exported from Schoty and imported back adds a backslash before every Markdown-special character of a description, and that each further round trip doubles them (A08-1): the export wrote `richtext.Markdown`, whose escaper makes the text safe to render, while the importer reads the cell as plain text (`richtext.FromText`; there is no server-side Markdown reader, ADR 0058). The same run found a "Assignee" column and an "ID" or "Issue key" column left unmapped (A17-1, A08-4), a row's parent error hidden by another error of the row (A08-3), "Import 1 issues" and two regions named "Import CSV" (A08-5), mixed date formats on planning screens (A08-6), a stale "4 issues are not done" in the Release dialog (A17-2), epics listed beside their sub-issues in release notes (A17-8), and dialogs of the milestone list dropping focus (A15-13).

## Decision

1. **Descriptions are plain text in the CSV, both ways (A08-1).** Option chosen: export plain text. A Markdown reader on the server would be a new parser with its own escaping and security surface for one column, and would reinterpret every hand-written plain-text cell (`2*3*4`, `my_var_name`) as markup. The export's `description` column is now `richtext.PlainText`: blocks separated by a blank line, hard breaks and list items as single line breaks, list markers (`- `, `1. `, `[ ] `, `[x] `) kept as text, code, math and table cell text verbatim (cells joined by ` | `), mentions as `@name`, issue references as their key, images as their alt text, nothing escaped. The importer is unchanged (`FromText`: paragraphs on blank lines, line breaks kept), so the text comes back as it was exported and further round trips change nothing. Formatting (bold, italics, links, code styling, headings) is not carried by the CSV; an organization export or the Markdown export of an issue keeps it. A hand-written plain-text file imports as before. This replaces "as Markdown" in ADR 0105 §2; no contract change.
2. **Column guesses (A17-1, A08-4).** The web importer also guesses `ID`, `Issue key` and `Issue id` as the external key, `Assignee` and `Assigned to` as assignees (the column-of-names guard still applies), `Label` as labels, `Summary` as title, `Issue type` as type, and `Parent id` and `Parent key` as parent. The first header named for a field wins, as before. `Name` and `Owner` are not guessed: they often name someone else.
3. **All of a row's errors (A08-3).** The parent pass also checks the rows that failed the first pass (unknown, ambiguous and self parents), so a preview lists a row's milestone, type and parent errors together. The row's issue is not created, as before.
4. **Wording and landmarks (A08-5).** The button says "Import 1 issue" and "Imported 1 issue"; the importer's own `<section>` is a `<div>`, so one region carries the name "Import CSV".
5. **Dates (A08-6).** Planning screens show timestamps as `YYYY-MM-DD HH:mm` in the display time zone (ADR 0095), via `formatStamp` in `time.ts`: the recurring rule's "Next:" and the same-file notice; the release date and rule dates were already `YYYY-MM-DD`.
6. **Release dialog count (A17-2).** The dialog reads its milestone from the refreshed list, so closing epics from it updates "n issues are not done" and removes the notice at zero.
7. **Release notes and epics (A17-8).** Option chosen: leave out a done issue whose sub-issues are listed as done in the same milestone; its work is listed once, under the sub-issues. An epic with no listed sub-issue (none in the milestone, or none done) stays in its type's section, so no done work disappears. The alternative, nesting sub-issues under their epic, needs a tree and a second ordering. ADR 0106 §3 otherwise stands.
8. **Focus (A15-13).** Closing a milestone's Edit, New, Release or Release notes dialog returns focus to the button that opened it (as the board's edit dialog does); when that button is gone (a released milestone's Release…), focus stays where the browser puts it.

## Consequences

- An export now loses bold, links and code styling in the description column; Markdown fidelity stays with the issue Markdown export.
- Existing files exported before this change (with backslashes) import as they are written; nothing rewrites them.
- No API contract, schema or migration change. docs/IOS-DEBT.md notes the changed export content.

## Amendment 2026-12-17: §7 reversed (QA 419a3f8a A17-9)

Readers of release notes want the parent: a finished bug or epic is the line that says what shipped, and its sub-issues are usually internal steps ("Reproduce on Firefox", "Add an e2e spec"). §7 now reads: **a done issue whose parent is done in the same milestone is left out; the parent is listed in its type's section and stands for its sub-issues' work.** A sub-issue whose parent is not done, or not in the milestone, stays in its own type's section, so no done work disappears. A deeper sub-issue is left out when its own parent is done in the milestone. The milestone's "n of m done" count is unchanged and still counts every issue.
