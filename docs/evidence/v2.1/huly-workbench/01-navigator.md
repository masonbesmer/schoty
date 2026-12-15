# Huly navigator (dark theme, measured at 1440x900)

Two columns left of the content.

## App rail (`.antiPanel-application`) 68px wide, bg rgb(14,15,16)
- Top: workspace badge 32x32, radius 4px, bg rgb(246,105,77) (Schoty: use workspace initial on accent), text 14px/500 white, at y=20, x=18.
- Then hamburger button 32x32 (toggles the navigator panel), icons 20x20 color rgb(127,127,127).
- Then app buttons 36x36, radius 4px, gap 4px: notifications (with 7x7 red dot marker rgb(203,75,66) top-right), calendar, office … divider 36x1 rgba(255,255,255,.11) … current app button selected bg rgba(255,255,255,.11) border 1px rgba(255,255,255,.09), icon white.
- Bottom (info-box): settings-ish button 36x36, help button 36x36, avatar 32x32 radius 20% with 10x10 green status dot (rgb(5,160,92)) bottom-right.

## Navigator panel (`.antiPanel-navigator`) 280px wide, bg rgb(14,15,16), border-left 1px rgba(255,255,255,.06)
- Header: "Tracker" 20px/700 white, padding 12px 12px 24px 20px (height 68).
- New issue split button: main part 227x32 at x=13, bg rgb(32,93,194), radius 4px 0 0 4px, 13px white text, 16px plus icon, padding 0 12px; a 1x20 white(.8) divider; caret part 28x32 radius 0 4px 4px 0 (opens a menu: e.g. New issue from template / sub-issue).
- Nav items (`hulyNavItem`): row 255x32 inside 12px side margin, radius 6px, padding 0 4px 0 10px, icon 16x16 then 8px gap, label 14px/400 white. Items: My issues, All issues.
- Divider 1px rgba(255,255,255,.1) with 12px vertical margin.
- Items: All projects, Labels.
- Group "YOUR PROJECTS": header row 40px, padding 8px 18px 8px 16px, chevron 20x20 (rgb(142,153,175)), label 12px/500 uppercase rgb(193,201,214), "+" tool button 24x24 at the right.
- Each project is a collapsible sub-group: header row 40px, padding 8px 18px 8px 16px; project icon tile 24x24 radius 4px bg rgba(255,255,255,.08) border 1px rgba(165,189,255,.05) with 16px icon; name 12px/500 uppercase rgb(193,201,214), 6px gap; "…" 24x24 tool button at right shown on hover (and on the current project).
- Project children: rows 255x32 radius 6px, padding-left 32px (indent), icon 16px then label 14px. Current item: bg rgba(165,189,255,.05), icon + label colour rgb(77,127,245) (accent).
- Footer: 1px divider rgba(255,255,255,.1); footer row 32px "Help & Support" + version label (Schoty: SKIP help & support per operator).
- Panel scrolls between header/new-issue and footer; thin custom scrollbar 4px.

Map to Schoty: rail = Schoty's top-level areas (My work, Inbox with unread dot, Approvals, Agents, Dashboards, Settings, account avatar at bottom); navigator panel title = the current area ("Projects"/workspace name); New issue split button; items My work-ish; YOUR PROJECTS group with per-project Board, Issues, Epics, Milestones, saved views (existing data). Workspace switcher: the rail's top badge opens it.
