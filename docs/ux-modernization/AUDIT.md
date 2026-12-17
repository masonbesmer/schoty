# Audit index

Three independent audits of `e5cd2f1` (develop at branch time), run in the browser against a local fixture stack:

- [audit-visual.md](audit-visual.md): visual system (VIS-01..16), boards and issues (BRD-01..18), component inventory.
- [audit-ia.md](audit-ia.md): information architecture, navigation and settings (IA-01..20), with journeys.
- [audit-a11y.md](audit-a11y.md): keyboard, accessibility, interaction and responsive behaviour (INT, RSP, A11Y). axe-core
  found 0 violations on the audited pages in both themes at baseline.

## Status of each finding on this branch

Addressed = changed on this branch (decision in [DECISIONS.md](DECISIONS.md)). Partial = the main problem is fixed,
something named is left. Open = not changed; the reason is given.

| Id | Status | Note |
|---|---|---|
| VIS-01, VIS-02 | Addressed | One token set; `--h-*` aliases (D-01, D-02). |
| VIS-03 | Addressed | Token type scale; headings 600 (D-11). |
| VIS-04 | Addressed | Radius and space tokens. |
| VIS-05 | Partial | Disabled and busy states fixed; default button stays filled by decision (D-16). |
| VIS-06 | Partial | Header New issue on every project board; other primary placements unchanged. |
| VIS-07 | Addressed | One label pill with categorical dot hues. |
| VIS-08 | Partial | Lozenge sentence case; status slot in lists; three drawings still exist by surface. |
| VIS-09, VIS-16 | Addressed | Unset priority icon-only and hidden at rest on cards (D-04). |
| VIS-10 | Open | Dates still in several formats; milestone ISO dates kept by QA A08-10 (D-23). Needs a spec-level decision. |
| VIS-11 | Addressed | Shadow steps 1–3. |
| VIS-12 | Addressed | Hover lifts; only keyboard focus draws the ring. |
| VIS-13 | Addressed | Navigator colours and project tiles (D-11). |
| VIS-14 | Addressed | Search field and Commands button (D-08). |
| VIS-15 | Open | Class collisions (`.chip`) not renamed; see COMPONENT-INVENTORY approach. |
| BRD-01 | Addressed | Compact cards, 300px lanes. |
| BRD-02, BRD-03 | Addressed | D-04. |
| BRD-04 | Addressed | D-03. |
| BRD-05 | Open | Fixed column widths and overflow cue unchanged. |
| BRD-06 | Open | Backlog hint on the board unchanged (the Created-in-backlog note exists). |
| BRD-07 | Open | Drag feedback unchanged; risk to drag tests. |
| BRD-08 | Addressed | Title 14px/500. |
| BRD-09 | Addressed | D-22. |
| BRD-10 | Addressed | D-28. |
| BRD-11 | Addressed | D-27. |
| BRD-12 | Addressed | D-32. |
| BRD-13 | Addressed | Dialog chips and footer (D-09). |
| BRD-14 | Addressed | D-24. |
| BRD-15 | Addressed | Milestone rows (dates ISO, D-23). |
| BRD-16 | Addressed | Popover shell and select popup aligned. |
| BRD-17 | Partial | "…" draws one icon; header icon buttons still unlabeled visually (tooltips exist). |
| BRD-18 | Addressed | D-31. |
| IA-01 | Addressed | Project settings in the project menu (D-21); Danger zone (D-14). |
| IA-02 | Partial | Cross-links added (D-15); workflow setup still spans two pages. |
| IA-03 | Partial | Grouped sections (D-12); instance admin link needs a route. |
| IA-04 | Partial | Palette discoverable from the search field (D-08); its coverage unchanged. |
| IA-05 | Addressed | D-06, D-07. |
| IA-06 | Open | Navigator project click still only expands (behaviour change, e2e). |
| IA-07 | Partial | Dots icon reads as a menu; placement unchanged. |
| IA-08 | Open | Two page switchers unchanged. |
| IA-09 | Open | Landing target unchanged (D-17). |
| IA-10 | Addressed | D-25. |
| IA-11 | Open | Create project hand-off unchanged. |
| IA-12 | Open | Tablet navigator width unchanged. |
| IA-13 | Open | Rail areas icon-only (tooltips exist). |
| IA-14 | Open | Search keeps its query across pages. |
| IA-15 | Open | Terminology unchanged by decision (D-13). |
| IA-16 | Addressed | D-26. |
| IA-17 | Partial | My work and milestones; Epics still has no create button. |
| IA-18 | Open | Single-workspace menu unchanged. |
| IA-19 | Addressed | Project names in their own case. |
| IA-20 | Open | Mobile menu inline (hypothesis, not verified). |
| RSP-01 | Addressed | D-06. |
| RSP-02 | Addressed | D-30 (Tab order trade-off recorded). |
| RSP-03 | Partial | Card height reduced; touch targets unchanged. |
| RSP-04 | Open | Phone header height unchanged. |
| INT-01 | Addressed | D-10. |
| INT-02 | Open | Field list arrow keys. |
| INT-03 | Open | Board roving keyboard deferred (D-18). |
| INT-04 | Open | First-load "Connecting…" unchanged. |
| INT-05 | Addressed | D-09. |
| A11Y-01 | Open | Kept by decision (D-05). |
| A11Y-02 | Partial | Inputs get a box-shadow focus ring; borderless title fields unchanged. |
| A11Y-03 | Open | Hypothesis, not verified. |
| A11Y-04 | Open | Manual "needs review" items not re-checked. |
