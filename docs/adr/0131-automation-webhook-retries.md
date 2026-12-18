# ADR 0131 — Automation webhook retries: one job per step, final 4xx answers, stable delivery ids

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0043 (durable automation engine, "Execution" and "Outbound webhooks")

## Context

The QA run of 2026-12-15 (third pass, A10) found three surprises in outbound webhook retries, after the A10-7 fix made retries visible in the run history:

- A10-1: a run can have several River jobs, because a delay inserts its own job for the due time. When the delay's job ran while the run's first job was retrying a webhook beside it, it treated the waiting webhook step as ready and sent it too. Both jobs then retried with their own backoff and counted the same step ("attempt 8 of 5", 9 attempts in all), and each round sent the webhook twice.
- A10-2: a run canceled, or whose rule was disabled, while its webhook was retried kept the step as "waiting" with the last error, for good.
- A10-3 (Question): a destination answering 404 or 400 was retried five times over about six minutes, like one that cannot be reached. ADR 0043 said "transport errors are retried" and was silent on HTTP answers; plugin deliveries (ADR 0053) already treat only 429 and 5xx as worth another attempt.
- From reading the code (A10, unconfirmed): `X-Schoty-Delivery` was the node id plus a hash of the body, and the body carries the issue's current status and priority, so a retry after the issue changed carried a new delivery id and receivers could not deduplicate it as ADR 0043 promises.

Options for A10-1: (a) one River job per run (unique jobs), which loses a delay's wake-up while the first job is retrying; (b) record which job claimed a webhook step and let only that job send and retry it. (b) was chosen.

## Decision

1. **A webhook step belongs to the job that claims it.** Before sending, the step's job records the step as waiting with its River job id (`automation_steps.job_id`, migration 00096) and counts the attempt; the request is sent after that commits. Another job of the same run that finds the step waiting and claimed by a job River still runs or retries (available, pending, scheduled, running or retryable) treats it as in progress: it neither sends it nor counts it, runs the other ready steps, and leaves finishing the run to the claiming job. A step whose claiming job no longer exists or has finished is taken over. The attempt count of a step is the number of requests made for it, at most 5.
2. **Finished runs close their waiting steps.** When a run is canceled (by a person, or because its rule was disabled) or fails (a step failed, the owner lost access, the last attempt failed), its steps that are still waiting (a delay, a webhook between attempts) get the new step status `canceled`, keeping their last error. `AutomationStep.status` gains `canceled` in the contract. Retrying a failed run runs its failed and canceled steps again (a delay waits its full time again). A webhook that was delivered while its run was being canceled is still recorded as succeeded.
3. **Which answers are retried.** A 2xx answer delivers the webhook. 429 and 5xx answers and transport errors (no connection, TLS, timeout) are retried with River's backoff, up to 5 attempts in all, as before. Any other answer (a 4xx other than 429, or a 3xx, since redirects are not followed) fails the step and the run at once, with "webhook failed: the destination answered HTTP 404, which is not retried (only 429 and 5xx answers are)." This is the rule of plugin deliveries (ADR 0053). Failed runs can still be retried by a person after the destination is fixed.
4. **Stable delivery id.** `X-Schoty-Delivery` is `<node id>:<UUID v5 of "<run id>/<node id>">`, the same on every attempt of the step and on a person's retry of the run, whatever the issue's status or priority is by then. The body is still built at send time, so a retry reports the issue as it is now; receivers deduplicate by the delivery id, as ADR 0043 says.

## Consequences

- A webhook beside a delay is sent once per attempt and its count never passes 5; the run history reads "attempt N of 5" with N ≤ 5.
- The run history no longer shows "waiting" steps on finished runs. iOS does not show automation runs; the new enum value is recorded in docs/IOS-DEBT.md for when it does.
- A destination with a wrong URL, a refused payload or a missing route fails its run within seconds instead of six minutes. A receiver that answers 4xx for a temporary reason (other than 429) is not retried; it should answer 429 or 503 instead.
- A receiver that deduplicated by the old body-hash delivery id sees a different id format for new runs; the format was never specified, only its uniqueness per delivery.
