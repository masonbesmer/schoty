# iOS debt ledger

The iOS app is frozen (AGENTS.md, "iOS change freeze"). Web and server work that would need an iOS change goes here instead of into `apps/ios/`. Add an entry for every such change; when the freeze lifts, this is the list to work through. Newest first.

Each entry: date, the ADR or task, what the web/server now does, what the iOS app does today, and what iOS needs.

## 2026-12-12 — ADR 0085: Huly-style description editor

- **Web/server now:** the description is an always-on editor that autosaves, with a selection format menu and a Table/Mention insert row. The shared schema gained `highlight`, `textStyle.color` (`#rrggbb`), `subscript`, `superscript`, `textAlign` on paragraphs and headings, and `inlineMath`/`blockMath` (`latex`, KaTeX). The server accepts them; the per-node mark limit is 12.
- **iOS today:** its bundled editor (built from `packages/editor` before this change) does not know the new types. New marks and math nodes load as preserved unknown content (the "◆" / "Unsupported content (preserved)" placeholders) and save back unchanged. `textAlign` is an unknown attribute on a known node, so ProseMirror drops it: an iOS user who edits such a description loses its alignment. The iOS description still uses Save with the issue.
- **iOS needs:** rebuild the mobile editor bundle from `packages/editor` (adds the schema and KaTeX), render the new marks and math, add the formats to `EditorToolbar`, and decide on autosave vs Save for the native screen (docs/07). Check the bundle size with KaTeX.
