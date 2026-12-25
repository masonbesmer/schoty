# ADR 0088 — New issue dialog laid out like Huly's

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-12
- Amended by — ADR 0187 (popup rows 32px, footer buttons 32px); ADR 0191 (dates that bound each other; the project's key
  alone on a phone); ADR 0196 (Clear at the left of the date card's footer)

## Context

After ADR 0086 the operator asked to "rip the design and layout of the 'new issue' popup from Huly to Schoty". Schoty's dialog was a form: a heading, labelled selects for project, template, type, priority and due date, two comboboxes, the description editor and hint text. Huly's is a card: a header of small chips (project, template › "New issue", type), a large borderless title and description, a row of property chips, and a footer with an attach button and Create issue. Each chip opens Huly's select popup (a search field over rows with icons and a check), the due date opens a two-month calendar and the parent a wide issue search, both placed over the dialog. When the first version restyled only the chips, the operator noted that the dropdowns must match too.

As in ADR 0086: Huly's layout, sizes, order and behaviour are matched exactly; Schoty keeps its own icons and colour tokens (Huly's code and icons are EPL-2.0; ADR 0084). Measurements were taken from the self-hosted Huly (0.7.426), light theme, via computed styles, and are recorded in docs/evidence/v2.1/huly-new-issue/.

## Decision

1. **Card.** 720px wide, 8px radius, no padding of its own, about 15% from the top. Header 76px (0 24px): 28px chips 8px apart (project, template when the project has templates), a "›", "New issue" ("New sub-issue" for a child) at 14px and the type chip with a caret; a 28px close button on the right. The dialog's accessible name stays "New issue", "New issue in <project>" or "New child issue of <key>".
2. **Content.** The title is a 20px borderless field ("Issue title"); the description is the shared editor, borderless, placeholder "Add a description…" (as in the issue view, since 2026-12-22) (or that the template's description is used when left empty); 20px 36px around them, 24px between.
3. **Property chips.** 36px chips (0 12px, 13px, 6px radius, faint border, 16px icon 6px from the text) that wrap 8px apart, in Huly's order where Schoty has the data: Priority, Assignees, Labels, Milestone (when the project has open milestones), Due date, Parent ("Set parent issue…"), and Fields (custom fields of the type, when it has any). Each chip's accessible name is its label and value. Status, component and estimate are left out (the create API takes none of them; an issue starts in the workflow's first status).
4. **Select popups.** Every chip but Due date, Parent and Fields opens a 236px popup 16px below it: a search field (36px, 8px around it, a line under it) over 36px rows (8px in from the sides, 4px radius) of a 16px icon, the name and a check on the chosen ones. The rows are a listbox driven from the search field: arrows, Home/End, Enter or a click. Single choices close on pick; Assignees and Labels toggle and stay open. People are grouped "Current user" and "Members" (10px uppercase headings, a line between) with 28px initials tiles in 38px rows; labels get a toned dot. Type has no search, as in Huly.
5. **Due date.** A 584px card over the dialog (centred, on its top edge): "Due date" (16px/500) and a close button, "Needs to be completed by this date" over a 20px typed date, two months side by side (Sunday first, 32px days, today outlined, the second month with ← →), Save at the right (and Clear at the left when set, ADR 0196). A click or Enter on a day picks it and closes.
6. **Parent.** A 640px popup over the dialog with "Set parent issue…": the project's issues, or the workspace's matching issues while typing (the search endpoint, only readable issues), as key and title. A child's dialog shows its parent as a fixed chip.
7. **Footer.** A faint line, 16px 24px: a 36px Attach files button on the left (files are listed as removable chips and uploaded to the new issue once it exists), Create issue (36px) on the right, disabled until there is a title (or the template has one).

## Consequences

- Shared code gains small options, nothing changes for other callers: `Dialog` takes `bare` and `className`; `Popover` takes `className` and a placement (`gap`, or `over` the anchor's dialog); `useUpload` takes an optional issue per call. New: `SelectPopup.tsx`, `NewIssuePopups.tsx`, `css/new-issue.css`, `icons/new-issue.tsx`.
- The draft (title, description, project) is kept as before (V12-9); the hint texts under the form are gone.
- e2e specs that used the selects and comboboxes now open the chips (v02 template, v12 project list, assignees and labels).
- No API, schema or OpenAPI change. iOS is frozen and keeps its form; recorded in docs/IOS-DEBT.md.
