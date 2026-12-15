# Huly board view and navigator measurements (ADR 0091)

Measured 2026-12-13 from the self-hosted Huly tracker (0.7.426), light theme, 2560×1222 window, a project's Issues page in Board view, via computed styles and the page's own CSS rules (hover and selection rules read from `document.styleSheets`). Dark values are the same variables under Huly's `.theme-dark` rules. Status colours come from Huly's palette (`packages/ui/src/colors.ts`, EPL-2.0; values only) and the category colours in `models/task`. CSS pixels; Schoty writes them as multiples of `--px` (1rem/14). No screenshot is kept: it shows private issue titles and people's names.

## Frame
- Page `#F1F1F4`; 36px top bar white; workbench (rail + navigator) `#FBFBFC` (dark `#0E0F10`); content card white (dark `#161719`), radius 8px, border 1px rgba(0,0,0,.06).
- Huly's right-hand "sidebar" strip (56px: calendar, office) has nothing Schoty could show; not adopted.

## Header (`hulyHeader-container doubleRow`, padding 0 16px)
- Row 1: 56px, padding 12px 0, line under it rgba(0,0,0,.06).
  - View switcher: container 68×32, radius 6px, background `#1530720D` (dark `#A5BDFF0D`), gap 4px; items 32×32 (16px icon, radius 6px). Checked item `#A5BDFF40` (dark `#A5BDFF26`), icon `#0F121A`; others icon/text `#5A667E`; hover background `#1530720D`.
  - Then 4px and two 32×32 icon buttons (`hulyButton secondary`): background `#1725470d`, border 1px `#1725471a`, radius 6px, icon `#5A667E`; hover `#1725471a`. First: "View settings" (Grouping, Ordering, Sub-issues, Show empty groups, Hide archived; popup 280px). Second: display properties (toggle per card property, "Restore defaults"; popup 200px).
  - 8px, title: 16px icon tile + "Issues" 16px bold `#5A667E`, then the project type (14px). Right: "…" 32px.
- Row 2: 56px, margin-top -1px, line under it. Left: "Filter" (`antiButton regular medium`: 32px, padding 0 12px, 13px, background rgba(0,0,0,.02), border 1px rgba(0,0,0,.09), radius 6px, hover rgba(0,0,0,.04)) and a 32px collapsed search. Right (`buttonsGroup extra`, padding 4px): All · Active · Backlog switcher, 32px items, padding 0 12px, 14px; checked `#A5BDFF40` text `#0F121A`, others `#5A667E`.

## Columns (`kanban-content` padding 24px 24px 8px)
- Column 320px (min 320), transparent, radius 4px; columns touch (no gap).
- Header 40px, margin 0 12px 8px, padding 0 8px 0 20px, border 1px rgba(0,0,0,.06), radius 4px, background by status colour. Category icon 16px in the icon colour, 8px, name 14px weight 500 in the title colour, 4px, count 14px rgba(0,0,0,.6). Tools on the right shown only on hover (`opacity: 0` → 1): a "+" ghost button 32px.
- Colours (light background is the palette colour at 20% over `#F1F1F4`; dark is a gradient from 15% over `#161719` to `#161719`, title white):

| Category | Palette | Light bg | Title | Icon | Dark bg |
|---|---|---|---|---|---|
| Backlog | Cloud | `#E1E1E3` | `#878787` | `#A1A1A1` | `#2B2C2D` → `#161719` |
| Unstarted (To do) | Porpoise | `#D8DBE1` | `#5D6B79` | `#758595` | `#24282C` → `#161719` |
| Started (In progress) | Cerulean | `#D1DFEE` | `#2E7CC7` | `#5195D7` | `#1F2A36` → `#161719` |
| Won (Done) | Grass | `#DBE4C7` | `#719C40` | `#83AF12` | `#262E18` → `#161719` |
| Lost (Canceled) | Coin | `#DEDEE1` | `#79797C` | `#939395` | `#292A2C` → `#161719` |

