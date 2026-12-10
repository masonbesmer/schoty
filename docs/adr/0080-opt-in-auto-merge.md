# ADR 0080 — Opt-in auto-merge of agent pull requests

- Status — Accepted (operator, 2026-12-08)
- Date — 2026-12-08

## Context

Operator request (2026-12-08): an option to auto-merge code pull requests opened by agents. docs/08 says human approval must gate merge "by default" and that the platform does not hold merge permission by default; ADR 0048 gives the adapter no merge code path. ADR 0078 adds a person's approval of a plan before an agent acts.

## Decision

**Two switches, both required.** An organization admin sets an agent profile's `mergePolicy` to `auto` (default `manual`; audited `agent_profile.updated` with the old and new value). The operator sets `autoMerge` (`{"method": "squash" | "merge" | "rebase"}`; `rebase` on GitHub only) on the repository entry in the adapter's config. Either one off means today's behavior.

**The plan is the human gate.** Auto-merge applies only to a run in which a person approved a plan (ADR 0078 approval of kind `plan`) under the claim that produced the pull request. A run without one completes as today and its pull request waits for review. The pull request body states that it will merge automatically because a person approved the plan, and points to the run, where the approver is shown (the adapter does not copy people's names to the provider).

**The provider merges, never Schoty or the adapter directly.** After the stage that opened the pull request succeeds, the adapter enables the provider's own auto-merge: GitHub GraphQL `enablePullRequestAutoMerge` with the configured method, GitLab `PUT /projects/:id/merge_requests/:iid/merge` with `merge_when_pipeline_succeeds=true` (and `squash` for that method). The adapter checks both switches again from a fresh pipeline snapshot just before it asks. The provider merges only when its branch protection is satisfied: required status checks pass and, if the repository still requires a review, after a person approves. The adapter never bypasses protection, and its provider token gets no bypass rights. For fully automatic merges the operator removes the required-review rule for the default branch (or for agent branches through a ruleset) and keeps required status checks. The provider token then needs pull request write and contents write (GitHub) or Developer with merge rights (GitLab); with `manual` it keeps pull request write only.

**Reporting.** The run records a run-level event (no stage) "Auto-merge (<method>) enabled" with the method, or the provider's refusal (redacted) as an event while the run still succeeds: the pull request is open either way and the refusal says why it will not merge on its own. The existing Git integration reports the merge, and the `git.pull_request` merged trigger moves the issue as for any merge.

**Turning it off.** Setting the profile back to `manual` stops new enablements; pull requests already set to auto-merge stay set at the provider, where a person disables it (INSTALL says so).

## Alternatives

- **The adapter merges by itself once checks pass**: duplicates the provider's protection logic and needs bypass-free polling; the provider's auto-merge already does it.
- **Auto-merge without a plan approval**: no person would see what the agent was asked to do before code lands.
- **Schoty merges**: the platform would hold merge credentials for every repository; docs/08 keeps them off the server.

## Consequences

- With both switches on and no required review, code that a person approved as a plan, and that passes CI, lands without anyone reading the diff. The approval screen for plans on an auto-merge profile says so.
- Branch protection remains the real gate; Schoty's settings only decide whether auto-merge is requested.
- Contract changes: `mergePolicy` on agent profiles and on approvals and the pipeline snapshot (OpenAPI, migration 00056; admin setting on the web, where profiles are managed; the plan approval's warning on web and iOS), adapter config and provider calls, docs/08 wording ("by default" stays true), INSTALL. Tests: both switches on with an approved plan enables auto-merge against the fake GitHub and GitLab APIs; either switch off, or no plan approval, leaves the pull request alone; a provider refusal is reported and the run still succeeds.
