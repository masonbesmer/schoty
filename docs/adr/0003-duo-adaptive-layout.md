# ADR 0003 — iPhone Duo adaptive layout and posture APIs
Status: accepted; confirmed on simulator and physical iPhone Duo (iOS 27.3) for closed, partially open and fully open (2026-11-29), and for the product workspace including the stacked layout (P4-5, 2026-12-01). Evidence: P0-4 and P4-5 in docs/STATUS.md, screenshots in docs/evidence/p0-4/ and docs/evidence/p4-5/.

## Context
docs/07-ios.md requires public SDK posture/arrangement APIs, availability-gated, with an iOS 26 fallback, and forbids guessing symbols or inferring hinge angle from sensors.

## SDK symbols verified (iPhoneOS27.2.sdk, all `API_AVAILABLE(ios(27.1))`)
| Header | Swift symbol | Use |
|---|---|---|
| UIHinge.h | `UIHinge.status: UIHinge.Status` (`.unknown/.closed/.partiallyOpen/.fullyOpen`), `UIHinge.angle: CGFloat` | posture |
| UIHingeInteraction.h | `UIHingeInteraction(updateHandler:)`, `UIHingeInteraction.Update.hinge` | posture change callback |
| UIViewReservedRegion.h | `UIView.reservedRegions(kind: .division / .occlusion, options:)` → `UIView.ReservedRegion{frame, margins, isActive}` | where to split panes |
| UIArrangementViewController.h, UISplitArrangement.h, UIOverlayArrangement.h | `UIArrangementViewController`, `.split`, `.overlay`, `ViewPlacement.primary/.secondary` | system arrangements (not used yet) |

SwiftUI in this SDK exposes no arrangement/hinge API.

## Decision
- `PostureObserver` (UIViewRepresentable) attaches `UIHingeInteraction` and samples active `.division` regions in `layoutSubviews`; `PostureModel` stores them; pure `PaneLayout.resolve` picks `single` / `sideBySide` / `stacked`:
  - partially open + horizontal division region → stacked (board above, detail below), split at the region;
  - any division region → side-by-side, split at the region;
  - otherwise size class (regular → side-by-side, compact → single navigation stack).
- iOS 26 and non-hinged devices: everything gated by `#available(iOS 27.1, *)`; posture stays `.unavailable` and layout uses size class only.
- Drafts/selection are owned above the pane container so geometry changes never reset them.
- `UIArrangementViewController` is deferred: the SwiftUI container already aligns to the division region. Re-evaluate in P4-5 if system arrangements give behavior (e.g. overlay) we cannot reproduce.

## Observations (iPhone Duo simulator, iOS 27.2 runtime 24B91016s)
- `closed`: status `.closed`, angle 0, compact width → single stack.
- `open`: `.fullyOpen`, one vertical division region → side-by-side split at the region.
- `half_open` 100°: `.partiallyOpen`, angle 1.80 → **`angle` is in radians** (header is silent; 180° flat read 3.14). Vertical division → side-by-side; after rotating a quarter turn, horizontal division → stacked.
- A draft typed while closed was still present after unfolding and partial folding.

## Unverified / blocked
- Physical iPhone Duo: closed/partial/open verified with `ManualPostureTourUITests` (operator folding); radians confirmed (3.14 flat). Stacked (horizontal-hinge) layout, rotation and accessibility checks on hardware are still open for M15/P4-5.
- iOS 26.0 simulator runtime not installed. iOS 27.0 (below the 27.1 gate) stands in for the fallback path; iOS 26 itself is unverified.
- Xcode does not write a project-level `Package.resolved` because all remote packages arrive via the local `SchotyAPI` package; versions are pinned `exact` in `packages/sdk-swift/Package.swift` and its committed `Package.resolved` (same 4 packages Xcode resolved).

## P4-5 — product workspace (2026-12-01)
- The workspace keeps `NavigationSplitView` on the outer display, unfolded, partially open with a vertical hinge, and on iOS 26 or without a hinge (size class only). Partially open with a horizontal division region it shows the content column (list, board or search) above the region and the issue below, with a toolbar button for the sidebar in a sheet. Nothing is drawn across the region.
- Unsaved edits (base version, draft, conflict flags, description and comment editors) live in an `IssueEditSession` on `WorkspaceStore`, not in the detail view, so the split/stacked switch, which rebuilds the views, keeps them. Opening another issue still discards the previous edits; revocation clears the session.
- `UIHingeInteraction` sends `hinge == nil` when its view leaves a window. A `.background` on a `Group` with `if/else` is applied to each branch, so the layout switch created a second observer and the old one's nil update overwrote the new posture with `unknown`. The workspace uses one `ZStack` container, and the observer ignores a nil hinge once its view has no window.
- Observed on simulator and hardware: fully open reports no division region (`div 0`); partially open reports one region (vertical, or horizontal after a quarter turn). `UIArrangementViewController` stays deferred: the SwiftUI layout meets docs/07-ios.md without it.
- Not yet verified: iOS 26 runtime itself, large Dynamic Type and VoiceOver on the folded layouts, landscape on the outer display.

## Fallback below iOS 27.1 (2026-12-01)
- No iOS 26 runtime is installed, so an iPhone 18 Pro Max simulator on iOS 27.0 stood in. It is below the `#available(iOS 27.1, *)` gate, so it runs the same code path iOS 26 would: no `UIHingeInteraction`, no reserved-region sampling. This is not iOS 26 evidence; that needs an iOS 26 runtime download.
- Product workspace, debug badge on: posture `unavailable`, `div 0` throughout. Portrait (compact) collapsed to one column, landscape (regular) showed the split view, back to portrait collapsed again. The stacked layout never appeared. Title and description drafts and an enabled Save survived both rotations. Screenshots: docs/evidence/p4-5/ios27.0-fallback/.
- The debug-only P0 layout proof (`-layout-proof`) does lose its editor content when the size class changes on rotation (blank web view, also on iOS 27.2 Pro Max). It never changes size class on the Duo simulator. The product workspace keeps editors in `IssueEditSession` and is not affected.

## G4 device session (2026-12-01)
- Boards: on a regular width (for example the unfolded Duo) a board gets the whole detail area of a two-column split. A selected card opens in an `.inspector` beside it, with a close button; on a compact width the inspector is a sheet. Lists and search keep the three-column split. The operator asked for this: with the three-column split the board took a third of the unfolded screen and the previous issue stayed open in the rest. Choosing another project, board or search clears the open issue. docs/07-ios.md ("board primary pane and selected issue detail secondary pane") still holds: the issue appears only once one is selected.
- Unsaved edits are kept per issue in `WorkspaceStore` (`editSession(_:)` never discards another issue's session; selecting an issue prunes the others). With one slot, the outgoing and incoming detail views replaced each other's session while the selection changed, and the new issue stayed on "Loading issue…".
- The issue detail loads in an unstructured task started from `onChange(of: revision, initial: true)`, not `.task`: on a compact split view SwiftUI reported the detail gone right after it appeared (second issue opened from a list) and cancelled the load.

