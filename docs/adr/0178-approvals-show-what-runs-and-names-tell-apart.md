# ADR 0178 — Approvals show what will run, and one name stands for one thing

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0194 (the question before Cancel run depends on the run's state; order by expiry)
- Amends — ADR 0037 (inbox), ADR 0046 (runs, budgets), ADR 0050 (dashboards), ADR 0078 (permission cards), ADR 0162 §6, ADR 0167

## Context

QA of f275947 found approval cards headed by the summary the agent wrote. The tool call itself sat behind "Technical details", so a person could press Allow once for a command they never saw. The reference adapter cuts that summary at 1000 characters, so even an honest one could lose its end. Other findings share a pattern of names or counts that mislead: a dashboard picker with one "Board" per project, two labels of one name, a "Mark all read" that ignored the filter beside it, runs waiting for a person listed as in progress.

## Decision

**Approvals.** A card is headed by what a decision allows, in the app's words ("Use `Bash` once on ATL-12"). For the kinds `permission`, `stage`, `merge` and `custom` the stored payload is on the card's face: for a tool call the tool and every input field, else every field sent. It is plain text, whole, with no fixed height and no scrolling. Control, invisible and text-reordering characters, and spaces other than the plain one, show as their code (`\u{202E}`), also in a plan's tools and patterns. What the server redacted stays `[redacted]`, and a note says the agent uses the real text. The agent's summary follows as "In the agent's own words (not checked)"; it is left out when it only repeats the call in the reference adapter's form. A start's summary is the server's and still heads its card. A plan's payload holds the names `summary`, `steps` and `grants` (each `tool`, `pattern`, `why`) and a question's holds `question`, in this letter case and with nothing else; the server refuses others, and the web shows a stored one that differs as it was sent, with a warning. A decided request on the run page shows the same content. An expired request is counted on its own and offers no decision.

**Runs.** A queued run always waits for its start approval, so `AgentRunGroup` counts it under `attention` and the web calls the state "Needs start approval". Cancel run asks first.

**Budgets.** `budget_exceeded` names whose budget, its period and which limit has no room, and where an admin raises it. It gives no amounts: only admins may read budgets, and the web shows them the numbers. `budget_currency_mismatch` names both currencies. ADR 0046's rule stands; Settings warns before a budget is created in another currency than one it can meet.

**Inbox.** `PUT /workspaces/{workspace}/notifications` marks up to 100 of the caller's notifications read or unread in one step and sends one `notification.all_read` event. Mark all read follows the Kind filter.

**Names.** A label picker lists a project's own labels and the workspace's under those headings, and adds the scope to a name both have. A filter offers labels of one name once and matches all of them; a saved filter that names one keeps matching one until that label is picked again. Two statuses of a workflow draft may not share a name, nor may two templates of a project, in any letter case; existing ones stay until edited or renamed. An imported rule whose name is taken becomes "Name (copy)". The dashboard editor groups views by who shares them, chooses one for a new widget only from the dashboard's own project, and says when a widget's view is seen by fewer people than the dashboard.

**Pages.** Dashboards name themselves in the page heading and read their widgets row by row, on phones and for the Tab key. My issues and All issues show the newest first. A page whose data did not load says so with Try again, and claims nothing about being empty.

## Alternatives

- **Drop the agent's summary**: it often says why, which the payload does not. Labelled, it helps.
- **Refuse payloads that need redaction**: a harmless command with a token would stop runs. The note is enough for a person to ask.
- **Convert between currencies in budgets**: needs exchange rates and a policy for them.

## Consequences

- Cards for long commands are long. That is the point: the buttons come after what they allow.
- Clients that group runs themselves should put `queued` under attention.
- Contract: one new operation, `markNotifications`, and a described `AgentRunGroup`. No migration.
