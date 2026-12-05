# Native iOS application

## Project must actually exist
Build with Xcode 27.1 or newer compatible installed SDK for Duo-specific arrangements, deployment target iOS 26.0. Phase 0 inspect `xcodebuild -version`, `xcodebuild -showsdks`, `xcrun simctl list devices`, `xcrun devicectl list devices`; validate availability in local SDK headers and compile proof. Do not guess Apple symbol names. Create `apps/ios/project.yml` and run `xcodegen generate --spec project.yml` within apps/ios to produce `Schoty.xcodeproj`. Commit spec, actual generated project, shared schemes, source, tests and SPM lockfile. Verify regeneration reproducible (normalize known generator churn by ADR). Temporary Schoty name/bundle identifiers configurable; never hardcode user's signing team. App target Schoty, unit target SchotyTests, UI target SchotyUITests. Widget extension target added when implemented; no fake placeholder extension required in MVP. Shared signing xcconfig example ignored real team/signing overrides.

Target commands (scheme/path adapt after naming ADR):
```sh
cd apps/ios
xcodegen generate --spec project.yml
xcodebuild -list -project Schoty.xcodeproj
xcodebuild -project Schoty.xcodeproj -scheme Schoty -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
# Select actually available simulator ID; don't assume a named device exists.
xcodebuild -project Schoty.xcodeproj -scheme Schoty -destination "id=$SIMULATOR_ID" test
# Device build requires operator's valid signing team/profile and connected device.
xcodebuild -project Schoty.xcodeproj -scheme Schoty -destination "id=$DEVICE_ID" -allowProvisioningUpdates build
```
Use Xcode UI or supported devicectl installation for connected device, only with authorization; record actual command/output, hardware/OS/SDK. Device installation, signing, trust/Developer Mode may require user interaction. No App Store claim without approval. Mac CI can compile without credentials; signing separate protected workflow. Physical Duo validation is an explicit gate before claiming Duo support.

## App architecture
SwiftUI navigation/state, feature-specific observable models, Swift Concurrency actors for network/session state, generated Swift OpenAPI client, URLSession transport, real-time WebSocket reconnect, Keychain credential storage. No offline write queue or durable issue cache; memory cache for current session; connectivity error + retry; preserve in-progress draft in memory on transient outage, clearly unsaved. Widget data later minimal App Group snapshot, stale label and clear on logout; not offline issue editing. Each server profile has normalized base URL, instance identity, account ID and separate credentials/cache; switch atomically cancels requests/events and clears old content. Deep links include instance association; no cross-server token forwarding.

Screens: server/account picker, onboarding/login, project navigation, Kanban, list, search, issue create/details/edit, comments/attachments, dependencies/children, Git links, basic views. SwiftUI native navigation, sheets, keyboard, drag/drop plus menu alternative, accessible properties. Advanced workflows/config/admin on web. No full web UI embedded. Native UI for authentication entry; system browser session handles actual passkey/OIDC login. Use universal link callback when configured or registered app callback scheme with PKCE/state. TLS system trust; document LAN access prompt and server hostname. Do not expose token to editor. Account logout and project-access loss clear visible content and caches; multi-server isolation test.

## Duo adaptive behavior
- Outer/compact display: navigation stack, single pane board/list, horizontally scrollable board or focused column, issue details push/sheet as appropriate.
- Unfolded inner wide display: board primary pane and selected issue detail secondary pane; maintain selection and scroll across geometry changes. Use `NavigationSplitView` or SDK arrangement APIs as appropriate; respect safe areas and reserved regions; no fixed screen width/device string detection.
- Partially folded: contextual primary issue/board upper region, secondary detail/actions/activity lower region when system arrangement/division region supports it. Use availability-gated APIs and native arrangement container where SDK supports; if geometry/posture cannot be observed reliably, fall back to responsive two-pane/single-pane layout and explicitly document limitation. Do not infer physical hinge angle from accelerometers or private APIs. Preserve focus, draft, selection and navigation when folding/rotating.
- Test on iOS 26 regular iPhone, iOS 27.1+ Duo outer/inner/partial fold, landscape, large Dynamic Type, accessibility actions, keyboard and iPhone Mirroring/resizing. Test real hardware plus simulator/Device Hub if available. Record screenshots and transitions with synthetic data, no personal data.

## Shared embedded rich-text editor
Use same Tiptap/ProseMirror schema and editor bundle as web, compiled locally into app resources. `WKWebView` is ONLY description/comment rich-text input, not navigation or task management. Load trusted bundled assets, strict navigation allowlist, no remote scripts, reject arbitrary bridge messages. Versioned bridge commands setDocument/getDocument/change/focus/format/height/validation; validate message types, length, schema and origin/main frame, serialize safely rather than interpolate raw HTML/JS. Native shell handles uploads, links, mention lookup via authorized API; send only safe references into editor. No session tokens or API credentials in JS; intercept external links and open safe destinations outside editor. Use native attachment picker, paste sanitization, dynamic height/focus, keyboard, accessibility. Canonical JSON schema version, nodes paragraph/headings/emphasis/links/lists/code/checklist/table/image/mention/issue reference; Markdown/HTML import/export documented lossy cases; unknown nodes preserved or explicit read-only fallback, never silently removed. Test web→iOS→web round-trip fixtures, paste/XSS, large doc, dark mode, keyboard, fold mid-edit and unsaved conflict. Phase 0 proof required.

## Later mobile features
WidgetKit for My issues/upcoming deadlines, App Intents for safe actions; ActivityKit for agent/CI progress, not permanent tracking. APNs push tokens bound to instance/user/topic, optional minimal hosted relay for official app and independent credentials for self-signed builds. No relay for MVP; foreground real-time updates work without APNs. App Store requires unique name/bundle, developer account, privacy disclosures, support URLs, review account/demo instructions, signing and actual review. Validate current policies at submission, not assumed now.
