# App Store screenshots (V10-5, 2026-12-05)

Real app (Debug build of this tree, `MARKETING_VERSION` 1.0.0, build 100) signed in to a real, disposable Schoty 1.0.0 server (Compose, this tree) seeded through the public API with a fictional organization, "Northwind Labs" (`deploy/app-store-seed.py`: people Jordan Lee and Sam Ortega, projects Mobile App and Web Platform, issues, a board, comments with mentions, an agent awaiting start approval; all names invented, no real data). Light mode, status bar fixed at 9:41 with full signal and battery (`simctl status_bar`). The app's own UI only: no frames or captions.

Reproduce: `make app-store-screenshots` (Docker, Xcode 27.2; creates the simulators below if missing, rewrites this folder's PNGs and checks each one's pixel size).

| Folder | Simulator | iOS | Pixels (portrait) | App Store size group |
|---|---|---|---|---|
| `6.3/` | iPhone 17 ("Schoty Screens iPhone-17") | 27.2 (24B8117) | 1206 × 2622 | iPhone 6.3" (required) |
| `6.9/` | iPhone 17 Pro Max ("Schoty Screens iPhone-17-Pro-Max") | 27.2 (24B8117) | 1320 × 2868 | iPhone 6.9" |

Each folder holds the same five screens, PNG, no alpha channel (`sips -g hasAlpha` → no):

| File | Screen |
|---|---|
| `1-my-work.png` | My work: assigned issues grouped by due date, with checklist progress |
| `2-board.png` | Board "Mobile sprint": columns by status |
| `3-issue.png` | Issue MOB-2: rich-text description (headings, bold, italic, code, bullet list, checklist) |
| `4-approvals.png` | Approvals: agent runs waiting for a start approval |
| `5-inbox.png` | Inbox: mention and assignment notifications |

Captured by `AppStoreScreenshotUITests` (`XCUIScreen.main.screenshot()`), run by `deploy/app-store-screenshots.sh` with `xcodebuild test-without-building -only-testing:SchotyUITests/AppStoreScreenshotUITests`. Sizes checked with `sips -g pixelWidth -g pixelHeight`.

Not taken: iPhone Duo outer/inner (1398 × 2034 / 2007 × 2853). `simctl` has no hinge control, so the two postures need the Simulator's posture control (or a person) between two runs; Apple requires them only from April 2027 (docs/APP-STORE.md).
