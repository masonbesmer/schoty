# ADR 0035 — Recurring issues

- Status — Accepted
- Date — 2026-12-03

## Context

docs/05 asks for RFC 5545-style recurrence with time zone and DST behavior, new issues generated from a template, a unique occurrence key, skipping missed occurrences by default, and deliberate catch-up. docs/11 requires "one occurrence despite retry/DST". docs/03 requires long-running jobs to recheck permissions.

## Decision

- **Rule language.** A subset of RFC 5545: `FREQ` daily, weekly or monthly; `INTERVAL` 1–365; `BYDAY` for weekly rules (weeks start Monday); `BYMONTHDAY` 1–31 or -1 (last day) for monthly rules. A rule has a local start date, a local time of day, and an IANA time zone. Rules stored as typed columns, not RRULE text, so nothing is parsed at run time. A rule must produce an occurrence within 1,200 periods, so a rule like "every 12 months on the 30th, starting in February" is rejected.
- **Calendar behavior.** Occurrences are local dates. A month without the requested day is skipped, as RFC 5545 says; `-1` always resolves. A local time inside a DST gap uses the offset in force before the gap (02:30 on spring-forward day becomes 03:30 daylight time; RFC 5545 §3.3.5). In an overlap, the first instant is used. The occurrence key is the local date, so DST can never produce two occurrences for one day.
- **Generation.** A River periodic job runs every minute on its own queue. `due_recurrence_rules()` (SECURITY DEFINER, identifiers only) finds active rules whose next instant has passed. Each rule is processed in one transaction in its organization scope, acting as the rule owner: lock the rule row, authorize the owner, create the issue through the normal create path with the template (template date offsets count from the occurrence date), insert the occurrence row (`UNIQUE (org_id, rule_id, occurrence_date)`), advance the rule, and write audit and outbox records. A concurrent worker waits on the row lock and then finds nothing due; a retry after a crash finds either the committed occurrence or nothing.
- **Missed occurrences.** If several occurrences are due (server down for a while), only the latest gets an issue. The earlier ones (at most 100, most recent first) are stored as `skipped` occurrence rows. A project administrator can catch up deliberately: `POST …/recurrences/{id}/catch-up` creates issues for up to 20 skipped occurrences, oldest first, each once.
- **Owner and authorization.** The owner is the person who last created, changed or resumed the rule. Managing rules needs project administration; listing needs permission to create issues in the project. When the owner can no longer create issues in the project (left the organization, lost the grant, project archived), the job pauses the rule with reason `owner_lost_access` instead of creating anything. When the template no longer validates (a label removed, an assignee without access), the rule pauses with `template_invalid`. Both are visible on the rule and announced by `project.recurrence_paused`. Resuming starts from the next occurrence after now; the ones that fell in the pause are not created, skipped or offered for catch-up (the web client says so, ADR 0179).
- **Templates.** Rules reference their template with a foreign key; a template in use cannot be deleted (409).

## Consequences

- Rules created while the server is down do not flood the project when it comes back.
- The template, not the rule, carries issue values; changing the template changes future occurrences.
- Yearly rules, `BYSETPOS`, `COUNT`/`UNTIL`, and exception dates are not supported; pausing or deleting a rule ends it.
