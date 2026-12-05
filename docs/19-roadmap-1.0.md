# Roadmap to 1.0

docs/10 "Later releases" lists committed scope through v0.6 and then v1.0. This file splits the remaining committed scope (docs/00 scope ledger, docs/05, docs/07, docs/09), the open follow-ups of the v0.1–v0.6 release reports and the v1.0 items of docs/10 across v0.7, v0.8, v0.9 and v1.0, in dependency order. It adds no feature beyond docs/00. Each release still needs its own plan file (tasks with IDs, dependencies, evidence, acceptance gates) before implementation, in the shape of docs/18-v0.6.md: v0.7 is docs/20-v0.7.md; v0.8, v0.9 and v1.0 take the next numbers (docs/21, docs/22, docs/23). Written 2026-12-04 from `develop` at `19a9e09` (v0.6.0).

## Audit: committed scope not yet delivered

| Source | Item | Delivered so far | Release |
|---|---|---|---|
| docs/00 Workflows (L), docs/05 | Approval-driven and integration-derived transition conditions ("when corresponding features ship": approvals shipped in v0.4, Git links in v0.1/v0.3) | Conditions: and/or/not, role, field, children, relation only | v0.7 |
| docs/00 Collaboration (L) | Configurable notification rules | Per-kind preferences only (v0.2 deferred rules beyond them) | v0.7 |
| docs/00 Auth (L) | Additional account policy options | Instance-wide auth only; no organization policy | v0.7 |
| docs/00 Hosting (L), docs/09 | Extended import/export formats, later import adapters | JSON archive and Markdown (v0.2 deferred CSV, Jira, Linear) | v0.7 |
| docs/05 Views | Grouping by a compatible custom field | Grouping none/status/assignee/priority/project/label | v0.7 |
| docs/00 Appearance (L) | Additional theme customization | Light/dark and board backgrounds | v0.7 |
| G5 report, v0.2 report | Web assignee, label and person-field pickers; organization role refresh without reload; iOS member and label pickers; iOS comment authors shown as You/Member | Open | v0.7 |
| v0.5/v0.6 reports | iOS sign-in UI test flake "workspace did not open" | Diagnosed, not fixed | v0.7 |
| docs/00 Issues (L) | Checklist refinements; cross-project references expanded UX | Checklist nodes in rich text; relations with redaction | v0.8 |
| docs/07 | App Intents for safe actions | Widgets only (v0.5 excluded more) | v0.8 |
| docs/00 Appearance (L), v0.5 plan | Custom board backgrounds beyond presets (uploaded image) | Presets | v0.8 |
| docs/09, G5/v0.2 reports | Tested upgrades from every released version, refuse unsupported jumps, rollback via pre-upgrade restore, `v0.1.0` (Atlas) installs | Upgrade tested from the previous tag only; Atlas installs need a manual rename | v0.8 |
| docs/09 | Manual disaster-recovery exercise, measured RTO, restore on a second architecture | Automated clean-instance restore only | v0.8 |
| docs/10 v1.0 | Support docs and compatibility policy | INSTALL only | v0.8 |
| docs/09 | SBOM, tagged releases with checksums | Dependency scan only | v0.8 (build), v1.0 (publish, operator) |
| docs/11 | Full scope acceptance: M01–M20 rerun, A01–A09, B, C, D, E gates of v0.2–v0.6 and the v0.7/v0.8 gates on one release candidate | Each release ran its own gates | v0.9 |
| docs/11 M18, ADR 0024, v0.6 report | Screen-reader pass (VoiceOver on iOS, a desktop screen reader on web) | Waived at G5; axe and `performAccessibilityAudit()` only | v0.9 (needs the operator) |
| v0.8 web review (pre-existing) | Saving a document while a referenced issue is unreadable to the editor replaces that reference with the text "Unavailable reference" (server rewrite on read is saved back); keep unreadable references on write | Unchanged since the MVP | v0.9 (fix) |
| v0.6–v0.8 release PRs | The `release-gate` workflow (`pull_request_target`) ends in `startup_failure` with no job on every release pull request since v0.6; the gate script was run locally instead (exit 0 for v0.8). Find the cause (repository or account Actions setting for `pull_request_target`, or the workflow) and make it a required check | Not running in CI. Cause (v0.9, 2026-12-05): GitHub restricts `pull_request_target` on public repositories by default; the run annotation asks for an Actions policy. Allowing it is a repository setting for the operator (docs/evidence/v0.9/operator-steps.md) | v0.9 (diagnosed; operator setting) |
| v0.8 DR exercise | Operator repeat of the disaster-recovery exercise on their own hardware with an encrypted, off-site archive | Agent-run drill on the recorded Mac, RTO 13 s (docs/evidence/v0.8/dr-exercise.md) | v0.9 (operator) |
| docs/11 M20, G5 report | LAN event latency measurement; 10 concurrent users on the recorded host | p95 CRUD/search measured; event latency not | v0.9 |
| docs/10 v1.0, docs/11 M19 | Independent full-product security review with fixes | Per-release reviews of new surfaces only | v0.9 |
| v0.4 report (C07) | Live issue-to-PR demonstration through one external adapter with human merge gate | Not run (needs an operator-chosen repository and approval) | v0.9 (operator) |
| v0.3 report (B01) | Live GitLab evidence | Fake GitLab only | v0.9 (operator) |
| v0.6 report | A plugin on a public HTTPS host | Private Compose network only | v0.9 (operator) |
| v0.5 report (D04/D05) | Real APNs delivery; push, Live Activity and widgets on a real device | Fake APNs and simulator | v0.9 (operator credentials) |
| G5 report | Pi-class hardware, iPhone Mirroring/resizing, iOS 26 runtime run, GitHub Enterprise Server | Waived or blocked | v0.9 (operator; waivers may stand) |
| docs/10 v1.0, docs/12 | Public brand and license: final name/trademark/domain check, NOTICE, third-party licenses, SECURITY and CONTRIBUTING | Apache-2.0 LICENSE, temporary codename | v1.0 |
| docs/10 v1.0, docs/07 | App Store release with actual approval: unique name/bundle, privacy disclosures, support URL, review account | Development-signed builds | v1.0 (operator submits) |

