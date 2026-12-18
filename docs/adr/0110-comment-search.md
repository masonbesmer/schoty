# ADR 0110 — Search finds issues by comment text

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0019 (what search indexes: comments were outside the index)

## Context

Global search indexed an issue's title and description (ADR 0019, migration 00013, `schoty_document_text`; "comments are outside the index"), its key and, since the QA fixes, its bare number. The QA run of 2026-12-14 (A17-13) found that comment text is not searched: a phrase or an error name written only in a comment finds nothing, and the page then says "No matches you can access.", which reads like a permission problem.

## Decision

1. **Comment text finds its issue.** Search also matches the authored text of live comments (deleted comments have no body and are left out), with the same full-text configuration as descriptions: `to_tsvector('simple', schoty_document_text(body))`, so mention labels, issue references, images and link addresses are not indexed. A match returns the issue, not the comment: the result is an issue the reader may already see (its project is in the reader's readable projects and it is not in the trash), with its usual name and snippet, so authorization is exactly that of issue search; comments are readable by everyone who can read their issue.
2. **Index.** Migration `00076_comment_search` adds a GIN expression index `issue_comments_search` over that vector for live comments. Down drops it.
3. **Wording.** An empty result says "Nothing matches." and what search looks at (issue keys and numbers, titles, descriptions and comments, project, label and people names), instead of "No matches you can access.".

## Consequences

- No contract change: results keep their shape. MCP `search_issues` uses the same query and finds comment text too.
- An issue found only through a comment ranks by its title and description like any other match, so it may sort below issues that match in their own text; the snippet is still the description's.
- Writing a comment updates the index in the same transaction (an expression index), as descriptions do.
