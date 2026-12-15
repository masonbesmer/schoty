# ADR 0005 — shared rich-text editor and native bridge
Status: accepted (2026-11-29). Evidence: P0-6 in docs/STATUS.md; `packages/editor/test`, `apps/ios/Tests/EditorBridgeTests.swift`, `apps/ios/UITests`, docs/evidence/p0-6/. Amended by ADR 0117: the server stores the canonical form on write.

## Decision
- **Schema**: Tiptap 3.35.1 (StarterKit + TaskList/TaskItem + TableKit + Image + Mention + custom `issueRef`), `SCHEMA_VERSION = 1`, in `packages/editor`; the same module drives web and the iOS bundle.
- **Canonical stored form** (`RichTextDoc`): ProseMirror JSON with attrs that are null or equal to the schema default omitted. Clients compare canonical forms; the server must store canonical form (P2-5).
- **Unknown content is preserved**, never dropped: unknown nodes become read-only `schotyUnknown`/`schotyUnknownInline` atoms, unknown marks become `schotyUnknownMark`, each carrying the original JSON; they are restored on export. Documents from a newer schema version are rejected, not loaded lossy.
- **Sanitizing**: links allow only http/https/mailto; images only `schoty-attachment:<uuid>` or https; text is always rendered as text; depth ≤ 64, size ≤ 1 MB. The server repeats these checks (P2-5); the editor is not the trust boundary.
- **Bridge protocol 1**: native calls `window.schotyEditor.receive(jsonString)` through `callAsyncJavaScript(arguments:)` (values, never script concatenation) and gets a JSON response; the page posts JSON events (`ready/change/height/openLink`). Both sides whitelist commands/events and validate every field. No tokens or credentials cross the bridge; attachments will be served by a native `WKURLSchemeHandler` (P4-3).
- **WKWebView hardening**: bundled `index.html` + classic-script `editor.js` only (file URL, strict CSP, `connect-src 'none'`), non-persistent data store, every navigation except the bundled index cancelled, no new windows, link clicks routed to native and opened by the system only for http(s)/mailto.
- **Mobile bundle** built by Vite into `apps/ios/Resources/Editor` and committed; `task check-generated` rebuilds it and fails on drift (build is byte-deterministic).
- **Hosting in SwiftUI**: the `EditorController` (WKWebView) is owned outside the panes and created on user action, never in `body`. Each `RichTextEditor` representable gets its own container view; the newest container owns the web view.

## Bugs found during the proof (fixed)
1. Returning the shared WKWebView directly from `makeUIView` let the outgoing pane's teardown detach it from the incoming pane after a fold → editor blank. Fixed by per-representable containers + owner tracking.
2. Creating `EditorController` inside `body` spawned a WKWebView/web process per body evaluation until the watchdog killed the app (crash log: `RootView.editor(for:)` → `WKWebView.init`). Fixed by creating it in the selection action.

## Known limitations
- Taps in the first ~0.5 s after opening detail (before the bundled page reports `ready`) are lost. P4-3 must show a loading state until `ready`.
- Folding with the keyboard up dismisses the keyboard (content kept). Restoring focus after a posture change is a P4-5 refinement.
- Markdown/HTML import-export (documented lossy cases) is P2-5 scope. Amended by ADR 0109: pasted plain-text Markdown is converted in the editor. ADR 0108 says how the web shows images (attachment images from the issue, https images as a link that is not loaded).
