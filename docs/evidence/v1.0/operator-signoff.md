# v1.0 operator sign-off list

Gate J07 of docs/23-v1.0.md (task V10-6). Every item below needs the operator: a decision, an account, hardware, a repository setting or an authorization the agent does not have. **None is done or signed by the agent.** Each item is **pending operator sign-off** until the operator records, in this file or in docs/STATUS.md, "signed", "overruled" (with the fix wanted), "run" (with the result) or "waived" (in writing, with the reason). v1.0.0 is merged into `main` and tagged only after every item above the last one is signed, run or waived (docs/19 v1.0, docs/23).

Release branch: `release/1.0.0`, release command list run once on `e3e36f7` (release candidate 2) (docs/evidence/v1.0/release-report.md, docs/evidence/v1.0/gate-matrix.md).

## 1. ADR 0065 accepted security findings (FS-1 fixed, ADR 0069)

Step for each row: read the row in `docs/adr/0065-v0.9-accepted-security-findings.md` and the finding in `docs/evidence/v0.9/security-review.md`, then sign it (accept the risk and mitigation as written) or overrule it (it becomes a fix before v1.0.0).

| Item | Finding | Severity | Status |
|---|---|---|---|
| 1.1 | ID-3 OIDC linking starts from a GET (cross-site start; needs IdP login CSRF within the recent-authentication window) | low (unconfirmed) | pending operator sign-off |
| 1.2 | ID-6 owner-assisted password reset keeps passkeys | low | pending operator sign-off |
| 1.3 | ID-7 rate-limiter map scan under lock beyond 50k keys; IPv6 limited per address | info | pending operator sign-off |
| 1.4 | ID-8 instance admin reset can take over an account without TOTP (documented in INSTALL) | info | pending operator sign-off |
| 1.5 | FS-6 Compose publishes the app on all interfaces, no `cap_drop`/`no-new-privileges`, backups unencrypted by default | info | pending operator sign-off |
| 1.6 | OB-3 GitHub delivery IDs are unsigned | info | pending operator sign-off |
| 1.7 | OB-4 private-host allowlists are instance-wide (documented in INSTALL) | info | pending operator sign-off |
| 1.8 | OB-5 AI key bound to the provider origin, not the full URL | info | pending operator sign-off |
| 1.9 | OB-6 SMTP and S3 clients ignore `SCHOTY_GIT_CA_FILE`; S3 honours proxy variables | info | pending operator sign-off |
| 1.10 | OB-8 plugin endpoints may name the instance itself | info | pending operator sign-off |

FS-1 was overruled by the operator ("Fix FS-1", 2026-12-05) and is fixed (ADR 0069; commits 4f0b305, b33e7b2, 3652b28, 2ff2dee; gate J01). It needs no further sign-off.

## 2. ADR 0066 lost-passkey recovery gap