- Measured on the page: Backlog rgb(225,225,227), In Progress rgb(209,223,238), Done rgb(219,228,199), Canceled rgb(222,222,225); titles rgb(135,135,135), rgb(46,124,199), rgb(113,156,64), rgb(121,121,124). These titles are 2.4–3.9:1 on their backgrounds (below WCAG AA 4.5:1).
- Empty groups are hidden by default ("Show empty groups" off).

## Card (`card-container`, 294px, 8px apart)
- Background rgba(0,0,0,.03) (dark rgba(222,222,240,.055)), border 1px rgba(0,0,0,.04) (dark rgba(255,255,255,.06)), radius 4px, min-height 104px, `cursor: grab`.
- Hover/selection (follows the pointer and the keyboard): background `#E8E8E9` (dark `#2A2E34`), box-shadow 0 0 1px 1px `#205DC2`. Checked: `#f0f4ff`. Dragged: `theme-bg-accent-color`.
- Header 36px, padding 12px 16px 0: status icon 16px, 4px, key 12px rgba(0,0,0,.8), parent "› title" 12px rgba(0,0,0,.6) (underlined on hover), ellipsis; on the right the assignee avatar 20×20 (radius 20%, border 1px rgba(0,0,0,.09); empty: a person icon).
- Title: margin 8px 16px, 13px, `#000` (dark `#FFF`), two lines then ellipsis.
- Property row: margin 0 12px 0 16px, wrapping; buttons `link-bordered small`: 28px, padding 0 8px, margin 4px 4px 0 0, 13px, background `#E5E5E7` (dark `#22242A`), border 1px rgba(0,0,0,.09), radius 6px; hover `#DCDCDE` (dark `#2A2C33`), text `#000`. Priority is icon-only (28×28); sub-issues "○ n/m"; Component and Milestone show a placeholder with a muted icon when unset; each opens Huly's select popup ("Set priority…", "Assignee", "Select Milestone").
- Labels row: margin 0 16px; label 24px, padding 0 6px, 12px, 8px colour dot, same button colours, 6px apart.
- Footer: margin-top 16px, padding 12px 16px, 52px, background rgba(0,0,0,.04) (dark rgba(217,217,217,.07)), radius 0 0 4px 4px; estimation on the left, comment counts (`link small` buttons, 28px) on the right.
- Right-click opens the issue's context menu (Open, Status ▸, Priority ▸, Assignee ▸, … Delete). There are no buttons drawn on the card for it.

## Navigator (`hulyNavPanel`, 280px, background `#FBFBFC`, line on the left rgba(0,0,0,.06))
- Title 20px bold `#0F121A`, padding 12px 12px 24px 20px, 68px.
- New issue split button: 227+28 × 32, `#205DC2`, radius 4px, 13px white.
- Rows (`hulyNavItem type-link`): 32px, margin 0 12px, padding 0 4px 0 10px (indented 32px), radius 6px, 14px `#0F121A`, icon 16px, 4px. Hover `#A5BDFF40` (dark `#A5BDFF26`); current `#A5BDFF26` (dark `#A5BDFF0D`) with icon and label `#3566E2` (dark `#4D7FF5`).
- Dividers 1px rgba(0,0,0,.1), margin 12px 0.
- Groups: header 40px, padding 8px 18px 8px 16px; label 12px weight 500 uppercase `#7B879E` in a pill (padding 2px 4px, radius 4px); open or hovered the pill is `#1530720D` / `#1530721A` and the text `#5A667E` / `#0F121A`; chevron 20px `#A1ABBF`. Tools ("+", "…") show on hover.
- Project header: 24px icon tile (background rgba(0,0,0,.08), border 1px `#1530720D`, radius 4px, 16px icon) and the uppercase name in the same pill.
- Rail 68px: area buttons 36px, radius 4px, 20px icons `#7F7F7F`; current: background rgba(0,0,0,.08), border 1px rgba(0,0,0,.09), icon black.
