import SwiftUI

@main
struct SchotyApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-layout-proof") { LayoutProofView() }
            else { SchotyRoot() }
            #else
            SchotyRoot()
            #endif
        }
    }
}

/// The open organization's workspace, or account and server selection.
struct SchotyRoot: View {
    @State private var model = SchotyRoot.makeModel()
    @State private var showingAccounts = false
    @Environment(\.scenePhase) private var scenePhase
    private let push = PushCenter.shared

    var body: some View {
        Group {
            if let session = model.session, let organization = model.organization, !model.busy, !model.twoFactorRequired {
                WorkspaceView(store: WorkspaceStore(api: IssueAPI(session: session, org: organization.id), projects: model.projects,
                                                    pushEnabled: model.pushEnabled == true,
                                                    onTwoFactorRequired: { Task { await model.recheckOrganization(reopen: true) } }) {
                                  model.sessionEnded(session)
                              },
                              organization: organization, openRequest: model.openRequest, onOpened: model.openedIssue) { showingAccounts = true }
                    // A new session or organization starts from an empty store.
                    .id("\(ObjectIdentifier(session))-\(organization.id)")
                    .sheet(isPresented: $showingAccounts) { AccountScreen(model: model) }
            } else {
                AccountScreen(model: model)
            }
        }
        .tint(AccentPalette.color(model.accent))
        // `initial`: a tap that launched the app arrives before this view exists.
        .onChange(of: push.tapped, initial: true) {
            guard let payload = push.tapped else { return }
            push.tapped = nil
            Task { await model.open(payload) }
        }
        .onChange(of: push.deviceToken) { Task { await model.registerPush() } }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await model.foreground() } } }
        .alert("Schoty", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.dismissNotice() } }),
               presenting: model.notice) { notice in
            if notice.retryPush { Button("Try again") { Task { await model.registerPush() } } }
            Button("OK", role: .cancel) { model.dismissNotice() }
        } message: { notice in Text(notice.message) }
        #if DEBUG
        .task {
            let env = ProcessInfo.processInfo.environment
            if let server = env["SCHOTY_UITEST_SERVER"], let code = env["SCHOTY_UITEST_CODE"], let verifier = env["SCHOTY_UITEST_VERIFIER"] {
                await model.completeTestSignIn(server: server, code: code, verifier: verifier)
            }
            // A notification payload, as a tap would deliver it to the notification center delegate.
            if let json = env["SCHOTY_UITEST_PUSH"]?.data(using: .utf8),
               let userInfo = try? JSONSerialization.jsonObject(with: json) as? [String: Any] {
                push.tapped = PushPayload(userInfo)
            }
        }
        #endif
    }

    private static func makeModel() -> AccountScreenModel {
        #if DEBUG
        if let model = uiTestModel { return model }
        #endif
        return AccountScreenModel()
    }

    #if DEBUG
    /// UI tests use their own Keychain service, emptied once per process. `@State`'s initial value
    /// is evaluated on every `SchotyRoot` initialisation, so emptying it there removed the account
    /// a scripted sign-in had just saved whenever SwiftUI re-created the root (V6-6 sign-in flake).
    private static let uiTestModel: AccountScreenModel? = {
        guard let service = ProcessInfo.processInfo.environment["SCHOTY_UITEST_KEYCHAIN"] else { return nil }
        let store = KeychainAccountStore(service: service)
        for profile in (try? store.profiles()) ?? [] { try? store.remove(profile.id) }
        return AccountScreenModel(accounts: Accounts(store: store))
    }()
    #endif
}

/// Phase 0 proof shell: real server health check plus the adaptive pane container.
/// The layout-proof list is labelled sample content and is replaced by the board in P4-2.
#if DEBUG
struct LayoutProofView: View {
    @State private var health = ServerHealthModel()
    @State private var selection: Int?
    @State private var showDetail = false
    /// Drafts live above the panes so they survive fold/rotation re-layout.
    @State private var drafts: [Int: String] = [:]
    @State private var editors: [Int: EditorController] = [:]

    var body: some View {
        AdaptivePanes(showSecondary: $showDetail) {
            List {
                Section(titled: "Server") { HealthSection(model: health) }
                Section(titled: "Layout proof (sample rows)") {
                    ForEach(1...20, id: \.self) { n in
                        Button("Sample item \(n)") { select(n) }
                            .accessibilityIdentifier("sample-\(n)")
                    }
                }
            }
            .navigationTitle("Schoty")
        } secondary: {
            Group {
                if let selection {
                    Form {
                        Section(titled: "Sample item \(selection)") {
                            TextField("Unsaved draft", text: Binding(
                                get: { drafts[selection, default: ""] },
                                set: { drafts[selection] = $0 }
                            ), axis: .vertical)
                            .accessibilityIdentifier("draftField")
                        }
                        Section(titled: "Description (bundled editor)") {
                            if let editor = editors[selection] {
                                RichTextEditor(controller: editor)
                            } else {
                                Text("Editor resources missing from app bundle.").foregroundStyle(.readableRed)
                            }
                        }
                    }
                } else {
                    ContentUnavailableView("No selection", systemImage: "sidebar.right")
                }
            }
            .navigationTitle("Detail")
        }
    }

    /// Editors are created on selection, never in `body`: each owns a WKWebView and a
    /// web content process, so constructing one per body evaluation is unbounded.
    private func select(_ item: Int) {
        if editors[item] == nil { editors[item] = EditorController() }
        selection = item
        showDetail = true
    }
}

#endif

struct HealthSection: View {
    @Bindable var model: ServerHealthModel

    var body: some View {
        TextField("https://schoty.example.lan", text: $model.address)
            .textContentType(.URL)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier("serverAddress")
        Button("Check connection") { Task { await model.check() } }
            .disabled(model.state == .checking)
            .accessibilityIdentifier("checkHealth")
        switch model.state {
        case .idle: EmptyView()
        case .checking: ProgressView()
        case .ok(let version): Label("Connected · \(version)", systemImage: "checkmark.circle").accessibilityIdentifier("healthOK")
        case .failed(let message): Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).accessibilityIdentifier("healthError")
        }
    }
}