| Item | Step | Status |
|---|---|---|
| 2.1 | Read `docs/adr/0066-two-factor-sign-in-and-password-work-limits.md` (the paragraph on a person whose only factor is a lost passkey). Sign the interim procedure (the operator deletes that person's `passkey_credentials` rows, after which the next factor they enroll is their first) or overrule it (a reset that removes passkeys, ID-6, before v1.0.0). | pending operator sign-off |

## 3. Name and license

| Item | Step | Status |
|---|---|---|
| 3.1 | ADR 0067 (keep "Schoty"): review `docs/adr/0067-public-name.md` and `docs/evidence/v1.0/name-check.md`; sign or choose another name. | pending operator sign-off |
| 3.2 | ADR 0068 (keep Apache-2.0): review `docs/adr/0068-license.md`, `NOTICE` and the inventory from `make licenses`; confirm the license. | pending operator sign-off |
| 3.3 | Trademark search: USPTO and EUIPO, exact and close marks, classes 9 and 42; record the result in `docs/evidence/v1.0/name-check.md`. | pending operator sign-off |
| 3.4 | Domain purchase (optional): buy a domain if wanted; until then the support URL is the repository's `docs/SUPPORT.md` (ADR 0067). | pending operator sign-off |

## 4. Operator runbook (docs/evidence/v0.9/operator-steps.md)

Step: run each step as written in [docs/evidence/v0.9/operator-steps.md](../v0.9/operator-steps.md) on the v1.0 build and record the result, or waive it in writing with the reason. Gates stay "blocked (live: step n)" in docs/evidence/v1.0/gate-matrix.md until then.

| Item | Runbook step | Gates | Status |
|---|---|---|---|
| 4.1 | 1 Allow the release-gate workflow (`pull_request_target` Actions policy) | process (AGENTS.md "Branches") | pending operator sign-off |
| 4.2 | 2 Screen-reader pass (VoiceOver iOS, VoiceOver/NVDA web) | M18 (ADR 0024 waiver) | pending operator sign-off |
| 4.3 | 3 Live issue-to-PR | C07 | pending operator sign-off |
| 4.4 | 4 Live GitLab | B01 | pending operator sign-off |
| 4.5 | 5 Plugin on a public HTTPS host | E03, E04 | pending operator sign-off |
| 4.6 | 6 Real APNs, device push, widgets and Live Activities | D04, D05 | pending operator sign-off |
| 4.7 | 7 Pi-class hardware | M17 (G5 waiver) | pending operator sign-off |
| 4.8 | 8 iOS 26 runtime | M14 (G5 waiver) | pending operator sign-off |
| 4.9 | 9 iPhone Mirroring and window resizing | M15 (G5 waiver) | pending operator sign-off |
| 4.10 | 10 Disaster-recovery repeat with an encrypted off-site archive | M16, H06 | pending operator sign-off |
| 4.11 | 11 M20 from a second machine on the LAN | M20 | pending operator sign-off |
| 4.12 | 12 Linear CSV preset | F04 (note) | pending operator sign-off |
| 4.13 | 13 GitHub Enterprise Server | M13 (G5 waiver) | pending operator sign-off |
| 4.14 | 14 Live GitHub | M13 | pending operator sign-off |

## 5. Repository settings

| Item | Step | Status |
|---|---|---|
| 5.1 | Enable GitHub private vulnerability reporting: repository **Settings › Code security › Private vulnerability reporting › Enable**, so the **Security › Report a vulnerability** path in `SECURITY.md` works. | pending operator sign-off |
| 5.2 | Release-gate Actions policy: runbook step 1 (item 4.1); until done each release report runs `sh .github/release-gate.sh` locally. | pending operator sign-off |

## 6. App Store (docs/APP-STORE.md)

App Store status: **pending operator submission**. No approval is claimed; only an actual approval may be reported as approved (docs/10).

| Item | Step (docs/APP-STORE.md section) | Status |
|---|---|---|
| 6.1 | Apple Developer Program account (team ID for `DEVELOPMENT_TEAM`). | pending operator sign-off |
| 6.2 | App IDs (app with Push Notifications and App Groups; widgets with App Groups), App Group `group.<prefix>.schoty`, APNs auth key ("Identifiers and capabilities"). | pending operator sign-off |
| 6.3 | Signed archive and export: `Signing.local.xcconfig` and `ExportOptions.plist` from the examples, `xcodebuild archive … -allowProvisioningUpdates`, `-exportArchive`, upload ("Signed archive and submission", steps 2–3). | pending operator sign-off |
| 6.4 | App Store Connect record: new app with the bundle ID, SKU, name, primary language; listing, age rating, app privacy answers, export compliance ("Listing", "Age rating", "App privacy", "Export compliance"). | pending operator sign-off |
| 6.5 | Review server and review account: public HTTPS instance on the release with a trusted certificate, seeded demo organization, reviewer account without two-factor; fill in the review notes ("App Review account and notes"). Decide the guideline 1.2 answer (no in-app report/block) as suggested there. | pending operator sign-off |
| 6.6 | iPhone Duo screenshots (outer 1398 × 2034, inner 2007 × 2853), required from April 2027 for builds with the iOS 27.1 SDK or later: posture set in the Simulator between runs of `make app-store-screenshots` ("Screenshots"). 6.3" and 6.9" are in `docs/evidence/v1.0/app-store/`. | pending operator sign-off |
| 6.7 | TestFlight check on a device against the review instance, then submission for review; record build number, date and result in docs/STATUS.md ("Signed archive and submission", steps 4–5). | pending operator sign-off |

## 7. Image signing and publishing (CL-7)

| Item | Step | Status |
|---|---|---|
| 7.1 | Decide where release images are published (registry and name) and authorize publishing; choose the signing method and key (for example cosign keyless through GitHub OIDC or a key the operator holds). Images are built by `make image-oci` (amd64 and arm64, SBOM, provenance, `SHA256SUMS`) but not signed or published (CL-7, docs/evidence/v0.9/security-review.md). | pending operator sign-off |

## 8. Merge and tag (last)

| Item | Step | Status |
|---|---|---|
| 8.1 | After items 1–7 are signed, run or waived in writing: the lead pushes `release/1.0.0`, opens the pull request into `main` with CI green (release-gate per item 4.1), merges it, and creates the signed tag `v1.0.0` on the merge commit. | pending operator sign-off |
