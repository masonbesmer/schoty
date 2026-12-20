# ADR 0109 — Typing "@", typed issue keys and pasted Markdown in the editor

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0005 (Markdown import was left to P2-5), ADR 0086 (the insert row's Mention is no longer the only way to mention)
- Amended by — ADR 0117 (a pasted Markdown link whose address the editor refuses stays as typed)

## Context

The QA run of 2026-12-14 found three gaps in the shared editor: typing "@name" mentioned nobody, because only the insert row's Mention button made a mention node (A09-4); a typed issue key such as `SCHOTY-23` stayed text, so it neither linked nor added "Referenced by" (A17-13); and pasted plain-text Markdown stayed literal (`# Heading`, `- item`, fences) while typing the same Markdown converts (A05-13). The owner chose, from the proposals document: A09-4 option (a), a suggestion popup in the web only with the schema unchanged; A05-13 conversion of pasted plain text with Ctrl+Shift+V as plain paste; A17-13 an input rule creating `issueRef` nodes.

## Decision

1. **"@" suggests people.** Typing "@" after a space or at the start of a line opens a list of the same people the Mention button offers (assignable members of the issue's project), filtered by what follows "@" (case-insensitive, at most eight), under the caret in the top layer so it also works inside dialogs. Arrow keys move, Enter or Tab inserts the mention and a space, a click inserts too, Escape closes and leaves the text; the text keeps focus and names the list and its active row (`aria-controls`, `aria-activedescendant`). While people are listed, Enter in the comment box picks instead of sending. It uses Tiptap's Mention suggestion through a host option, so the schema and the stored mention node are unchanged and the iOS page (no option) keeps its picker button only.
2. **Typed issue keys become references.** When a space or punctuation (`.,;:!?)]}`) is typed right after a key in the server's form (`[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,18}`, after a space, an opening bracket or the line start), the host looks it up (`GET /issues/by-key/{key}`, which answers only for issues the reader may see) and, if found and the text is still there, replaces it with an `issueRef` node; the server then records the reference ("Referenced by", ADR 0060) and adds title and status on read. Keys inside code, code blocks or links, pasted text, and a key followed by Enter (which sends a comment) are not linked. A lookup that fails leaves the text. Without a host resolver (the iOS page) nothing changes.
3. **Pasted Markdown is converted.** When the clipboard holds plain text only (no HTML) and it contains Markdown — a heading, list item, quote or fence at a line start, or inline code, bold, strikethrough or a `[text](url)` link — it is inserted as editor content: headings 1–6, paragraphs (single line breaks kept), bullet, numbered (with its start number) and task lists nested by indent, quotes, fenced code with its language (aliases normalized as in ADR 0094), rules, and inline code, bold, italic, strikethrough and links. Links keep only http, https and mailto (others stay as text). Tables, images and HTML stay text. Rich (HTML) pastes, pastes into a code block and Ctrl+Shift+V (⌘⇧V) are not converted. This lives in `packages/editor`, so the iOS page gets it when its bundle is next rebuilt.

## Consequences

- No server, contract or schema change; documents are built from existing node types and pass the server's validator.
- docs/06 describes the three behaviours.
- iOS: the frozen bundle has none of these; the app's Mention and issue pickers still work. docs/IOS-DEBT.md.
