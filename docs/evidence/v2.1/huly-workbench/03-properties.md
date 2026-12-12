# Huly issue properties panel (right aside), dark, 1440x900

- Aside column 400px wide, no card border, separated from the content by the panel layout (content scrolls separately). Inner grid at x=32, 336px wide: two columns, label 128px + 16px gap + value 192px. Rows every 36px.
- Labels: 14px/400 rgba(255,255,255,.6).
- Values: "link" buttons 192x32, radius 6px, padding 0 12px, 13px/400 rgba(255,255,255,.8), transparent bg and border (hover bg). Icon 16x16 then 8px gap then text. Empty values show a muted icon + placeholder text at rgba(255,255,255,.6) (e.g. person icon + "Assignee", milestone icon + "Milestone", diamond + "No component").
- Labels row: a pill button "Add label" (tag icon 16px, radius 16px, padding 0 10px 0 8px, 14px).
- Section dividers: full-width 1px rgba(255,255,255,.06), with 24px space around, between groups:
  1. Status, Priority, Created by (avatar + name), Assignee, Labels
  2. Component, Milestone
  3. Task type (read-only icon+text, muted), Estimation, Spent time, Remaining time
  4. Collaborators (avatar + name)
  5. "State History:" heading (14px muted) then rows: status icon + status name (128px) and a duration ("19 days", "57 minutes").
- Status value shows the status category icon + name; clicking opens the status picker.
- Toggled by the "sidebar" icon button in the issue header (rightmost).

Map to Schoty fields: Status (chip picker, see header brief), Priority, Created by, Assignees, Labels | Milestone, Parent/Epic | Type, Start date, Due date, custom fields | Watchers (collaborators) | State history (from issue history/audit if available; skip if no data source). Keep ADR 0073 pickers and per-field If-Match saving.
