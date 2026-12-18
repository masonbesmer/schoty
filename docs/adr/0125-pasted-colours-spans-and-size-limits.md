# ADR 0125 — Pasted colours, table spans and the server's size limits

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0117 (§2 the editor saves only what the server takes, §3 a refusal says why), ADR 0085 (text colour)

## Context

The third QA run of 2026-12-15 found three places where ADR 0117's promise, "the editor saves only what the server takes", still did not hold:

- **Colours (A05-21).** Browsers put a colour on the clipboard as `rgb(r, g, b)`, also when the page set it as `#rrggbb`, and the server takes only `#rrggbb` (ADR 0085). The editor showed pasted coloured text in its colour but saved it without one, so a copy of coloured text lost its colour on reload.
- **Table spans (A05-23).** A pasted cell with `colspan` over 100 is refused by the server, and the editor left the span out only on save, after the table had been laid out for it: the other rows had already been widened to 200 empty cells.
- **Size (A05-22).** The server refuses a document nested more than 64 levels deep, with more than 10,000 nodes, or over 1 MB (`richtext.Validate`). The editor took such a paste (a 35-level list, a 400 × 8 table), after which no save of the description, comment or new issue could succeed, and the server's message ("content or formatting Schoty cannot store") did not say why.

## Decision

1. **Colours are read as #rrggbb.** The editor reads a pasted colour given as `rgb()`, opaque `rgba()`, `#rgb` or (in a browser, which computes it) a colour name as the same colour in `#rrggbb`, and saves it so; a stored colour in another form is converted on save the same way. A colour that is not opaque has no `#rrggbb` and is still left out. The server's rule is unchanged.
2. **Spans the server refuses are read as 1.** A pasted cell's `colspan` or `rowspan` outside 1–100 is read as 1 (with no column widths) when the HTML is parsed, before the table is laid out, so the table keeps its pasted shape.
3. **A paste over a limit is not applied.** A paste or drop (pasted HTML, text and converted Markdown) after which the text would be more than 64 levels deep, have more than 10,000 nodes, or be over 1 MB, counted as the server counts, is refused whole: the text stays as it was and saveable, and the host is told which limit (`onPasteRefused`). The web announces "Not pasted: …" with the limit and what to do (paste less, attach it as a file). Cutting the paste to fit was not chosen: a table or list cut at an arbitrary node would silently lose content, which ADR 0117 avoids. Typed content is not checked; reaching the limits by typing is not a realistic case, and the server still refuses it.
4. **The server names the limit.** `invalid_document` field errors say "It is nested more deeply than Schoty can store …", "It has more than 10,000 parts …" or "It is larger than 1 MB." when a document is over that limit (the last now also when the request is over 1 MB before canonical form), for descriptions, comments, new issues and template descriptions. `richtext.ErrTooDeep`, `ErrTooManyNodes` and `ErrTooLarge` are `ErrDocument`s, so every caller that checks for `ErrDocument` is unchanged.

## Consequences

- No contract change, endpoint or migration: `FieldError.message` is already optional and the code stays `invalid_document`.
- The shared paste fixture (`packages/editor/fixtures/pasted.json`) gains an rgb() colour and a 200-column span; the server's tests validate it.
- iOS: the frozen editor bundle keeps the old behaviour until it is rebuilt (docs/IOS-DEBT.md); it can show the server's new messages.
