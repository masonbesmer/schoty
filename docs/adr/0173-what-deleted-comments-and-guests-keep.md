# ADR 0173 — Deleted comment text is gone, and guests read no names

- Status — Accepted
- Date — 2026-12-22
- Amends — ADR 0018 (comment revisions), ADR 0031 and ADR 0038 (workspace export and import), ADR 0143 (names)
- QA — f275947 findings P24-001, P17-002, P05-012

## Context

Deleting a comment removed its text and author from every answer, but its earlier versions, and the text it had when it was
deleted, stayed in `comment_revisions`. Nothing in the app reads that table, yet the workspace export copied it whole and an
import stored it again: owners and admins could read in a download what its author had deleted or edited away.

ADR 0143 lets a guest read only their own name. The issue's properties followed it, while the same guest received other
people's names as comment authors, approvers, notification actors, mention labels, presence viewers, search results and in
Markdown and CSV downloads.

## Decision

1. **Deleting a comment blanks its revisions.** Their bodies become an empty document in the same transaction; who edited it,
   when and which version stay. Migration `00142_deleted_comment_revisions` does the same for comments deleted before, and
   gives the app the right to update that one column.
2. **Edit history of live comments stays in the database** and leaves it only in a backup.
3. **Exports carry no earlier comment text**, deleted or edited away: `comment_revisions` is no longer exported and is
   listed under `excluded`. An import accepts archives that still hold the table and ignores its rows. The export's format
   version stays 2: no exported row changes shape.
4. **A guest gets "Name not shown"** for everyone but themselves wherever the server sends a name: comment `authorName`,
   approval `displayName`, notification `actorName`, mention labels in descriptions and comments, presence, issue Markdown
   and CSV downloads. It is the web's existing placeholder, so required fields stay present and older clients keep working.
   Search leaves people out for a guest (finding someone by name would tell their name), and notification email says
   "Someone". Ids stay: ADR 0143 hides names, not that someone did something. What a guest writes stores mentions with
   their names as before.

## Consequences

- A deleted comment's row still names its author internally (`author_id` is required and keeps the thread consistent), and
  the export's `issue_comments` row has that id, with a null body.
- Text removed before the upgrade is gone after it; only a backup from before still has it.
- Public boards are unaffected: they show assignee names only when their publisher chose that field (ADR 0052).
