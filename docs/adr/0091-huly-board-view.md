# ADR 0091 — Board view and navigator laid out and coloured like Huly's

- Status — Proposed
- Date — 2026-12-13

## Context

ADRs 0086, 0088 and 0089 brought Huly's navigator layout, New issue dialog and issue view into Schoty, each with Schoty's own colour tokens. The board stayed as ADR 0084 left it: a breadcrumb, a large project title and text tabs over a toolbar row, grey columns with uppercase lozenge headers, white raised cards with a visible "Move…" button and "…" on every card. On 2026-12-13 the operator asked to "rip Huly's board view and sidebar layout. Colors, drop downs, hover actions, etc". This time the colours are part of the request.

Measurements (Huly 0.7.426, light and dark variables, 2560×1222 window) are in docs/evidence/v2.1/huly-board/. As before, Schoty draws its own icons and copies no Huly code (EPL-2.0); sizes, colours and behaviour are matched.

## Decision

1. **Huly colours, scoped.** A new stylesheet `css/huly.css` defines Huly's light and dark values as `light-dark()` tokens (`--h-*`) on `:root`: workbench `#FBFBFC`/`#0E0F10`, card, card border and footer, button, link-button, hover, selection, switcher and navigator colours, and the five status-category colours of Huly's palette (Cloud, Porpoise, Cerulean, Grass, Coin) for column headers. They apply to the board, the project page header and the navigator; the rest of the app keeps the ADR 0072/0084 tokens. The accent stays the account's accent (blue by default, Huly's `#205DC2` is close).
2. **Contrast exception.** Huly's light column-header titles are 2.4–3.9:1 on their backgrounds. Schoty keeps Huly's backgrounds and icon colours but darkens each title within its hue to 4.6:1 (Backlog `#636363`, To do `#53606C`, In progress `#24629E`, Done `#4E6B2C`, Canceled `#616163`). Dark titles are white as in Huly. Likewise Huly's tertiary grey for collapsed navigator labels (`#7B879E`, 3.5:1 on the workbench) becomes `#65718A` (4.7:1).
3. **Project page header.** Board, Issues, Epics and Milestones open with Huly's two-row header instead of the breadcrumb, big title and text tabs:
   - Row 1 (56px, a faint line under it): the view switcher (Issues as a list icon, Board as a board icon; 68×32 group, checked item tinted; a `nav` named "Project pages"), then the page's 32px icon buttons — View options (sort, grouping, Save as view…; the popover of ADR 0084) and, on a board whose view the user may edit, Card properties (one switch per card field, saved to the view with If-Match) — then the title: the project name as the page's `h1` (16px bold) and "›" and the page name, with the project's "…" menu. The view's "…" menu and New issue sit on the right.
   - Row 2 (56px): the Filter bar, restyled as Huly's 32px Filter button and chips; on Issues the count and, on the right, All · Active · Backlog as Huly's switcher (still native radios).
   - Epics and Milestones show row 1 only. A saved view (not a project page) shows the same header with the view's name and no switcher.
4. **Columns.** 320px wide, touching, 24px 24px 8px around them; each header is 40px with Huly's category colour, a 1px faint border, 4px radius, the category icon, the name (14px, 500) and the count (60% ink). A column whose statuses differ in category keeps a neutral header. Empty columns still show (Schoty's columns are configured, not derived from issues).
5. **Cards.** Huly's card: faint fill and border, 4px radius, `cursor: grab`; a 36px head with the status icon, key, "› parent" and, on the right, the first assignee's 20px avatar (an outline person icon when there is none); the title (13px, two lines); a wrapping row of 28px property buttons (priority icon-only, sub-issues "n/m" when there are children, milestone, start and due dates when set, blocked); label chips (24px, 12px, a colour dot); and the 52px footer (checklist progress left). Hover tints the card and draws a 1px accent ring; keyboard focus inside the card does the same. The status icon always shows, as in Huly (named for assistive tech).
6. **Card buttons open Huly's popups.** Priority, assignee (the avatar), milestone and the dates open the select popup and date card of ADR 0089 and save that one field with If-Match; a 412 refreshes the board and says so. Read-only viewers get the same marks as text, not buttons.
7. **Hover actions, no drawn buttons.** "Move…" leaves the card for its "…" menu (after the field actions, same dialog); "…" shows on hover or focus in the card's footer (always under a coarse pointer). Right-click and Shift+F10 open the same menu; Alt+arrows still move the focused card.
8. **Navigator colours.** The panel and rail take Huly's workbench colour; rows hover `#A5BDFF40`, the current row `#A5BDFF26` with accent text; group and project labels sit in Huly's pill, tinted when open or hovered; the project tile is Huly's neutral 24px tile with the project's initial; the current rail area is the 8% tile with a border. Layout and behaviour are unchanged from ADR 0086. The content card gets Huly's 8px radius and faint border.

Left out: the column "+" (a new issue cannot start in a chosen status: `IssueCreate` has no status), Component and Estimation buttons, comment counts (no data on `Issue`), Huly's grouping, "Show empty groups", sub-issue and archived switches (Schoty's board columns are configured per view), the search field in row 2 (boards have no text search), and Huly's right-hand sidebar strip.

## Consequences

- New `css/huly.css`, `css/board.css`, `icons/board.tsx`, `ProjectHeader.tsx` (header, view switcher, the Card properties popover, the project "…" menu moved from Shell) and `CardButtons.tsx` (the card's property buttons); `Board.tsx` draws the new column and card; `ProjectTabs` becomes the header's first row; Shell stops drawing the breadcrumb and title on project pages. Old board rules leave `styles.css`.
- Supersedes, where they conflict: ADR 0084's card (no visible Move…, status icon always shown), its project tabs and breadcrumb on project pages, and the uppercase lozenge column header; ADR 0086's navigator colours.
- docs/06-web-design.md is updated; e2e specs that used the tabs, the card's Move button or the old card parts follow (v06, v12, v20, v21, visual).
- No API, schema or OpenAPI change. iOS is frozen; recorded in docs/IOS-DEBT.md.
