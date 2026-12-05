# App Store submission (operator guide)

Status: **pending operator submission.** Everything below that needs no Apple account is prepared in the repository (V10-5, docs/23-v1.0.md); signing, App Store Connect and review are operator steps. Nothing here claims approval. Check Apple's current rules in App Store Connect at submission time (docs/07).

## Identifiers and capabilities

Set `SCHOTY_BUNDLE_ID_PREFIX` and `DEVELOPMENT_TEAM` in `apps/ios/Config/Signing.local.xcconfig` (git-ignored; copy `Signing.local.xcconfig.example`). With the prefix `com.example`:

| Item | Value | Register in the Developer portal |
|---|---|---|
| App bundle ID | `$(SCHOTY_BUNDLE_ID_PREFIX).schoty` → `com.example.schoty` | Explicit App ID with **Push Notifications** and **App Groups** |
| Widget extension | `$(SCHOTY_BUNDLE_ID_PREFIX).schoty.widgets` → `com.example.schoty.widgets` | Explicit App ID with **App Groups** |
| App Group | `group.$(SCHOTY_BUNDLE_ID_PREFIX).schoty` → `group.com.example.schoty` | Create it; assign to both App IDs |
| Push | `aps-environment` = `production` in Release (`Config/Release.xcconfig`) | APNs key for your server: INSTALL, "Push notifications" |

No associated domains, iCloud, Sign in with Apple, HealthKit or other capabilities. Sign-in uses `ASWebAuthenticationSession` with the `schoty://` callback (no registered URL type needed). Versions: `MARKETING_VERSION` 1.0.0, `CURRENT_PROJECT_VERSION` 100 (`apps/ios/project.yml`); raise the build number for every upload.

## Listing

- **Name:** Schoty (ADR 0067). If taken in App Store Connect: "Schoty PM" (the product name stays "Schoty"). Before registering: USPTO/EUIPO search in classes 9 and 42 (ADR 0067).
- **Subtitle (≤30):** Self-hosted project tracking
- **Promotional text:** Your issues, boards and agents on your own Schoty server.
- **Description:** Schoty is the iOS app for Schoty, an open-source, self-hosted project management server. Sign in to your organization's server to work with issues, boards, saved views, schedules and approvals; follow AI agent runs with Live Activities; get push notifications for assignments and mentions; and see your issues and deadlines in widgets. Your data stays on the server you sign in to. Requires a Schoty server (Apache-2.0, github.com/masonbesmer/schoty).
- **Keywords (≤100):** project,issues,tracker,kanban,board,self-hosted,tasks,agile,sprint,open source
- **Category:** Productivity (secondary: Developer Tools, optional).
- **Support URL:** https://github.com/masonbesmer/schoty/blob/main/docs/SUPPORT.md
- **Privacy policy URL:** https://github.com/masonbesmer/schoty/blob/main/docs/PRIVACY.md
- **Copyright:** the operator's legal name and year.

## Age rating

