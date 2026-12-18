# ADR 0094 — Code blocks with a language and highlighting; code styled like Discord

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14

## Context

On 2026-12-14 the operator asked: "Descriptions of issues also need work. Codeblocks need to support language specific highlighting, and also make it more obvious they are inline code snips or separate code blocks, kinda like discord does it."

The shared schema (ADR 0085) already had Tiptap's code block with a `language` attribute, and the server already accepted it (a string of at most 40 bytes) and wrote it after the Markdown fence. Nothing set it except typing ```` ```lang ```` followed by a space (Tiptap's rule, lower-case letters only), nothing showed it, and nothing highlighted. Inline code and code blocks were the browser's default monospace text with no background, so a one-word code span and a block read the same.

## Decision

1. **Languages.** A fixed list in `packages/editor` (`languages.ts`): Plain text, Bash / Shell, C, C++, CSS, Diff, Dockerfile, Go, HTML, INI, Java, JavaScript, JSON, Markdown, Nginx, Python, Rust, SQL, TOML, TypeScript, XML and YAML. A block stores the language's id (`bash`, `cpp`, `typescript`, …), the common Markdown fence name. Aliases (`sh`, `ts`, `yml`, `c++`, `py`, `postgres`, …) map to the id. A name Schoty does not know (from another tool, or typed) is kept as typed and shown as itself, not highlighted.
2. **Markdown shortcut.** ```` ```lang ```` or `~~~lang`, then space or Enter, starts a code block in that language; the name may hold digits and `+#._-` (so `c++` works) and is stored as the id. Without a name it starts a block with no language. This replaces Tiptap's code-block input rule in the shared schema; the node, its attribute and its HTML are unchanged, so `schemaVersion` stays 1.
3. **Highlighting.** highlight.js 11 grammars for those languages, run through lowlight 3 (which returns a syntax tree, not HTML). With no language chosen, a block of 16 to 10,000 characters is auto-detected among the same grammars and highlighted only when highlight.js is fairly sure (relevance 5 or more); short snippets stay plain rather than get a wrong guess. Blocks over 100,000 characters stay plain. Results are cached by text and language, so typing re-highlights only the block that changed.
4. **Language corner.** In the editor, a code block shows a compact select in its top-right corner (accessible name "Code block language"): "Auto · *detected*" (or "Auto-detect"), then the languages. Read-only, the corner shows the chosen language's name, or the detected one; nothing when neither. Comments as read (`RichText`) show the same block and corner.
5. **Look (Discord).** Inline code is a chip: monospace at 0.857em, a tinted background, 3px radius, a little padding and its own text colour (magenta-ish, 6:1 or better in both themes). A code block is a full-width panel darker than the page, with a 1px border, 6px radius, padding, monospace at 0.857rem, no wrapping and horizontal scroll; as read it is focusable so a keyboard can scroll it. Token colours are GitHub's light and dark palettes, every one at least 4.5:1 on the block's background. Colours are `light-dark()` custom properties in `apps/web/src/css/code.css`, so they follow the theme like the design tokens.
6. **Where.** The issue description, the comment box, the New issue description (all the same editor) and comments in the activity feed. The public board page shows no rich text, so nothing changes there.
7. **Packaging.** The highlighter is its own entry (`@schoty/editor/highlight`) and the editor's corner and decorations another (`@schoty/editor/code-block`), a host extension that adds a ProseMirror plugin (decorations and a node view) and no schema. The web app loads the highlighter with the lazy editor chunk, and for comments as read with a dynamic import the first time a code block shows (the text shows plain until then). The iOS bundle entry does not import either.
8. **No server or API change.** The validator already accepts `language` (≤ 40 bytes); the Markdown export already writes ```` ```lang ```` (stripping backticks, spaces and newlines from the name) and lengthens the fence when the code holds one.

## Consequences

- New dependencies of `@schoty/editor`: `lowlight` 3.3.0 (MIT), `highlight.js` 11.11.2 (BSD-3-Clause), and through lowlight `devlop` 1.1.0, `dequal` 2.0.3, `@types/hast` 3.0.5 and `@types/unist` 3.0.3 (all MIT); `@tiptap/extension-code-block` 3.35.1 (MIT, already present through StarterKit) is now direct. All are on the allowed licence list; THIRD_PARTY_LICENSES.md lists them. Bundle (Vite production build, compared with the base branch): the main chunk +2.7 KB (+1.1 KB gzip), the editor chunk +3.0 KB (+1.0 KB gzip), CSS +4.0 KB (+1.0 KB gzip), and a new lazy `highlight` chunk of 87 KB (28 KB gzip) loaded only where code blocks show.
- Content Security Policy is unchanged: highlighting is DOM nodes with classes; no inline styles or scripts, no HTML strings.
- Stored documents are unchanged: old blocks have no language and get auto-detection; a block with an alias from an earlier paste (`language-ts`) shows as TypeScript and is kept as stored until someone picks a language.
- **iOS** (frozen): its bundled editor does not load the highlighter, so iOS shows code blocks plain with no language corner, and its ```` ``` ```` rule is Tiptap's (lower-case letters, stored as typed). It keeps the `language` attribute when saving. Recorded in docs/IOS-DEBT.md.
