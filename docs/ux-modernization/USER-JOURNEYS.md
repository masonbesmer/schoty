# User journeys

Journeys walked in the browser on the local fixture stack (owner account; Atlas Platform 96 issues, Marketing Site 12,
empty Starter), at 1440×900 unless stated. "Before" comes from the audits on `e5cd2f1`; "After" is this branch.

| # | Journey | Before | After |
|---|---|---|---|
| J1 | Sign in → find my assigned work | Lands on All projects; My work is a rail or navigator click away; empty buckets fill the first screen (IA-09, IA-10). | Unchanged route. My work and lists restyled (WP7); landing target left as specified (D-17). |
| J2 | Scan a board and update a card | Loud column slabs, placeholder chips read as data, hover hid chips, about 4.5 cards per column at 900px (BRD-01..04). | Quiet lanes, raised cards, unset properties hidden until hover/focus, 14px/500 titles; every setter still one click (D-02..D-04). |
| J3 | Create an issue (desktop) | Dialog chips 36px, keyboard users tab to Create (BRD-13, INT-05). | 30px pill chips, Ctrl/⌘+Enter creates from anywhere in the dialog (D-09). |
| J4 | Create an issue on a phone (390px) | No reachable New issue on the default board (RSP-01). | Header New issue on every project board (D-06). |
| J5 | Open an empty project | Empty lanes with no guidance (IA-05). | "No issues" in each empty lane plus the header New issue (D-06, D-07). |
| J6 | Filter a board | Focus fell to `<body>` after choosing a value (INT-01). | Focus returns to the chip (D-10). |
| J7 | Find the command palette | Only cue was an account-menu item (IA-04). | Top-bar search shows a Commands button with the shortcut (D-08). |
| J8 | Configure a project's workflow and fields | Settings reachable only from Settings; 15 flat tabs; workflow pointers were plain text; destructive actions beside Save (IA-01..03). | Project "…" menu → Project settings (D-21); grouped section list (D-12); pointers are links (D-15); Danger zone (D-14). |
| J9 | Read and work an issue | See WP5 notes in [PROGRESS.md](PROGRESS.md). | See WP5 notes in [PROGRESS.md](PROGRESS.md). |
| J10 | Switch project from the navigator | Clicking a project name only expands it (IA-06). | Unchanged: changing the click target is a navigation-behaviour change covered by e2e; recorded as a recommendation. |
