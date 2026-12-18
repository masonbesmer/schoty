# Remaining decisions, assumptions and evidence

Three user requirements rounds are consolidated in 00-product. The following decisions were not explicitly specified and are proposed defaults, not additional user approvals. Record actual choice in ADR before implementation. None requires another broad questionnaire.

| Decision | Proposed default | When / risk |
|---|---|---|
| Name/license | Schoty temporary codename; Apache-2.0, final unique name/trademark/domain check before release | Before public repo/app registration; not a cleared name. Checked 2026-12-05: name kept (ADR 0067), Apache-2.0 kept (ADR 0068), both pending operator review |
| Repo/Apple signing | Operator chooses GitHub owner/repo, Apple team and bundle ID; no credentials in repo | Before push/sign; not needed to start local code |
| Admin access | Org owner/admin can see private org projects; instance admin not implicit content member | Before schema/auth; user may prefer stricter org admins |
| Parent graph | Parent/child same project; explicit subtree move/reparent, blocking cycles rejected | Before issue schema; cross-project relationships still supported |
| Field types | Text/number/bool/date/datetime/select/user/URL, no formula | Before field API; approval validator later |
| Multi-value group drag | Add target label/assignee, only explicit remove origin | Before board UX |
| Project key rename | Reserve aliases and prior prefixes, never reuse | Before key schema |
| LAN TLS | Trusted hostname/cert and explicit base URL; no raw HTTP production passkeys | Phase 0 auth POC; requires admin network setup |
| Rich text | Versioned ProseMirror JSON, bundled local WebView in native; lossy Markdown export documented | Phase 0 editor proof. ADR 0117 (2026-12-15): the editor saves no pasted content the server refuses, refusals say why, the server stores canonical form |
| Database policy | Composite FK + explicit policy; prefer RLS if pool/transaction POC succeeds | Phase 0 security ADR |
| Queue and rank | Evaluate River and fractional keys; pin compatible version/license | Phase 0 POC |
| Resource/perf targets | 1 GB minimum target, 2 GB recommended; 10k issue fixture and 10 concurrent users | Measure, not guaranteed |
| Backup | Maintenance barrier during snapshot, optional encryption, 25 MiB/file, 2 GiB/org, daily backups, retention defaults in operations | Decided in ADR 0029: snapshot without write pause, age recipients, master key kept separately. ADR 0030: admin schedule/retention in the database, run history, one-minute scheduler tick |
| MVP boundaries | Include basic GitHub CI status, core saved views and export; defer full agent, automation, public boards, calendar/Gantt, widgets/push, App Store approval | User may reprioritize; do not silently reinterpret. Export foundation: ADR 0031 (NDJSON, no import yet, no Markdown) |
| APNs relay | Optional project-operated service later; funding/abuse/privacy and domain ownership unresolved | Before public push rollout; no relay now |
| Agent protocol | Versioned DAG interpreted externally; prove one external adapter; no hard external spend/merge guarantees | Before AI phase; external harness compliance required |
| GitHub private hosts | GitHub App per instance and PAT fallback, verify GHES compatibility; provider account needed | Phase 0/MVP integration; no real credentials available here |
| App Store | Distribution goal, not confirmed approval; future review policies checked at submission | Before stable release |
| Project move into a closed workflow | Keep the status only where the destination workflow's rules would let the mover reach it from the initial status, else 422 `move_status_unreachable` naming the rules; audit both projects and keys | Decided in ADR 0114 (2026-12-15, QA A07-1, A07-2, A07-3, A13-1) |
| Board hides released closed issues | ADR 0119 (amends ADR 0112): optional `hideReleased` board display option and `issues/query` parameter; age choices from 1 day; explicit `hideClosedAfterDays` outside 1–365 is 422 `invalid_hide_closed_after_days` | Proposed 2026-12-15 (QA A17-7, A06-2); pending operator review |
| Closed workflow statuses on binding and same-version moves | ADR 0121 (amends ADR 0114, 0017): a project manager's binding to a closed workflow keeps only statuses they could reach under it, else 409 `binding_status_unreachable`; a same-version move walks the destination's rules with approvals counted as given; `failedRules` names blocking rules further back; bindings audited with what was bound | Proposed 2026-12-15 (QA A07-1, A07-2, A07-3, A04-1); pending operator review |
| Custom field names and approval offers | ADR 0122 (amends ADR 0015, 0113): field names unique per workspace in any letter case (409 `field_name_taken`, migration 00086 renames duplicates); inactive fields read-only with Clear; Approve offered only where `approvalsNeeded`; the Approvals page says own approvals do not count | Proposed 2026-12-15 (QA A07b-1, A07b-2, A07b-5, A07b-6); pending operator review |
| Workspace archive import ids and placeholders | ADR 0123 (amends ADR 0038, ADR 0116 §2): new ids keep the archive's id order (relates links import at any depth); a row still waiting for its parent when its table ends is refused with ADR 0116's wording; a service identity's disabled placeholder is reused on a second import; archives of another schema version stay refused (INSTALL corrected) | Proposed 2026-12-15 (QA A12-1, A12-2, A12-3, A16-1, A16-2, A17-2); pending operator review |
| Pasted colours, spans and size limits | ADR 0125 (amends ADR 0117, 0085): pasted rgb()/named colours saved as #rrggbb, pasted spans over 100 read as 1, a paste over the server's depth (64), node (10,000) or size (1 MB) limit is not applied and says why; the server's `invalid_document` message names the limit | Proposed 2026-12-15 (QA A05-21, A05-22, A05-23); pending operator review |
| Invisible passwords and session wording | ADR 0127 (amends ADRs 0120, 0008, 0102): a password of only white space or invisible characters is blank; 12–256 counts code points; Account warns and reports only for the first factor; revoke-others counts listed sessions; blank passkey names refused; migration 00092 names pre-upgrade second steps from the audit trail | Proposed 2026-12-15 (QA A01-13, A01-14, A01-15, A02-12–A02-16, A13-1); pending operator review |
| CSV round trip and the formula guard | ADR 0129 (amends ADR 0118, 0105, 0058, 0091): the importer drops the guard's `'`, the export keeps it; links export as `text (address)`, mentions and references stay text; row errors name their value; recurring "Next:" names the rule's zone; workspace labels by default for administrators; Issues page points to Export CSV on a saved view | Proposed 2026-12-15 (QA A08-1–A08-6, A15-19, A17-3, A17-4); pending operator review |
| Automation webhook retries | ADR 0131 (amends ADR 0043): a webhook step is sent and retried only by the River job that claimed it (`automation_steps.job_id`, migration 00096); finished runs mark waiting steps `canceled`; only 429, 5xx and transport errors are retried, other answers fail the step at once; `X-Schoty-Delivery` is derived from run and node, not the body | Proposed 2026-12-15 (QA A10-1, A10-2, A10-3); pending operator review |
| Agent adapter release archives | ADR 0132 (amends ADR 0048, 0079): `release-agent.yml` attaches `schoty-agent` archives for Linux and macOS (amd64, arm64) with the runner templates to each published vX.Y.Z release, `SHA256SUMS` cosign-signed and each archive attested; nightly prereleases get unsigned archives; `schoty-agent version`; nightly's IPA job runs only with the `ipa` input or `NIGHTLY_IPA=true` | Proposed 2026-12-16 (operator: package the self-hosted wrapper, skip the nightly IPA); pending operator review |
| Host-side password reset | ADR 0134 (amends docs/03 recovery policy): `schoty admin reset-password <email>` on the host issues a one-time reset token, signs the account out at once and audits `password.reset_issued` via `host_cli`; the token is printed apart from the `/reset` address | Accepted 2026-12-17 (operator, QA A01-7) |

## Critical proofs of concept (do not treat as done)
1. Shared OpenAPI schema generates and compiles Go/TypeScript/Swift without manual fixes; 3.1 subset documented or ADR for 3.0.3.
2. Native system-browser authentication across self-hosted trusted domains, passkeys, OIDC, PKCE, LAN trust and callback; do not promise universal raw-IP passkeys.
3. iOS 26 deployment + installed Xcode 27.1 or newer SDK and real Duo arrangements; use actual SDK symbols/availability, record fallback if posture is inaccessible.
4. Tiptap native embedded editor roundtrip and secure bridge, including fold and keyboard behavior.
5. Tenant isolation and concurrent graph/workflow transitions, durable events, ranking and jobs.
6. GitHub App/polling/webhook test using authorized repository, private host support; no write scopes in MVP.
7. Backup consistency and restore key handling, architecture builds and measured resource target.

## Verified reference material (checked 2026-11-28; implementation still untested)
- Apple, Prepare for iPhone Duo: https://developer.apple.com/iphone-duo/prepare/
- Apple, Designing for iPhone Duo: https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo — arrangement views adapt primary/secondary panes.
- Apple, Prepare your app for iPhone Duo: https://developer.apple.com/videos/play/tech-talks/111461/ — adaptive navigation, Xcode/SDK testing.
- Apple, Strike a pose with adaptive layouts: https://developer.apple.com/videos/play/tech-talks/111463/ — system arrangements in iOS 27.1.
- Apple, ASWebAuthenticationSession: https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession — system-mediated native browser login.
- Apple, Supporting passkeys: https://developer.apple.com/documentation/authenticationservices/supporting-passkeys/ — WKWebView associated domain constraints; use browser login POC.
- Apple, APNs provider token: https://developer.apple.com/documentation/UserNotifications/establishing-a-token-based-connection-to-apns — provider team and bundle association.
- Apple, APNs request: https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns — topics/push types.
- oapi-codegen releases: https://github.com/oapi-codegen/oapi-codegen/releases — initial OpenAPI 3.1 support; verify generator compatibility rather than assume all constructs.
- GitHub, App best practices: https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app — scoped installation tokens and webhooks preferred to polling; polling fallback is a design choice for private installations.
- GitHub, App permissions: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app — validate minimum scopes against required events/actions.

Other libraries are architectural selections, not verified installed tool versions or build results. No final schema SQL, OpenAPI YAML, implementation code, Xcode project or GitHub repo is included; these are explicit development tasks in Phase 0 onward. No actual hardware, signing credentials, repository or server access was provided for this specification.
