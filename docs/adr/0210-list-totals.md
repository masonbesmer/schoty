# ADR 0210 — Paged lists say how many items they hold

- Status — Accepted (the operator's instruction of 2026-12-29, "Do server changes if needed", to close the limits ADR 0208 left; the
  details were chosen while building and are not reviewed by him yet)
- Date — 2026-12-29
- Amends — ADR 0208 ("Not done because the server lacks it": totals for "n older"), ADR 0060 (referenced-by), ADR 0018 (comments)

## Context

The Zeigarnik effect and working memory (docs/ux-laws.md) ask that a list that goes on says how much more there is. The issue's
Activity showed "Show older activity" without a number, because `CommentPage` and `IssueActivityPage` carried no count; the inbox,
the referenced-by list, a project's trash and a run's events had a bare "Load more" for the same reason.

## Decision

1. **An optional `total` on the page types whose count is cheap and safe**, in all pages of the list, counted by the same filters and
   access rules as the items, in the same transaction:
   - `CommentPage.total`: the issue's root comments, or the replies to `parentId`, deleted ones included as the items include them.
   - `IssueActivityPage.total`, and `commentEntries`: of those, the entries whose kind starts `comment.`, so a client that shows the
     comments themselves in place of those entries (the web's "All") can count what is left.
   - `NotificationPage.total`: what the filters (`state`, `unread`, `kind`) match (ADR 0212).
   - `IssueBacklinkPage.total`: references from issues the caller can read only.
   - `IssuePage.total`: sent by `listIssues` with `trashed=true` only.
   - `AgentRunEventList.total`: all of the run's events.
2. **No per-reader rule of its own.** Every reader of an issue reads all of its comments and activity, and every reader of a run all of
   its events, so those totals are the same for everyone who may read the list; a guest gets the same number as a member and someone
   who cannot read the issue or run gets 404 and no number. The inbox, referenced-by and the trash count under the same project
   filter as their items, so nothing hidden is counted.
3. **No index was needed.** Each count runs on an index the list already uses: `comments_by_parent`, the primary key of
   `issue_activity` and of `agent_run_events`, the recipient's inbox indexes (ADR 0212), the references' target index, and a project's
   trash. The cost is one index range per list request, bounded by one issue, one run, one recipient or one project's trash.
4. **Older servers send none.** The fields are optional; the web shows a number only when the server sends one.

## Left without a total, on purpose

- **Audit log**: an append-only table that grows with everything done in a workspace, filtered by several free fields; a count would
  scan what the filters leave, which can be most of the table. It keeps "Load more".
- **Issues waiting for your approval** (`listIssuesAwaitingApproval`) and **sub-issues** (`listIssueChildren`, which share
  `IssuePage`): the first is decided per issue from workflow rules in Go, so a count would evaluate every candidate; sub-issues already
  show done of total from the parent (ADR 0208, goal-gradient).
- **Saved-view results, board cards, the backlog and search** have totals already (`IssueQueryPage`, `BoardCardPage`, `SearchPage`).
- The admin and settings lists (members, people, tokens, templates, workflows and the like) are short enough to be read whole.

## Consequences

- The web's Activity says "The latest N of M shown." with "Show n older comments / changes / entries"; a thread "Show n older
  replies"; the inbox, referenced-by, the trash and a run's events say "Show n more".
- Each of these list requests runs one more count query in its transaction.
