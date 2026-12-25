# ADR 0175 — Search results that can be told apart, and the command palette's keys

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0193 (result columns; the palette's list keeps one height); ADR 0196 (an issue's key comes first)
- Amends — ADR 0019 (what a search result carries), ADR 0133 (the top bar's search and ⌘K)

## Context

The pre-release QA of `develop` f275947 found that search results of the same name could not be told apart (no status, no
project, two labels "backend"), that label and person results led nowhere, and that snippets left holes where a mention was
("Reported by and confirmed by .") and stopped inside a word. The suggestions could not be reached by keyboard, and ⌘K opened
over other dialogs, whose page its commands then changed.

## Decision

1. **A result carries its status and project.** `SearchResult` gains the optional `status` (the issue's `WorkflowStatus`)
   and `projectName` (of an issue or a project's label). Both come from the projects the caller may read; the fields are
   additive.
2. **Snippets read as the description does for that reader.** A snippet is about 200 characters of the description, from a
   little before the first searched word, cut at whole words with "…". Mentions and issue references are resolved when read, by
   the rule that shows the description itself: a name or key the reader may see, else "Unavailable reference". The index is
   unchanged (ADR 0019, ADR 0110): labels of mentions and references are still not searched. Descriptions with more than 20,000
   characters of text use the indexed text, without mentions.
3. **Every result leads somewhere.** A person and a workspace label open All issues with that filter; a project's label opens
   that project's Issues page with it. The results page shows the number found, marks the words, and loads 50 more at a time.
4. **⌘K does nothing while a dialog is open.** Closing the other dialog first would have to ask about its draft, and ⌘K
   already open is pressed by habit. In a text editor with text selected, ⌘K edits the link of that text, as other editors do.
5. **The palette ranks.** The text at the start of a command's name, then words at the start of its words, its unseen other
   names or its group, then inside a word; commands of one group stay together under their heading.
6. **Shortcuts follow the printed key** on layouts without Latin letters.

## Consequences

- A page of search results costs one more query, plus one or two reads for each different person or issue its snippets name.
- An issue found only by a comment still shows the start of its description.
- The iOS app can show the new fields when it is worked on again.
