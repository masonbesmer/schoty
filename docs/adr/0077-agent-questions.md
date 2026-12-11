# ADR 0077 — Agent questions and answers

- Status — Accepted (operator, 2026-12-08)
- Date — 2026-12-07

## Context

An agent run talks to people only through approvals (ADR 0046): a person approves or rejects a start or stage gate, with an optional 1,000-character `comment` that the agent never sees. The reference adapter (ADR 0048) runs each stage attempt as one harness call, `claude -p`, and removes its worktree afterwards, so a stage that needs information it cannot find (an unclear requirement, a choice between designs) can only guess or fail. The operator asked for free-text back and forth: the agent asks, a person answers, the same stage continues with the answer.

The pieces that already exist cover most of it: a run in `waiting_approval` keeps its lease by heartbeat, the heartbeat reports the latest approval under the claim, approvals notify the requester, expire after 24 hours, and are decided only by people who contribute to the run's project.

## Decision

**A question is an approval.** `agent_approvals.kind` gains `question` (`AgentApprovalRequest.kind`, `Approval.kind` and `AgentHeartbeatApproval.kind` enums). The agent requests one with `stageId` (required; the stage must be `running` under the current claim, else 409 `stage_not_running`), `summary` (the question's first line, 1–1,000 characters) and `payload.question` (Markdown, 1–8,000 characters, redacted like every agent string). The run moves `running → waiting_approval`; the stage stays `running`. No new run or stage state: the run table of ADR 0046 already allows both moves. At most one pending approval per run still holds.

**Answering is approving with an answer.** `ApprovalDecision` gains `answer` (1–8,000 characters, NUL refused). Approving a `question` requires it (422 `answer_required`); other kinds refuse it (422 `answer_not_allowed`). It is stored in a new `agent_approvals.answer` column, added to the decision columns the application role may update, so it is immutable once decided like the rest of the decision. Rejecting a question means "stop": the run fails with the reason, as today. Who may answer, expiry (24 h, then the run fails and can be requeued), cancellation and the claim rules are those of ADR 0046 unchanged. Audit `approval.approved` records that an answer was given and its length, not its text; the text lives only in the approval.

**The agent reads the answer by heartbeat.** `AgentHeartbeatApproval` gains `answer`, present only for an approved `question`. The agent needs no new route and no polling of anything but the heartbeat it already sends.

**People see the conversation.** The Approvals page and the iOS approvals screen show a question as plain text (untrusted, never rendered as Markdown) with an answer field; Send answer approves, Stop the run rejects. The run page lists its questions and answers in order, from its approvals. The `approval` notification names the question. Answers are not copied to issue comments: a comment cannot carry the claim, expiry and authorization rules, and two places to answer would race.

**Adapter: asking.** The stage prompt tells the harness: if it cannot continue without a person's input, write one question to `.schoty/question.md` in the worktree and stop. After a harness call that exits 0, the adapter looks for that file: opened with `O_NOFOLLOW` relative to a directory handle of the worktree, refused unless `.schoty` is a real directory and the file a regular file of at most 8 KiB in UTF-8; anything else fails the stage ("the question file is not a regular file"). It removes the question file (and `.schoty/` when that leaves it empty) as soon as it is read, before any commit, so a question never reaches the branch; other files the repository keeps in `.schoty/` are left alone. A question posts an event (`message`: "asked a question"), requests the approval and waits exactly as `awaitApproval` does (heartbeat at most every 5 s, lease loss and cancellation end it).

**Adapter: continuing.** While a question is open the worktree is kept, not removed. Each harness call gets the stage's `timeoutSeconds`; the wait between calls does not count and is bounded by the approval's expiry. When the heartbeat reports the answer, the adapter calls the harness again in the same worktree:
- if the previous call printed Claude Code's JSON result with a `session_id` and `resumeHarness` is configured (defaulted to `claude -p {prompt} --resume {session} --permission-mode acceptEdits --output-format json` only when `harness` is the default too, since a custom or containerized harness needs its own), it resumes that session with the answer as the prompt;
- otherwise (another harness, or a container whose session store did not survive) it runs `harness` again with the stage prompt plus every question and answer so far.

Answers are wrapped in the same `<UNTRUSTED_…_<nonce>>` delimiters as the issue text, with known secrets redacted: a project contributor is not necessarily the operator. `{session}` is substituted in the same single pass as `{prompt}` and `{worktree}`, and must match `^[A-Za-z0-9-]{1,100}$` or the adapter falls back to the full prompt. A stage may ask at most `maxQuestions` times (config, default 3, at most 10); one more question fails the stage ("too many questions"). Usage is reported per harness call with `usageId` `<stage>:<fence>:<attempt>:<turn>`; turn 0 keeps today's `<stage>:<fence>:<attempt>` form so a requeued run cannot report the same usage twice.

**Requeue and retries.** A question belongs to its claim and attempt. A retry or requeue starts a fresh worktree and conversation; earlier answers are not replayed (they remain on the run page).

## Alternatives

- **Issue comments as the channel** (the agent comments, then polls comments): no claim, expiry or authorization binding; any commenter steers the run; the adapter would need `issues:read` and `issues:write` on top of `agent`.
- **A new run state `waiting_input`**: duplicates `waiting_approval` (lease, heartbeat, expiry, cancellation) for no behavioral difference.
- **The harness polls by itself inside one call** (comment, sleep, read): holds the stage timeout and the model session open, invisible to the run page.

## Consequences

- A gated conversation keeps a worktree, a lease and a concurrency slot for up to 24 hours per question; an unanswered question fails the run on expiry, freeing them.
- The operator's budgets see each resumed call as separate usage; resuming a session is cheaper than a full rerun, which is only the fallback.
- People with contributor access to the project can feed text to the agent. It reaches the harness marked untrusted, but a harness running with broad permissions (ADR 0048, "Same-user harnesses") is steered by it as much as by the issue text.
- Contract changes: OpenAPI (`question` kind, `answer` on decision, approval and heartbeat), migration (kind check, `answer` column and grant), web and iOS approval screens, adapter config (`resumeHarness`, `maxQuestions`). `task test-agent` gains a scripted harness that asks, is answered through the API, resumes and opens the pull request; negative cases cover answering as a non-contributor, as the agent's token, after expiry, an answer on a non-question, a symlinked question file, and the question limit.
