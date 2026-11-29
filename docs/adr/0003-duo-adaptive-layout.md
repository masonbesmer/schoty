# ADR 0003 — iPhone Duo adaptive layout and posture APIs
Status: accepted for simulator; physical-device confirmation pending (2026-11-29). Evidence: P0-4 in docs/STATUS.md, screenshots in docs/evidence/p0-4/.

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
- Physical iPhone Duo: install requires operator signing authorization (not yet given). Until then Duo support is **not** claimed (M15).
- iOS 26.0 simulator runtime not installed: fallback is compile-verified only.
- Xcode does not write a project-level `Package.resolved` because all remote packages arrive via the local `AtlasAPI` package; versions are pinned `exact` in `packages/sdk-swift/Package.swift` and its committed `Package.resolved` (same 4 packages Xcode resolved).
