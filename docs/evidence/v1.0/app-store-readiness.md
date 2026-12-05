# App Store readiness (V10-5, iOS; 2026-12-05)

Xcode 27.2 (27B52), iOS SDK 27.2, XcodeGen 2.49.0. App Store status: **pending operator submission** (docs/APP-STORE.md); nothing was signed, uploaded or submitted.

## Versions (V10-4, iOS)

`apps/ios/project.yml`: `MARKETING_VERSION` 1.0.0 and `CURRENT_PROJECT_VERSION` 100 for `Schoty` and `SchotyWidgets` (was 0.1.0 / 1). 100 is above every earlier build (none was uploaded) and leaves room for later builds of 1.0.x. `xcodegen generate --spec project.yml --quiet` → 0; regenerating again gives a byte-identical `project.pbxproj`; `make test-ios`'s own regenerate-and-diff step passed (below).

## Unsigned archive

```sh
cd apps/ios
xcodebuild archive -project Schoty.xcodeproj -scheme Schoty -configuration Release \
  -destination 'generic/platform=iOS' -archivePath <scratch>/Schoty.xcarchive \
  -derivedDataPath <scratch>/dd CODE_SIGNING_ALLOWED=NO
```

Exit 0, `** ARCHIVE SUCCEEDED **`. Archive not committed. From the archive:

| | `Schoty.app/Info.plist` | `PlugIns/SchotyWidgets.appex/Info.plist` |
|---|---|---|
| CFBundleIdentifier | `dev.schoty.local.schoty` (default prefix) | `dev.schoty.local.schoty.widgets` |
| CFBundleShortVersionString | 1.0.0 | 1.0.0 |
| CFBundleVersion | 100 | 100 |
| ITSAppUsesNonExemptEncryption | false | (app-level key only) |
| PrivacyInfo.xcprivacy | present, `plutil -lint` OK | present, `plutil -lint` OK |

Archive `Info.plist`: ApplicationProperties version 1.0.0 (100), arm64, `SigningIdentity` and `Team` empty.

## Privacy manifests

docs/evidence/v1.0/privacy-manifest-scan.md: source and binary scan; declared exactly UserDefaults (app CA92.1 + 1C8F.1, widgets 1C8F.1).

## Tests

`make test-ios` (regenerate + diff, unsigned device build, simulator unit and UI tests on iPhone Duo, iOS 27.2) → exit 0: 116 tests, 69 passed, 0 failed, 47 skipped (product-server tests; same counts as v0.9 RC3).

After review fix R1 (Account screen "About" section with Privacy policy and Support links, guideline 5.1.1(i); `LaunchUITests.testPrivacyAndSupportLinks`): unsigned archive rerun → 0; `make test-ios` → 0: 117 tests, 70 passed, 0 failed, 47 skipped. A first rerun exited 2 on the new test only (it queried `app.buttons`; the test now finds the links by identifier among all elements).

## Pending (operator / lead)

- **Screenshots** (`docs/evidence/v1.0/app-store/`): need the seeded review server; sizes in docs/APP-STORE.md (6.3" 1206×2622 required, 6.9" 1320×2868, iPhone Duo outer/inner). Not taken in this run.
- Signed archive, App IDs, App Group, APNs key, App Store Connect record, TestFlight, review instance and account, submission: operator steps in docs/APP-STORE.md.
