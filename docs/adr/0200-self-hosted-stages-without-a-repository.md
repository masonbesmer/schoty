# ADR 0200 — Self-hosted stages without a repository need no clone of their own

- Status — Accepted (the owner asked on 2026-12-25 that it work without adding a repository; how was chosen while building)
- Date — 2026-12-25
- Amends — ADR 0079 (dispatch of `workspace: none` stages, stage timeouts)

## Context

The owner started an agent on an issue of a project that has no repository, with a pipeline whose stages all have `workspace: none`
(ADR 0078). Three things stood in the way. The agent's service identity had no access to the project, and the message named neither
the identity nor the place to grant it. The self-hosted executor refused such stages unless the operator kept one more clone and set
`selfHosted.workspaceRepository`. And it refused the second stage's 6-hour timeout, since a session's token lasts 4 hours.

Claude Code cannot start a session in a self-hosted environment without a repository. From an empty directory (2.1.325, 2026-12-25)
it answers: "requires a git source, but no GitHub remote was detected".

## Decision

1. **Default clone.** Without `workspaceRepository`, stages without a repository are dispatched from the first repository in the
   adapter's config. `workspaceRepository` still chooses another one. An adapter with neither fails the stage and says so.
2. **The checkout is not the stage's.** The prompt says the working directory is an unrelated checkout, not to be used, changed,
   committed or pushed. The exec wrapper adds `--setting-sources user` (session setting `settingSources`), so that repository's
   `CLAUDE.md`, settings, hooks and MCP servers are not loaded; the runner host's own are. This also holds with `workspaceRepository`.
3. **Timeouts** above 4 hours are shortened to 4 hours in this executor, and the event that links the session says so.
4. **Access is still granted by a person.** A run still needs the service identity to have contributor access. The refusal now names
   the identity and where a manager grants it.

## Consequences

- The session can read the borrowed repository's files. An operator who does not want that sets `workspaceRepository`.
- The adapter and the runners' wrapper need the new release; an older wrapper ignores `settingSources`, so the borrowed repository's
  `CLAUDE.md` would be loaded.
- Unchanged: after an approved plan a stage may use only the granted tools that the operator's `autonomy.allow` also lists (ADR 0078).
  With an empty list it can use none.
