# ADR 0140 — MCP descriptions round-trip as Markdown; MCP tools for questions, approvals and usage

- Status — Accepted
- Date — 2026-12-17
- Supersedes — ADR 0047 "Text written through tools becomes paragraphs and hard breaks, kept verbatim (no Markdown parsing)"
- Amends — ADR 0047 (tool list), ADR 0046 (agent protocol over MCP)

## Context

QA report 419a3f8a, M2 (A11-1): `get_issue` returns the description as Markdown (`richtext.Markdown`, which escapes literal `*`, `_`, `[`, `#`), while `update_issue` and `create_issue` stored text verbatim as paragraphs. An agent that read a description and wrote it back with a small edit turned headings, tables, code blocks, task lists, mentions and issue references into literal Markdown source, and every pass added backslashes. There is no description history to undo it. A17-11 reported the same for CSV import descriptions.

A11-10: the MCP agent tools could claim, heartbeat, report events and complete a run, but not ask a question, request an approval or report usage; an MCP-only agent needed REST for those, and runs driven over MCP recorded no usage and never met a budget.

## Decision

**One Markdown dialect both ways.** `richtext.FromMarkdown` parses Markdown into the version 1 document: ATX and setext headings, paragraphs, fenced code (` ```math ` as block math), block quotes, bullet, ordered (with start) and task lists (`- [ ]`, `- [x]`), GitHub tables (first row as header cells), rules, bold, italic, strikethrough, inline code, `` $`latex`$ `` inline math, links, an image on a line of its own, and backslash escapes. A line break inside a paragraph stays a line break (as `FromText` did, and as GitHub comments render), so plain text reads as before. HTML, indented code and reference links stay text. Links and images whose address Schoty does not allow keep only their text; the result is validated and stored exactly as a document from the editor (ADR 0005, 0064). Parsing is linear in the input: the search for closing delimiters has a budget, after which delimiters stay text.

`richtext.MarkdownRefs` renders what `FromMarkdown` reads back unchanged. It is `Markdown` except that references keep their target: a mention is `[@Name](mention:<user id>)`, an issue reference `[KEY-1](issue:<issue id>)`, an attached image `![alt](schoty-attachment:<id>)`. On write the server resolves and authorizes these as for any document (ADR 0064): a mention or reference the writer cannot use is refused, and an "Unavailable reference" the writer was shown is put back as stored. Both renderers now escape `~`, move spaces outside emphasis, write marks in one order, prefix every line of a paragraph inside a quote or list, and escape a line that would otherwise start a list or a setext heading, so the same document always reads as the same text.

**Tools.** `get_issue` returns the description and comment bodies with `MarkdownRefs`. `create_issue`, `update_issue` and `add_comment` take Markdown and parse it with `FromMarkdown`. Tool descriptions say so, and that text colour, highlight, underline, sub- and superscript, alignment, merged table cells and image sizes are not kept by a read-modify-write. CSV import parses the description column with the same parser (ADR 0142).

**Agent tools.** Three tools with the `agent` scope, each a thin call of the REST agent protocol's service method with the same lease proof, authorization, idempotency, audit and errors (ADR 0046, 0077, 0078):

| Tool | Hints | Calls |
|---|---|---|
| `ask_question` | write | `RequestAgentApproval` kind `question`, payload `{question}`; the answer arrives with `heartbeat_agent_run` |
| `request_approval` | write | `RequestAgentApproval` kinds `stage`, `merge`, `custom`, `plan`, `permission` |
| `report_usage` | idempotent | `ReportAgentRunUsage`; returns `cancelRequested`, `budgetBreached`, `costUnknown` (ADR 0141) |

They count as writes for the per-token rate limit. Run tokens (`/run-token`) stay REST-only.

## Consequences

- An agent can append to or edit a description without destroying it; reading and writing back unchanged text is a no-op, however often.
- Text that an earlier `create_issue`/`update_issue` stored verbatim with Markdown characters is shown escaped by `get_issue` and so survives a round trip; text an agent now writes is Markdown, so a literal `*`, `_` or `#` it means as text must be escaped, as in any Markdown.
- Formatting Markdown cannot express is lost when an agent rewrites a description; the tool description says so.
- MCP-only agents can ask questions, request approvals and report usage; their runs meet budgets.
