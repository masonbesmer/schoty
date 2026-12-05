# ADR 0071 — Accessibility support scope

- Status — Accepted
- Date — 2026-12-06

## Context

M18 (docs/11) and ADR 0024 asked for a manual pass with assistive screen-reading software on the web and on iOS. It was never run: it was waived at G5 (2026-12-02), carried as runbook step 2 in docs/evidence/v0.9/operator-steps.md, and waived post-1.0 at the v1.0 sign-off (docs/evidence/v1.0/operator-signoff.md item 4.2). The spec, ADRs, roadmap, gate matrices, STATUS and HANDOFF still named it as an open item or a goal.

On 2026-12-06 the operator decided, relayed by the orchestrator session: "delete all references to [assistive screen-reading software]. I am never officially supporting them." (bracketed words substituted here; the verbatim quote is in docs/24-v1.0.1.md, task V101-2.)

## Decision

Schoty does not officially support assistive screen-reading software on any client. The spec and evidence no longer name such software or require a pass with it.

Supported, and still required by the acceptance criteria:

- Web: WCAG 2.2 AA rules checked by axe on the main screens in both themes, keyboard operation (command palette, keyboard drag alternative, splitters, focus trap and restoration in dialogs), accessible names and labels on controls, live-region status messages, color plus icon or text, 200% text without horizontal scrolling, responsive touch targets (docs/06, ADR 0024).
- iOS: `performAccessibilityAudit()` in UI tests, accessibility labels and identifiers, the board's accessibility move actions, large Dynamic Type, keyboard, and the Duo layouts (docs/07, ADR 0003, ADR 0026).

These attributes stay in code unchanged: UI tests, keyboard use and Voice Control rely on them.

Removed:

- Runbook step 2 (docs/evidence/v0.9/operator-steps.md). The step number stays as a "Removed" stub, so references to steps 3–14 stay valid.
- The live part of M18. M18 is met by the automated checks above; its gate-matrix rows and sign-off item 4.2 point here.
- The ADR 0024 waiver of the manual pass, which no longer has anything to waive.

## Consequences

- No release gate, runbook step or roadmap item asks for a pass with assistive screen-reading software. A report from a user of such software is handled like any other bug report, without a support commitment.
- The grep of gate K02 (docs/24-v1.0.1.md) finds matches only in the release reports of shipped versions (`docs/evidence/*/release-report.md`, G5 through v1.0) and in the v1.0.1 plan (docs/24-v1.0.1.md), which record history and the decision.
- Removing or weakening an accessibility attribute in code is still a regression: the UI tests, the axe checks and keyboard use depend on them.