Not committed and not planned: the hosted APNs relay (docs/12: optional, funding, abuse, privacy and domain ownership unresolved; direct APNs with the operator's own key stays the supported path unless the operator decides otherwise), plugin marketplaces, public boards on iOS, public comments.

## Releases

### v0.7 — remaining committed features and carried follow-ups
Plan: docs/20-v0.7.md. Workflow conditions from Git links and issue approvals; notification rules (project levels, issue watching); organization two-factor policy; CSV import with Jira/Linear presets and CSV export; grouping by custom field; accent colour; web and iOS pickers, author names, live role refresh; fix the iOS sign-in flake. Gates: full regression (`make verify`, `make test-e2e`, `make test-ios-product`, `make test-plugin`), upgrade from v0.6.0, independent security review of the new surfaces.

### v0.8 — last features, upgrades, recovery, support and compatibility
Depends on v0.7. Features (the last before the freeze): checklist progress on cards, lists and iOS rows; cross-project issue-key references resolved with permission checks (readable key → title and status, otherwise a neutral chip) and a "Referenced by" list; App Intents for safe actions (open My work, open an issue by key, create an issue with a confirmation); uploaded board background images (attachment-backed, same storage limits and authorization). Operations: `make test-upgrade` from every released tag (v0.2.0 … v0.7.0) in one matrix, plus a documented and tested path for Atlas-named `v0.1.0` installs (a one-time rename command or migration, decided by ADR); startup refuses an unsupported jump with a clear message; rollback drill (failed upgrade → restore the pre-upgrade backup with the previous image); a manual disaster-recovery exercise written up with measured RTO; restore of an ARM64-made backup on AMD64 and back; SBOM generated in CI for images. Docs: `docs/SUPPORT.md` (how to report issues, what to include, diagnostics without secrets), `docs/COMPATIBILITY.md` (supported upgrade paths, API versioning and deprecation, export format versions, iOS/server version skew, PostgreSQL major, browsers, architectures). Gates: v0.7 regression, upgrade matrix, rollback and DR evidence. Plan: docs/21-v0.8.md (gates H01–H08). Note (v0.8 plan): no `v0.2.0` tag exists (v0.2 was never tagged); the matrix uses the v0.2 release-report commit `852bc16` in its place, alongside v0.1.0 (Atlas, via `migrate-atlas`) and v0.3.0 … v0.7.0.

### v0.9 — release candidate
Depends on v0.8. Feature freeze: only fixes. One release candidate build runs every gate of docs/11 (M01–M20) and of docs/14–docs/18, docs/20 and docs/21, with a table of pass/fail/blocked per gate; LAN event latency and 10 concurrent users measured (M20); an independent full-product security review (not only new surfaces: authorization matrix, tenancy, tokens, uploads, SSRF, webhooks, public boards, plugins, agents, backups, iOS bridge and Keychain), every finding fixed or explicitly accepted by the operator with an ADR. Operator-dependent checks are prepared as runnable steps and done if the operator provides access, otherwise recorded as blocked with the exact step: screen-reader pass, live issue-to-PR, live GitLab, a plugin on a public HTTPS host, real APNs and device push/widgets/Live Activities, Pi-class hardware, iOS 26 runtime. Gate: no open critical/high finding; every M gate pass or operator-waived in writing. Plan: docs/22-v0.9.md (gates I01–I06).

Outcome (v0.9.0, 2026-12-05; docs/evidence/v0.9/release-report.md): release candidate `3b1e1df` passed every release command; 79 gates, no fail, 14 pass on the automated part with the live part blocked on an operator step (docs/evidence/v0.9/gate-matrix.md); M20 met over the LAN address; full review 0 critical, 0 high, 4 medium, 14 low, 15 info, accepted ones in ADR 0065. Done in v0.9 and closed above: unreadable references kept on save (ADR 0064), M20 LAN latency, the full-product review, the release-gate diagnosis. Still open and moved to v1.0 (operator): sign or overrule every ADR 0065 finding (FS-1 medium; ID-3, ID-6 low; info items) and the ADR 0066 lost-passkey recovery gap; run or waive in writing each step of docs/evidence/v0.9/operator-steps.md (1 release-gate Actions policy, 2 screen readers, 3 live issue-to-PR, 4 live GitLab, 5 public plugin host, 6 APNs and device, 7 Pi-class, 8 iOS 26, 9 Mirroring, 10 encrypted off-site DR, 11 second-machine M20, 12 Linear CSV, 13 GHES, 14 live GitHub); image signing with publishing (CL-7).

### v1.0 — public release
Depends on v0.9. Final name, trademark and domain check (docs/12) and the rename if needed; NOTICE and third-party license inventory; SECURITY.md, CONTRIBUTING.md and the code of conduct; versions set (server, web, `MARKETING_VERSION`); App Store submission readiness (bundle IDs, privacy manifest and disclosures, support URL, review account and instructions, screenshots, signed archive) — the operator submits and the release records actual approval, or v1.0 ships with App Store recorded as pending only if the operator revises docs/10 in writing; final acceptance rerun on the v1.0 build. Before v1.0 ships: the operator decisions listed under the v0.9 outcome (ADR 0065 and 0066 sign-off, operator steps run or waived in writing, the release-gate policy). Publishing images or packages and the App Store submission need the operator's authorization.

## Rules for the sessions that follow
- Start each release by writing its plan file from this roadmap; move an item between releases only with a note here saying why, keeping dependencies (features before v0.9's freeze; v0.9 before v1.0).
- Release process as for v0.4–v0.7: branch per task off `develop`, ADRs for schema/security/contract changes, STATUS after each task, independent reviewers per task and a separate security reviewer before release, `make verify`, `make test-e2e`, `make test-ios-product`, `make test-plugin`, upgrade test from the previous tag, release report in `docs/evidence/vX.Y/`.
- Operator-dependent items are never marked passed without the run; record the exact blocker and the step that would run it.
