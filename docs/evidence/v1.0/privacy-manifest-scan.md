# Privacy manifest scan (V10-5, 2026-12-05)

Manifests: `apps/ios/Resources/PrivacyInfo.xcprivacy` (app), `apps/ios/Widgets/PrivacyInfo.xcprivacy` (widget extension). Both `NSPrivacyTracking` false, `NSPrivacyTrackingDomains` empty.

## Required-reason APIs: source scan

Shipped Swift: `apps/ios/Sources` (app), `apps/ios/Widgets` (widgets), `apps/ios/Shared` (both), `packages/sdk-swift/Sources` (app), and the resolved SPM checkouts (swift-openapi-runtime 1.13.4, swift-openapi-urlsession 1.4.0, swift-http-types 1.8.0, swift-collections) from the archive build's `SourcePackages/checkouts/*/Sources`. Run from the repository root (`D="apps/ios/Sources apps/ios/Widgets apps/ios/Shared packages/sdk-swift/Sources"`):

| Category | Command | Hits |
|---|---|---|
| UserDefaults | `grep -rnE 'UserDefaults\|@AppStorage' $D` | `Sources/App/DeviceData.swift:17-18` and `Sources/Accounts/AccountScreen.swift:683-684` (`UserDefaults.standard`, app only); `Shared/WidgetSnapshot.swift:47-49` (`UserDefaults(suiteName:)` App Group, app and widgets) |
| File timestamp | `grep -rnE 'creationDate\|modificationDate\|ModificationDate\|attributesOfItem\|resourceValues\|URLResourceKey\|getattrlist\|[^a-zA-Z]stat\(\|fstat\|lstat' $D` | `Sources/Issues/AttachmentsSection.swift:99` `resourceValues(forKeys: [.fileSizeKey])` — file **size**, not a timestamp; not in Apple's list |
| System boot time | `grep -rnE 'systemUptime\|mach_absolute_time\|ContinuousClock\|SuspendingClock\|clock_gettime\|DispatchTime' $D` | none |
| Disk space | `grep -rnE 'volumeAvailableCapacity\|systemFreeSize\|systemSize\|statfs\|statvfs\|attributesOfFileSystem' $D` | none |
| Active keyboards | `grep -rnE 'activeInputModes\|UITextInputMode' $D` | none |
| All five, SPM checkouts | same patterns over `checkouts/*/Sources` | none; no package ships its own `.xcprivacy` |

## Binary check

`nm -u` on the archived binaries, filtered for `UserDefaults`, `NSFileCreationDate`, `NSFileModificationDate`, `NSURLContentModificationDateKey`, `NSURLCreationDateKey`, `_stat`, `_fstat`, `_lstat`, `getattrlist`, `systemUptime`, `mach_absolute_time`, `statfs`, `statvfs`, `VolumeAvailableCapacity`, `NSFileSystemFreeSize`, `NSFileSystemSize`, `activeInputModes`, `NSURLFileSizeKey`, `resourceValues`:

- `Schoty`: `NSUserDefaults`, `URL.resourceValues(forKeys:)`, `NSURLFileSizeKey`.
- `SchotyWidgets`: `NSUserDefaults`.

## Declared

| Target | Category | Reasons |
|---|---|---|
| App | `NSPrivacyAccessedAPICategoryUserDefaults` | `CA92.1` (app-only defaults: last scope, App Intent scope), `1C8F.1` (App Group suite shared with the widget extension) |
| Widgets | `NSPrivacyAccessedAPICategoryUserDefaults` | `1C8F.1` (reads the App Group snapshot) |

## Collected data types

From the code: sign-in returns the user's email, display name and ID (`Accounts.swift:38`); the app sends issues, comments and attachments, including photos from `PhotosPicker` and files from `fileImporter` (`AttachmentsSection.swift`); with push turned on it registers the APNs token (`Push.swift:87`, `AccountScreen.swift:384`), and for a followed agent run the Live Activity push token (`AgentRunsSection.swift:210`). All go only to the server the user signs in to, which the operator runs; the developer receives nothing, and there are no analytics, crash reporting or third-party SDKs. Declared conservatively in the app manifest, linked, no tracking, purpose App Functionality: EmailAddress, Name, UserID, PhotosorVideos, OtherUserContent, DeviceID (push token). The widget extension makes no network requests (imports only Foundation, os, ActivityKit, SwiftUI, WidgetKit): no collected data types. docs/APP-STORE.md has the matching App Store Connect answers.

## Encryption (export compliance)

`grep -rnE 'import (CryptoKit|CommonCrypto|Security)|SecKey|SHA256|HMAC|AES|ChaChaPoly|SecRandom' $D`: `NativeSignIn.swift` (CryptoKit `SHA256` for the PKCE challenge, `SecRandomCopyBytes`), `CollaborationAPI.swift:79` (`SHA256` checksum), `AccountStore.swift` (Security, Keychain). Plus HTTPS through URLSession. All standard OS-provided cryptography for authentication, integrity and TLS; no custom algorithms or bundled crypto libraries. `ITSAppUsesNonExemptEncryption` = NO.
