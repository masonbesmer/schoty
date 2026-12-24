# ADR 0086 — Navigator, issue view and activity laid out like Huly's

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-12
- Amended by — ADR 0117 (Enter in reply boxes and Edit comment); ADR 0191 (custom fields open beside their row; a
  reply's Cancel stands beside Send)

## Context

After ADR 0085 the operator compared the rest of the issue view with the self-hosted Huly tracker and marked seven areas: the properties panel and the header ("next on the list to rip from huly … this area and all of its related layout and buttons"), the "Start" button under the title ("why is this button here"), the insert buttons under the description ("buttons missing from schoty"), the activity feed ("nowhere near as rich on schoty"), the sub-issue list ("subissues look beautiful in this list") and the navigator ("this entire panel navigator thing (minus the help and support button) is flawless. rip it 1:1.").

Asked how literal to be, the operator chose to match Huly's layout, spacing, sizes, order and behaviour exactly, with Schoty's own icons (Huly's code and icons are EPL-2.0; ADR 0084 keeps Schoty's own design). Asked about the transition buttons, the operator chose a status picker: Huly has no transition buttons; its status is a property that opens a picker.

Measurements were taken from Huly's dark theme at 1440×900 and are recorded with each decision below.

## Decision

1. **Navigator.** The left side is two columns, as in Huly.
   - **Rail (68px):** the workspace badge (32px tile with initials, opens the workspace menu), a toggle that hides or shows the navigator panel, then Schoty's areas as 36px icon buttons (current one filled, an unread dot on Inbox), a divider, and at the bottom the account avatar (opens the account menu).
   - **Navigator panel (280px):** the area's title (20px bold), a split "New issue" button (227+28px, accent), nav rows of 32px with a 16px icon and 14px label (6px radius, current row tinted with the accent text), dividers, and a collapsible "Your projects" group (12px uppercase label, "+" to create a project). Each project is a collapsible sub-group (24px icon tile, uppercase name, "…" on hover) with indented rows Board, Issues, Epics, Milestones and its saved views.
   - No Help & Support row. The top bar keeps search and the Live status.
2. **Issue header.** A 56px bar: close ×, a divider, the breadcrumb (project › key), and on the right 32px icon buttons: "…" (the actions menu), Copy link and a pressed-state toggle for the properties panel. No text buttons.
3. **Status is a property.** Transition buttons leave the header. The first row of the properties panel is Status (category icon and name); its picker lists only the statuses the workflow allows from here, and choosing one runs the existing transition flow (blocker and approval prompts included). Approve and Watch issue move into the "…" menu; the pending-approval count stays visible as a properties row when there is one.
4. **Properties panel.** No card border; rows are 36px with a 128px label (14px, 60% ink) and a 192px value button (13px, 6px radius, transparent until hover) holding a 16px icon and text; empty values show a muted icon and placeholder. Sections are split by full-width faint dividers: Status, Priority, Created by, Assignees, Labels · Milestone, Parent · Type, Start date, Due date, custom fields · Watchers · project and Updated. ADR 0073 pickers and per-field If-Match saves are unchanged.
5. **Insert row.** Under the description, 32px icon buttons with names: Attach · Table · Mention, Emoji · More (code block, math block, divider, checklist), with faint dividers between groups as in Huly. Video recording is not adopted. Emoji opens a small built-in picker (Unicode characters, no images or fonts).
6. **Sub-issues.** A header "Sub-issues (n)" that collapses the list, with icon buttons on the right (open as list, "+" add). Rows are 44px in one rounded container: priority glyph, key (muted), status icon, title, optional pills (child progress, labels), a divider, a short date and the assignee avatar.
7. **Activity.** A header "Activity" with a filter (All · Comments · Changes) and the comment box at the top, always shown: the same editor with its insert row inside the box and a send button (Enter sends, Shift+Enter breaks the line). Entries are newest first, each a 40px avatar, the name, a muted verb and time, then the content: comments as rich text clamped with "Show more", changes as an icon and "Status set to **Done**". Consecutive changes by the same person within five minutes share one header. Hovering an entry shows a small toolbar with what Schoty supports (copy link; edit and delete for your own comments; reply).

## Consequences

- **Supersedes, where they conflict:** ADR 0084's "Workflow transitions, Approve and Watch issue stay visible in the header", its Comment button that opens the comment box, and the bordered properties card. ADR 0085's insert row (Table and Mention as text buttons) becomes the icon row above.
- docs/06-web-design.md is updated in the same change. e2e specs that look for "Start", "Properties", "Comment" or the sidebar's old structure change with the UI.
- No API, schema or OpenAPI change; anything Huly shows that Schoty has no data for (reactions, state-history durations, comment counts in lists) is left out.
- iOS is frozen; the iOS app keeps its layout. Recorded in docs/IOS-DEBT.md.
