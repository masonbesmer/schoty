# ADR 0172 — One rule for titles and names

- Status — Accepted
- Date — 2026-12-22
- Amends — ADR 0058 (CSV import), ADR 0140 (MCP text), ADR 0160 (names); follows ADR 0127 (invisible-only passwords)
- QA — f275947 findings P25-001, P26-007, P08-013, P05-002, P25-009

## Context

Titles and names were only trimmed, bounded in length and checked for NUL. REST, MCP and CSV import therefore stored line
breaks, terminal escapes, text that shows nothing, and bidirectional overrides, with which `photo ‹U+202E›gnp.exe` reads as
an image name. Attachment names, AI suggestions and plugin manifests each already had a rule of their own.

## Decision

1. **The rule** (`apps/server/internal/plaintext`): a title or name is one line. Refused are line breaks (LF, VT, FF, CR,
   NEL, U+2028, U+2029), other control characters except tab, the characters that reorder the text around them
   (U+202A–202E, U+2066–2069), and text with no visible character (ADR 0127's test). Everything ordinary text needs
   stays: right-to-left scripts with LRM, RLM and ALM, joiners in emoji and Indic text, variation selectors, combining
   marks, soft hyphens and zero-width spaces inside a word.
2. **Where.** Issue titles; label, milestone, release, view, dashboard, template (and its title), board column, project,
   workspace, public board, pipeline, automation, service identity, API token, agent profile, Git connection, model
   provider, custom field and choice, issue type, workflow, status and transition names; and people's display names where
   they are set. It answers 422 with the field error `invalid_characters` and a message that says what is wrong. MCP tools
   go through the same code.
3. **Text already stored stays.** The rule applies to text that changes: sending back the stored name or title with other
   changes is accepted, so nothing becomes uneditable. No migration rewrites names. A template's older title still makes
   issues, and a copied view gets a name, without the refused characters.
4. **Files are cleaned, not refused.** CSV import turns line breaks into spaces and drops control and reordering
   characters in titles and label names, and the preview shows the result, so an older export still imports. Names from a
   single sign-on provider are cleaned the same way. A workspace archive imports as it is: it is a copy of stored data.
5. **Labels do not repeat a name in view.** A project label cannot take the name of a workspace label in any letter case,
   nor a workspace label the name of a label in any project (409 `label_name_taken`, which says where the other one is).
   A deleted project's labels do not count. Two projects may still use the same name. Pairs from before stay; clients show a label's scope and merge same-name
   labels in filters.

## Consequences

- Clients that send such text get a 422 they did not get before (docs/COMPATIBILITY.md).
- Plugin manifests, AI suggestions and attachment names keep their stricter rules.
- The check for labels across scopes relies on the workspace write lock, as other name checks do (ADR 0160).
