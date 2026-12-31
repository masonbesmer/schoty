# ADR 0213 — Opening a self-hosted session after its stage

- Status — Accepted (the owner asked for the fix on 2026-12-27; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-27 (merged as ADR 0208 in pull request 104, renumbered 2026-12-31)
- Amends — ADR 0079 ("Sessions the adapter gave up on")

## Context

Opening a finished session in Claude Code, even without writing in it, can make a runner start its process again. The adapter answered 410 for
every session whose stage was over and the wrapper refused to start it, so the owner found finished work covered in "The session process exited
with code 1 … HTTP 410". The refusal is meant for a session that may still act on a stage nobody waits for any more.

It also ended too early: 8 hours later the adapter forgot the session, and opening it ran it unchanged, with the runner's own permissions.

## Decision

1. **What decides is whether the session had stopped** when its stage ended: its Stop hook had reported, and the adapter had sent it nothing since. The
   stage's result does not matter: a session that stopped without a usable plan has nothing left to do either.
2. **A stopped session opens read-only.** The wrapper gets the adapter's model, permission mode `dontAsk` and `Read`, `Glob` and `Grep`, so that a person
   can read it and ask about it. Anything else Claude Code does not allow by itself is denied without asking. It has no Schoty MCP server of the stage and is
   not marked, so its stops are not reported.
3. **A session that had not stopped is refused for 8 hours**, as before (canceled, timed out, never started, or its adapter restarted). The message now says what
   happened and to continue in Schoty. After that it opens read-only too.
4. **Both are remembered for 90 days.** After that a session is an ordinary one of the runner.
5. **The file stays readable for an older adapter**: a stopped session is kept under `stopped:<id>` in `self-hosted-sessions.json`.

## Alternatives

- **Running a finished session unchanged**: a message in it would push or change things with the runner's permissions, and Schoty would not know.
- **Opening every ended session read-only at once**: one that never started would first work through its stage's prompt, and one cut off could carry on.

## Consequences

- More work on an ended stage goes through Schoty (Request changes, or queueing the run again), not through a message in the session.
- `dontAsk` is a start setting, not a sandbox. Allow rules in the runner host's `~/.claude/settings.json` still apply (INSTALL: keep them empty).
- A process that is still running when its stage ends keeps the stage's settings until the runner releases it, as before.
- Sessions that ended under an older adapter are known only as ended: they are refused until 8 hours after their stage, then open read-only.
- Upgrade `schoty-agent` on the adapter's host and the runner hosts together. An older wrapper marks an ended session, whose stops the adapter then refuses.
