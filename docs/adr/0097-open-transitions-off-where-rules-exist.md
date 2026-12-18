# ADR 0097 — Open transitions are off where rules exist

- Status — Accepted 2026-12-18 (operator review); §6 amended by ADR 0114: project moves into a closed workflow follow its rules
- Date — 2026-12-14
- Amends — ADR 0093 (open transitions: the default and the Settings checkbox)

## Context

ADR 0093 made `workflows.open_transitions` default to true, for new workflows and (migration 00064) for every existing one, and kept each defined transition's rules for its own from→to pair. The QA run of 2026-12-14 (A07-1, confirmed in C01; the same root cause through automation as A10-3 and through MCP as A11-9) showed what that means for a workflow with rules: an approval on To do → In progress does not stop an issue reaching In progress from Backlog, or from To do in two moves through Backlog; a required field on In progress → Done is walked around through To do; a role condition likewise. Bulk edit, automation "transition" actions, the MCP `transition_issue` tool and the web status picker all behave this way, exactly as ADR 0093 §2 specifies. An owner who adds an approval to Start reasonably expects nothing reaches In progress without one; AGENTS.md says "never bypass workflow validation", ADR 0055 that "no path may bypass" the rules.

The owner decided the fix on 2026-12-14: "Off where rules exist" — keep ADR 0093's per-pair rule, and "new workflows with rules default to off, and Settings warns when both are on". The alternatives (rules guarding every route into a status, or refusing to save the combination) were not chosen.

## Decision

1. **Where rules live.** A workflow version "has rules" when a transition of its definition has a `condition` or a `validator`. Required transition fields (`field-required`), field values, roles, approvals, child, blocker, relation and Git rules are all rule kinds inside those two (ADR 0055); there is nothing else on a transition that restricts it. A draft is not in force.
2. **Existing workflows.** Migration `00067_open_transitions_off_with_rules` turns `open_transitions` off (and bumps the revision, so an open editor reloads) for every open workflow whose latest published version, or a version a project type is bound to, has rules. Workflows with rules only in a draft or in an old unbound version, rule-free workflows and closed ones are unchanged. Down changes nothing: which workflows were open before is not recorded, and reopening all of them would undo the guard.
3. **Creating.** `POST /workflows` stores `open_transitions = false` when the definition it is created with has rules; a rule-free one (the web's starter) starts open as in ADR 0093.
4. **Publishing.** Publishing a draft that has rules turns open transitions off when the workflow is open and its previous latest version had none (or there was none): the version that brings the first rules closes the workflow, in the publication's transaction. The audit log gets `workflow.settings_updated` with details `{"openTransitions": false, "reason": "rules_published"}` besides `workflow.published`; the response's `openTransitions` is false. When the previous version already had rules, an open workflow is the owner's explicit choice (made after the warning below) and publishing keeps it. Publishing is not refused: refusing would make the owner untick a box before every first publication, and turning the setting off is the safe outcome either way.
5. **Opting in.** `PUT /workflows/{id}/settings` still accepts `openTransitions: true` for a workflow with rules: the owner may want Huly-style free moves with a guarded edge. Settings › Workflows then shows a warning beside the checkbox whenever open transitions are on and the latest published version has rules: a rule guards only its own from→to move, and an issue can reach the same status from or through another status without meeting it. A draft that adds rules to an open, rule-free workflow says that publishing it turns open transitions off; after a publication that did so, the page says it happened.
6. **Behaviour otherwise as ADR 0093.** Direct moves, the per-pair rule, bulk edit, automation "transition" actions, MCP `transition_issue`, board moves and CSV import follow ADR 0093 §2–3 with whatever the setting is.
7. **Built-in workflow.** Unchanged: a type with no bound workflow uses the rule-free built-in workflow with open transitions, which cannot be restricted. Settings › Workflows and a project's type workflow selector now say so and name the route to restrict moves (publish a workflow, bind it, turn off its open transitions).

## Consequences

- After the upgrade, workflows that had rules and were open (all of them, since 00064) are closed: only defined transitions move their issues again, as before ADR 0093. Owners who want free moves with guarded edges turn the setting on again, with the warning in view.
- No API contract change: `Workflow.openTransitions` already exists; create and publish set it as above. iOS reads it unchanged (docs/IOS-DEBT.md, the ADR 0093 entry, still applies).
- The warning reads the latest published version; a binding to an older version with rules (possible over the API) is covered by the migration and by the per-pair rule, not by the warning.
- e2e specs that create a workflow with rules and expect direct moves must turn open transitions on first; specs that publish rules see the workflow closed.
