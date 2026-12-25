# ADR 0089 — Full-screen issue view laid out like Huly's

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-13
- Amended by — ADR 0191 (§7: transitions stay off until the blockers box is ticked; Create issue 32px);
  ADR 0196 (§4: a relation shows its title, under its label)

## Context

ADR 0086 brought Huly's header, properties rows, insert row, sub-issues and activity into Schoty's issue view, but the view's frame stayed Schoty's: the content spanned the whole width with the properties floating at its right inside the same scroll, sibling arrows sat in the breadcrumb, a row of text buttons (Add child issue, Add relation, Attach files) followed the description, relations were a list in the content, and Download as Markdown and Move to trash were buttons at the bottom. On 2026-12-13 the operator asked to "rip the full screen issue view screen" from the self-hosted Huly. As in ADRs 0086 and 0088: Huly's layout, sizes, order and behaviour, Schoty's icons and colour tokens. Measurements (Huly 0.7.426, light theme, 2560×1222 window) are in docs/evidence/v2.1/huly-issue-view/.

## Decision

1. **Panel.** The view fills the content card edge to edge. A 56px header (0 16px, a faint line under it) over a body of two columns that scroll separately: the main column and, behind a 1px line, the 400px properties panel. At 720px or narrower the panel stacks under the main column and the page scrolls as one.
2. **Header.** Close (32px), a 1×32 divider with 8px either side, the breadcrumb "project › parent / KEY (Type)" (the project with its icon, 14px), and on the right the 32px icon buttons of ADR 0086.
3. **Main column.** At most 864px, centred, 32px above and below, 24px between parts. A child issue starts with Huly's parent card (one 35px box, 1px line, 4px radius): the parent's status icon, key and title as a link, and beside it the sibling arrows with "n/m" (they move here from the breadcrumb, keeping their names and focus behaviour). Then the title (a borderless 20px field, 27px tall), the description (14px/21px) with its insert row, and the sub-issues: Huly's "+ Add sub-issue" row (32px) while there are none and the user may edit, else the Sub-issues list of ADR 0086. Sections (attachments, references, agent runs, Git, plugins, activity) open with Huly's 40px section header, 16px.
4. **Relations are properties.** One row per kind that has any (Blocks, Blocked by, Related, Duplicates, Duplicated by), right after Status as Huly places "Blocked by" and "Related": each related issue is an icon, its key and its title (one link, the title cut with "…"; ADR 0196) with a × Remove where both issues are writable.
5. **Actions move to the "…" menu.** Add relation…, Attach files… (the existing upload form, with the size limit) and Download as Markdown join the issue's menu, with Set parent and Move to trash; forms open in the menu's dialog and focus returns to "…". The description's paperclip still attaches in place. No buttons remain under the activity.
6. **Properties panel.** 12px less top space than before, rows 16px 32px inside: a 128px label, 16px, a 192px value (ADR 0086's sizes, now exact: the earlier rem values came out 12% small at the 14px root size), dividers across the full 400px.

7. **The panel's buttons open Huly's popups** (added after the operator asked whether the side buttons matched): the same select popup as ADR 0088's chips, 212px wide and 16px under the button. Status lists the current status with a check (picking it changes nothing) and then the statuses the workflow allows from here, without a search; open blockers still need the confirmation, shown above the rows, which stay disabled until it is ticked. Priority ("Set priority…"), Assignees ("Assignee", several, Current user and Members) and Labels ("Search…", several) and Milestone ("Select Milestone") have a search. Start and due date open ADR 0088's two-month card over the view ("Start date" / "Work starts on this date", "Due date" / "Needs to be completed by this date"). With no labels, Labels is Huly's rounded "Add label" button. Relation tags hold their × inside, shaded together on hover. Each popup opens fresh (no search or position left from the last time). Saves, If-Match and the 412 choice are unchanged.

Left out, as in ADR 0086: Huly's Component, Estimation, Spent and Remaining time, Collaborators and State history (no data: the watch API answers only for the caller; activity entries carry no status values), and the parent card's extra button.

## Consequences

- The chip, its avatar and label-dot helpers and the popup styles move out of the New issue dialog into `PropertyChip.tsx` and `css/select-popup.css`, shared by both; `PickerProperty` and the panel's use of `Choice`/`DateChoice` go. `Popover`'s `over` placement also centres on the issue view.
- `IssueDetail.tsx` loses the action row and the bottom buttons; `ParentCard`/`ParentCrumb` replace `Lineage`; `SubIssues` draws the Add sub-issue row; `Relations` renders properties rows inside `PropertiesAside`; `IssueMenu` gains the `relation` and `files` dialogs and Download as Markdown. New `css/issue-view.css`, `icons/issue-view.tsx`; obsolete rules leave `styles.css`.
- The title and description fields had the same React key (`issue.id`), which logged a duplicate-key warning on every issue and, under hot reload, drew the title more than once; they now have distinct keys.
- e2e specs that used the action row, the bottom buttons, the breadcrumb's sibling arrows or the Relations region follow the new places (issues, v02, v12, v21).
- No API, schema or OpenAPI change. iOS is frozen; recorded in docs/IOS-DEBT.md.
