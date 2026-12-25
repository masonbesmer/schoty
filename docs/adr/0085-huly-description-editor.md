# ADR 0085 — The description editor works like Huly's

- Status — Accepted 2026-12-18 (operator review); text colour amended by ADR 0125: a pasted rgb(), rgba() without transparency or named colour is kept as #rrggbb
- Date — 2026-12-12
- Amended by — ADR 0191 (neither conflict choice is primary; posted text draws formulas as the editor does, and
  both within limits: a formula past them, or one that defines macros, shows as its LaTeX source)

## Context

On 2026-12-12 the operator compared the issue description editor of Schoty 2.1 with the self-hosted Huly tracker and asked: "Copy the issue description editor (when editing an issue already existing) from Huly … the one currently implemented in schoty just isn't cutting it."

Huly's description is always an editor with no border and no edit mode. Selecting text shows a floating format menu: H1–H3 · bold, italic, strikethrough, underline, highlight, text color, subscript, superscript · link · numbered, bulleted and check lists · align left/center/right · quote · inline code, code block, inline math, block math · comment. A row of insert buttons sits under the text, and every change saves itself.

Schoty's description (ADR 0084) read as text until clicked, then opened a bordered editor with no toolbar and "Save description" and Cancel buttons.

Asked how to save, the operator chose autosave like Huly. Asked about the formats Schoty's schema lacked, the operator chose to add them, "with no changes to iOS app. still frozen. Add to a new iOS 'debt ledger', that future sessions will add to, in lieu of changing the iOS app right now."

## Decision

1. **Always the editor.** For anyone who can edit, the issue description is the Tiptap editor at rest, borderless, with the faint placeholder "Add a description…" when empty. Read-only viewers see the same editor, not editable.
2. **Autosave.** A change saves one second after typing stops, when focus leaves the editor (not into its menu) and when the view closes. Each save is a description PATCH with If-Match from the version the edit started from, as before. A 412 shows the existing choice ("Save my edits over theirs" / "Discard my edits") and pauses autosave until the choice is made; a failed save shows "Try again" / "Discard my edits". Unsaved text survives a failed save, a conflict or closing the view in the session. With no edit pending, a newer version from someone else replaces the text. A quiet "Saving…" / "Saved" status is announced.
3. **Format menu.** Selecting text (outside a code block) shows a floating `role="toolbar"` "Formatting" with Huly's buttons in Huly's order, except comment: H1–H3 · bold, italic, strikethrough, underline, highlight, text color (seven colors and default), subscript, superscript · link (an address field in the menu; empty removes the link) · numbered, bulleted and check lists · align left/center/right · quote · inline code, code block, inline math, block math. Math buttons turn the selected text into LaTeX; clicking a formula edits its LaTeX. Buttons have accessible names and `aria-pressed`; Escape returns to the text. Comment boxes and the New issue dialog use the same editor, so they get the menu too.
4. **Insert row.** Under the description: Table (3×3 with a header row) and Mention (the project's assignable people, the ADR 0073 picker). Attach files, Add child issue and Add relation stay in the issue's action row (ADR 0084), which already plays the part of the rest of Huly's insert row.
5. **Schema.** The shared schema (`packages/editor`, schemaVersion stays 1) gains the marks `highlight`, `textStyle` (`color`, `#rrggbb` only), `subscript` and `superscript`, the attribute `textAlign` (left/center/right) on paragraphs and headings, and the nodes `inlineMath` and `blockMath` (`latex`, rendered with KaTeX). The server validator accepts them and its Markdown export keeps their text (math as `` $`…`$ `` and a `math` fence). The client drops a pasted color that is not `#rrggbb`. The per-node mark limit rises from 8 to 12. No OpenAPI change: node and mark types are open strings.

Not adopted: Huly's inline comments (needs comment anchors, not in Schoty), video recording, the emoji button (the system emoji picker works in the editor), and Huly's icons and assets (ADR 0084: Schoty's own design).

## Consequences

- Changes are in `packages/editor` (schema, canonical colors, host extensions), `apps/web/src/Editor.tsx`, `IssueProperties.tsx` (`DescriptionField`), `Activity.tsx` (`RichText` renders the new formats), `styles.css`, and `apps/server/internal/richtext` (validator, Markdown). New dependencies: the Tiptap 3.35.1 highlight, text-style, subscript, superscript, text-align, mathematics, bubble-menu and extensions packages, and KaTeX 0.16 (loaded with the lazy editor chunk).
- The description loads the editor when the issue opens (it no longer reads as plain text first). The editor chunk stays lazy.
- Search does not index math LaTeX (`schoty_document_text` collects text nodes only); a later migration can add it.
- **iOS.** The iOS app is frozen. Its bundled editor keeps the old schema: new marks and math show as preserved unknown content, and alignment is dropped when an iOS user saves the description. Recorded in docs/IOS-DEBT.md.
- **Supersedes, where they conflict:** ADR 0084 principle 5 for the description only (reads as text until clicked; Save description and Cancel). Its other forms on demand stand.