Answer **None/No** to every content question (violence, sexual content, profanity, horror, drugs, alcohol, gambling, contests, medical, mature themes) and **No** to unrestricted web access (the browser opens only the sign-in page of the user's server), advertising, and parental controls. **User-generated content / messaging: Yes** — comments and issues are visible to members of the same organization on the operator's server; there is no public feed. Expected rating: 4+ (or the lowest the questionnaire allows with that answer).

**Review risk, operator decision (guideline 1.2):** the app has no in-app report or block. Content is private to one organization on the operator's server, not public, and the review notes say so. If App Review rejects under 1.2, suggested answer: objectionable content and abusive members are reported to the organization's administrators (the operator's support contact, shown in the listing), who remove the content and remove or disable the member on the server; offer a report-to-administrator action in a later version if review still requires it.

## App privacy ("nutrition label")

Must match `apps/ios/Resources/PrivacyInfo.xcprivacy`. Reasoning: docs/evidence/v1.0/privacy-manifest-scan.md. The app sends data only to the server the user signs in to; the developer receives nothing. Apple's "collect" covers data that leaves the device beyond the request, and the publisher may also run servers (the review instance), so the conservative answer is used:

| Data type | Collected | Linked to user | Tracking | Purpose |
|---|---|---|---|---|
| Contact Info › Email Address | Yes | Yes | No | App Functionality |
| Contact Info › Name | Yes | Yes | No | App Functionality |
| Identifiers › User ID | Yes | Yes | No | App Functionality |
| Identifiers › Device ID (APNs device token if push is turned on; Live Activity push tokens for agent runs the user follows) | Yes | Yes | No | App Functionality |
| User Content › Photos or Videos (chosen attachments) | Yes | Yes | No | App Functionality |
| User Content › Other User Content (issues, comments, files) | Yes | Yes | No | App Functionality |

Everything else: not collected (no location, contacts, health, financial info, browsing/search history sent to the developer, usage data, diagnostics, advertising data). Tracking: **No**.

## Export compliance

`ITSAppUsesNonExemptEncryption` = `NO` in the app's Info.plist, so App Store Connect asks no questions per build. The app uses only encryption provided by iOS: HTTPS (URLSession), the Keychain, `SHA256` from CryptoKit for the PKCE challenge and attachment checksums, and `SecRandomCopyBytes`. No proprietary or non-standard cryptography, no bundled crypto library. If a later version adds such code, revisit the key.

## App Review account and notes (operator provides)

**Review risk (guidelines 2.1 and 4.2):** the app does nothing without a Schoty server, so review is rejected as incomplete or as minimal functionality if the reviewer cannot reach a working, populated server. The steps below are what prevents that. App Review cannot use a LAN or self-signed server. Before submitting, the operator provides:

1. A public HTTPS Schoty instance on the same release, with a publicly trusted certificate (INSTALL, "HTTPS and reverse proxies"), push configured for the app's bundle ID if push is to be reviewed, and the server kept up through review.
2. A demo organization seeded with a few projects, issues on a board, comments, a saved view, a schedule with due dates and an approval, created through the web app (no production data).
3. A reviewer account: a member (not instance administrator) of the demo organization only, with a password and **no** two-factor requirement or passkey-only sign-in, and the organization's two-factor requirement off.

Review notes (fill in the bracketed values):

> Schoty is a client for self-hosted Schoty servers; it has no account of its own. To review: launch the app, enter the server address [https://demo.example.org], tap "Sign in with browser". The system browser opens the server's sign-in page; sign in with [email] / [password], then tap "Allow sign-in" on the consent page to return to the app. The demo organization has sample projects and issues. Push notifications: turn on in Account › Turn on push notifications; assigning an issue to the reviewer from the web app at the same address sends one. Accounts are created by the organization's administrators (invitation), not in the app, so there is no in-app sign-up or account deletion; removing an account in the app signs out and deletes its tokens from the device, and administrators delete accounts on the server. Content is visible only within the organization; administrators remove members and content.

## Screenshots

Taken on simulators against a disposable local server seeded with a fictional demo organization: `make app-store-screenshots` (V10-5; `docs/evidence/v1.0/app-store/README.md`). Per Apple's screenshot specifications (checked 2026-12-05): PNG or JPEG without alpha, 1–10 per size, portrait. Attach the PNGs of `docs/evidence/v1.0/app-store/6.3/` and `6.9/` in App Store Connect (five each: My work, board, issue, approvals, inbox).

| Size group | Pixels (portrait) | Simulator | Required |
|---|---|---|---|
| iPhone with Dynamic Island, medium (6.3") | 1206 × 2622 | iPhone 17 (same size as 17 Pro) | Yes (minimum set) — **done**, `6.3/` |
| iPhone with Dynamic Island, large (6.9") | 1320 × 2868 | iPhone 17 Pro Max | Recommended; otherwise 6.5" is required — **done**, `6.9/` |
| iPhone Duo outer / inner | 1398 × 2034 / 2007 × 2853 | iPhone Duo | Required from April 2027 for builds with the iOS 27.1 SDK or later; this project builds with 27.2 — **pending** (needs the Simulator's posture control between runs) |

iPhone only (`TARGETED_DEVICE_FAMILY` 1): no iPad screenshots.

## Signed archive and submission (operator)

1. In the Developer portal: the App IDs, App Group and APNs key above. In App Store Connect: a new app with the app bundle ID, SKU, name, primary language English (U.S.).
2. `cp apps/ios/Config/Signing.local.xcconfig.example apps/ios/Config/Signing.local.xcconfig`; set the prefix and team. `cp apps/ios/Config/ExportOptions.plist.example apps/ios/Config/ExportOptions.plist` (git-ignored); set `teamID`.
3. Archive and export:
   ```sh
   cd apps/ios
   xcodebuild archive -project Schoty.xcodeproj -scheme Schoty -configuration Release \
     -destination 'generic/platform=iOS' -archivePath build/Schoty.xcarchive -allowProvisioningUpdates
   xcodebuild -exportArchive -archivePath build/Schoty.xcarchive \
     -exportOptionsPlist Config/ExportOptions.plist -exportPath build/export -allowProvisioningUpdates
   ```
   Upload `build/export/Schoty.ipa` with Transporter, or set `destination` to `upload` in the export options to upload directly. Xcode › Product › Archive › Organizer › Distribute App › App Store Connect does the same.
4. In App Store Connect: wait for processing, test the build with TestFlight on a device against the review instance, fill in the listing, age rating, app privacy, review account and notes above, attach screenshots, choose the build, and submit for review.
5. Record the outcome (build number, submission date, result) in docs/STATUS.md. Only an actual approval may be reported as approved (docs/10).
