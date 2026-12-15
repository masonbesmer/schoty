# ADR 0043 — Durable automation engine

- Status — Accepted
- Date — 2026-12-03

## Context

docs/08 describes durable automation: versioned rules with triggers, typed conditions, and a directed acyclic graph of actions with branches and delays; schedules; dry run; JSON import/export; runs with step attempts, retries, replay and cancel; recursion limits; all actions through domain services. docs/15 V3-5 scopes it for v0.3. v0.4 adds service identities and agents; v0.3 has no service principal yet.

## Decision

**Definition.** `internal/automation` holds the schema (version 1): one trigger (`issue.created`, `issue.updated`, `issue.transitioned`, `issue.assigned`, `git.pull_request` with states, `git.ci` with statuses, `schedule` with the recurring-issue rule subset of ADR 0035, `webhook`), up to 50 nodes (`condition` with `all`/`any`/`not` trees over priority, status, status category, type, labels, assignees, milestone, title; `action`; `delay` of 1 s to 30 days), and up to 100 edges. Edges leaving a condition are labeled `true` or `false`. Validation refuses cycles, unconnected steps, unknown fields and operators, and issue actions in schedule rules. Layout positions are stored for the editor and never read by the executor. There is no script, expression language, or arbitrary HTTP beyond the webhook action.

**Rules and versions.** Migration 00028. Rules are project-scoped and visible only to project administrators. The draft may be incomplete; `draftProblems` lists structural problems and references (labels, people, milestones, templates, statuses, types) that do not resolve in the project. Publishing stores an immutable `automation_rule_versions` row; runs record the version they used.

**Identity.** A rule runs as the person who last published or enabled it (`owner_id`). Before every step the executor checks, in the step's transaction, that they can still administer the project; if not, the rule is disabled (`owner_lost_access`) and the run fails. Actions go through the same code as a person's edit: updates and transitions through the bulk-edit item path (workflow validation, transition resolution, references, version), comments through `addComment`, issue creation through `createIssueChange`, notifications through the notification writer (access and preferences rechecked). Audit records name the owner, with request id `automation-<run>`. v0.4 service identities may replace the owner identity.

**Triggers.** Matching happens inside the transaction of the cause (`recordEvent` for issue created/updated/transitioned, assignee changes, Git pull request state changes and combined CI changes), so a rolled-back change starts nothing. A run is unique per rule and trigger key (`automation_runs (org_id, rule_id, trigger_key)`); the key includes the cause's transaction id. Schedules use a `SECURITY DEFINER` function that returns only ids, one run per occurrence time, and only the latest when several were missed. Inbound webhooks (`POST /api/v1/orgs/{org}/automations/{rule}/webhook`, outside the generated client API) are authenticated by `X-Schoty-Signature: sha256=<HMAC-SHA256(secret, "inbound." + X-Schoty-Timestamp + "." + X-Schoty-Delivery + "." + body)>` with a timestamp within 5 minutes, deduplicated by `X-Schoty-Delivery`, limited to 64 KiB, and may name an `issueKey`, which is resolved only within the rule's project.

**Execution.** A River job per run (queue `automation`, 4 workers, 5 attempts). Each local step commits in one transaction with its effect and its `automation_steps` row, so it happens exactly once. Delays insert a waiting step and a job scheduled for the due time. Outbound webhooks are sent outside the transaction and recorded after a 2xx; a retry sends the same `X-Schoty-Delivery`, so receivers can deduplicate (at least once). Domain failures (invalid transition, missing permission) fail the step and the run without retries; a concurrent edit (stale version) and transport errors are retried by River with backoff, and the last attempt fails the run. While a webhook is retried, its step is recorded as waiting with the attempt's error and the attempt count, and the running run's error reads "Step <node>, attempt N of 5: …; retrying." (QA A10-7); a later delivery clears both, the last failed attempt fails the step and the run. ADR 0131 amends this: only the job that claimed a webhook step sends and retries it, only 429, 5xx and transport errors are retried, finished runs mark their waiting steps canceled, and the delivery id is derived from the run and node. Failed runs can be retried from the failed step; queued, running and waiting runs can be canceled.

**Limits.** Causation depth is carried in the context of a step; a trigger caused by a run at depth 8 starts nothing. An organization starts at most 1,000 runs per hour. Both drops are counted on the rule (`skippedRuns`, `lastSkipReason`). Steps time out after 2 minutes; webhooks after 10 s.

**Outbound webhooks.** https only, sent with an SSRF-guarded client that refuses every private, loopback and link-local address (the Git private-host allowlist does not apply, because project administrators choose these URLs; `SCHOTY_GIT_CA_FILE` is trusted), never to the instance's own host (a rule cannot trigger itself through its inbound webhook), no redirects to other hosts, and a minimal JSON body (ids, issue key, status, priority). They are signed like inbound deliveries but with the prefix `outbound.`, so an outbound delivery cannot be replayed as an inbound trigger. Secrets are sealed with the instance master key and shown once on rotation.

**Dry run** walks the draft or published version against an issue the caller can read, evaluates conditions, validates actions read-only (transition availability, labels, assignees, milestone), and describes them. It writes nothing and sends nothing.

**Export/import.** `schoty-automation/1` JSON (name and definition). Import validates the schema, creates a disabled draft, and lists references missing in the target project.

**Notifications.** Kind `automation` with a message (≤ 500 characters), never to the owner (the actor), with the usual access and preference checks.

## Consequences

- Rules can only act inside their own project.
- A rule's owner leaving disables the rule; another administrator enables it to take it over.
- Webhook receivers must deduplicate by delivery id.
- The organization's hourly run limit is shared by all its projects; a per-project share is a possible later refinement.
- Security review (V3-7) findings are fixed: signed timestamps and direction for webhooks, self-webhooks refused, an owner removed from the organization disables the rule, run listings hide keys of issues moved out of the project, and outbound webhooks no longer use the Git private-host allowlist.
