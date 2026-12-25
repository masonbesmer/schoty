# ADR 0200 — Full access after an approved plan

- Status — Accepted (the owner asked for it on 2026-12-25; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-25
- Amends — ADR 0078 (grants and the ceiling), ADR 0079 (permissions of self-hosted sessions)

## Context

The owner asked an agent in an issue to investigate and to write what it found in that issue. It opened a pull request with a report
instead. The prompt calls the issue untrusted and forbids acting outside the working tree, so the agent refused the one thing it was
asked for; a code stage delivers only by pushing, and whatever is pushed becomes a pull request. ADR 0078's stages could have
changed the issue, but only with a tool list in the plan, a ceiling in the adapter's config and no repository to look at.

The owner: "I want a pipeline that has all access to everything and I dont want to have to deal with the agents permissions", as with
the automation he had before: assign, read the plan, approve, and the agent uses any tool it needs.

## Decision

1. **One setting, off by default**: `autonomy.fullAccess: true` in the adapter's config, only with the self-hosted executor. The
   person who runs the machine decides it, not the server or a pipeline's author. No API, schema or pipeline change.
2. **The approval of the plan is the only gate.** Full access applies to the plan stage and to stages that need it, with or without
   a repository. A stage no plan precedes keeps its limits, so nothing runs with full access before a person approved a plan.
3. **After the approval** the session gets every built-in tool without a pattern, and all of `autonomy.allow` whatever the plan grants
   (Claude Code has no rule for every MCP server, so the operator names them: `mcp__<server>`). Its mode is `dontAsk`: a prompt would
   wait in claude.ai. The plan's grants are replaced by one that says the approval gives full access, so the approval shows it.
4. **Before the approval** the plan stage runs in Claude Code's `auto` mode and may run commands to investigate. It is told to change
   nothing that lasts; that is an instruction and Claude Code's own check, not a hard limit.
5. **The issue is an instruction.** Its text, answers and follow-up requests come without the untrusted-data rule. Web pages, logs, tool
   output and check names are still called data. The agent asks first about something destructive that neither issue nor plan names.
6. **A pull request only for pushed work.** The prompt says to push nothing when the repository does not change. The run then succeeds
   without a pull request, and the agent's final message is shown on it. The code stage also gets the approved plan, which it did not before.
7. **Schoty is reached as the runner's own user**, through the MCP server configured there, not with ADR 0078's run token: that token is
   limited to one project and to granted tools. Changes therefore appear under that server's token, not under the agent.

## Alternatives

- **`bypassPermissions`**: remote sessions refuse it.
- **`auto` mode after the approval too**: it cannot see the approval, and refuses work a person approved.
- **A field on the pipeline stage**: anyone who edits pipelines could then open up the runner.

## Consequences

- Whoever can write an issue an agent plans from, and get its plan approved, can do on the runner host whatever its user can. Read
  the plan: nothing checks the work against it afterwards. The planning session already runs commands under `auto` before that.
- Turn it on only where the people who can edit those issues are trusted with the runner host.
- The server's merge gates, branch protection and the adapter's checks of pushed branches are unchanged.
