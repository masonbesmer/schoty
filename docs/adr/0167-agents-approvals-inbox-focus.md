# ADR 0167 — Agents, Approvals and Inbox: a lead line and grouped rows

- Status — Accepted; amended by ADR 0174: each group of runs pages on its own and its count is complete; and by ADR 0178: what an approval card shows, queued runs need attention, centred column
- Date — 2026-12-21
- Amended by — ADR 0194 (requests by expiry, the lost run as a warning, no `--faint` facts, two-line inbox titles on a
  phone)
- Amends — ADR 0046 (agent runs dashboard), ADR 0113 (Approvals page), ADR 0133 (one design language); follows ADR 0166
- Evidence — operator review of Agents (`page=agents`), Approvals (`page=approvals`) and Inbox (`page=inbox`) on the dev
  fixture: "These pages need a redesign. dont know where my eyes should go, that sort of thing", 2026-12-21

## Context

Agents was a six-column table: an issue key and title, "Agent · Pipeline vN" as a second link, a state lozenge, requester,
pull request and a full date and time that wrapped to two lines. A lost or failed run looked like a succeeded one apart
from the lozenge, and "Cost unknown" was an accent-filled pill on several rows. Approvals stacked a lone card and a
list of links with secondary Approve buttons under two equal headings. Inbox drew up to 50 identical rows of an underlined
accent link sentence, an accent bar down the left of every unread row, a long timestamp and "Mark read".

## Decision

The three pages take ADR 0166's shape: a **summary line** (`.plan-summary`), the page's tools beside it, then **bordered
groups** (`.plan-group`) of **two-line rows** (`css/feeds.css`): the title in ink over a faint line of key and context, with
state, time and the row's action lined up at the right. The title is the row's link and its hit area. At 40rem or narrower
the right-hand slots move under the sub line, except a lone button (Approve), which stays beside the title.

1. **Agents** (`AgentDashboard.tsx`): "n need attention · n in progress · n finished" (attention in the warning colour
   with its icon), with State, Project and Agent as compact selects beside it. Runs fall into **Needs attention**
   (waiting for approval, failed, agent lost, no heartbeat, budget exceeded), **In progress** (queued to cancel requested)
   and **Finished** (succeeded, canceled), Finished folded while another group has runs. A row is the issue title (the
   link to the run, its accessible name adding agent, pipeline and version) over the issue key (text: a link there
   would be under the 24px target size), agent and pipeline, requester, and the flags No heartbeat (warning), Budget exceeded (danger) and Cost unknown (muted
   text, no pill); then the state lozenge, "PR #n" and the last update (`formatWhen`: the time today, else the day).
   With no runs the page shows an empty state; the run page is unchanged.
2. **Approvals** (`AgentRuns.tsx`): "n agent requests · n expire within the hour · n issues to approve". **Agent requests**
   come first (they expire and hold a run), each request a section of its group rather than a card in a card; its comment
   or answer field and its buttons share one line at the foot (also on a run's page). **Issues waiting for your approval**
   follows, its explanation as a quiet note under the head, each issue a two-line row with Approve at the right.
3. **Inbox** (`Personal.tsx`): "n unread · n unread for you", with an Unread / All switch (buttons with `aria-pressed`,
   replacing the "Unread only" checkbox), the Kind select and Mark all read. Notifications fall into **For you**
   (mentions, assignments, approval requests) and **Updates** (the rest), newest first in each. A row is the issue title
   over who did what, the key and the message; unread rows carry an accent dot and a 600 title, read rows a muted 400
   title; the dot replaces the bar down the row's side. Mark read keeps its place at the right and shows on hover or
   focus under a fine pointer. A run from one import or bulk edit stays one row that opens to its issues (A17-13).

`formatWhen` joins `time.ts`. Accessible names the suite uses are kept: the "Agent runs" region and "Filter runs" form,
the State/Project/Agent comboboxes, "Load more runs", the "Pending approvals" list, articles named "<Kind> approval for
<key>" and "Question for <key>", "Nothing waits for your approval.", the "Issues waiting for your approval" heading and
list, "No issue waits for your approval.", the "Notifications" list and each notification link read as one sentence
("<actor> <verb> <key> <title>"), and "You’re all caught up.". The Agents rows are no longer a table: `v04.spec.ts` finds
runs as list items and their links by issue title. No API change; the iOS app keeps its own screens.

## Consequences

- `table.runs`, `.filters`, the `.records.inbox` row rules and the unread side bar are removed from `styles.css`.
- Counts in the summaries cover the loaded page of 50; a "+" or "in the latest n" says when more are not loaded.
