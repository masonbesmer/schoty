import Observation
import SwiftUI

@MainActor @Observable
final class AccountScreenModel {
    private let accounts: Accounts
    private let browser = NativeBrowser()
    private var operation: Task<Void, Never>?
    private var loadID = UUID()

    private(set) var profiles: [ServerAccount] = []
    private(set) var active: ServerAccount?
    /// The API scope of `active`; feature models issue requests through it.
    private(set) var session: APISession?
    /// An account whose session the server ended, offered for a fresh sign-in.
    private(set) var ended: ServerAccount?
    private(set) var organizations: [ProductOrg] = []
    private(set) var organization: ProductOrg?
    private(set) var projects: [ProductProject] = []
    private(set) var busy = false
    private(set) var authenticationBusy = false
    private(set) var error: String?
    /// The active server accepts push and Live Activity tokens (`Instance.pushEnabled`).
    private(set) var pushEnabled = false
    private(set) var pushMessage: String?
    /// An issue a tapped notification asked the workspace to open, after it was fetched.
    private(set) var openRequest: OpenIssueRequest?

    struct OpenIssueRequest: Equatable {
        let id = UUID()
        let key: String
    }

    init(accounts: Accounts = Accounts()) { self.accounts = accounts }

    func restore() async {
        do {
            profiles = try await accounts.profiles()
            // With one saved account there is nothing to choose; open it.
            if active == nil, ended == nil, profiles.count == 1, let only = profiles.first { select(only) }
        } catch { self.error = Self.message(error) }
    }

    #if DEBUG
    /// UI tests obtain a real authorization code outside the app (the system browser
    /// sheet cannot be driven reliably) and complete the normal exchange here.
    func completeTestSignIn(server: String, code: String, verifier: String) async {
        do {
            let url = try normalizeServerURL(server)
            let account = try await accounts.completeSignIn(server: url, instanceID: try await accounts.instance(at: url),
                                                            code: code, verifier: verifier)
            profiles = try await accounts.profiles()
            select(account)
        } catch { self.error = Self.message(error) }
    }
    #endif

    func signIn(_ input: String) async {
        guard !authenticationBusy else { return }
        authenticationBusy = true
        error = nil
        defer { authenticationBusy = false }
        do {
            let server = try normalizeServerURL(input)
            let instance = try await accounts.instance(at: server)
            let pkce = PKCE.random()
            let code = try await browser.authorize(server: server, pkce: pkce)
            let account = try await accounts.completeSignIn(server: server, instanceID: instance, code: code, verifier: pkce.verifier)
            ended = nil
            profiles = try await accounts.profiles()
            select(account)
        } catch SignInError.cancelled {
            return
        } catch {
            self.error = Self.message(error)
        }
    }

    /// Switches to another account or server. The previous session is closed first, so
    /// its in-flight responses are discarded and nothing it loaded stays visible.
    func select(_ account: ServerAccount, organization preferred: String? = nil) {
        clearSelection()
        active = account
        busy = true
        let id = loadID
        operation = Task {
            do {
                let opened = try await accounts.session(for: account.id)
                guard loadID == id, !Task.isCancelled else { return opened.close() }
                session = opened
                let push = (try? await opened.pushEnabled()) ?? false
                let items = try await opened.organizations()
                guard loadID == id, !Task.isCancelled else { return }
                pushEnabled = push
                organizations = items
                busy = false
                if let first = items.first(where: { $0.id == preferred }) ?? items.first { selectOrganization(first) }
            } catch { await handle(error, id: id) }
        }
    }

    func selectOrganization(_ org: ProductOrg) {
        guard let session, organizations.contains(where: { $0.id == org.id }) else { return }
        operation?.cancel()
        organization = org
        DeviceData.clear(newScope: .init(session: ObjectIdentifier(session), org: org.id))
        projects = []
        error = nil
        busy = true
        let id = UUID()
        loadID = id
        operation = Task {
            do {
                let items = try await session.projects(org: org.id)
                guard loadID == id, !Task.isCancelled else { return }
                projects = items
                busy = false
                await registerPush()
            } catch { await handle(error, id: id) }
        }
    }

    /// The server ended `ended` (seen by the event stream or a feature model): clear
    /// the workspace and offer a fresh sign-in, as for any other `signInRequired`.
    func sessionEnded(_ ended: APISession) {
        guard session === ended else { return }
        self.ended = active
        clearSelection()
        Task { await restore() }
    }

    func reload() {
        if let organization, session != nil { selectOrganization(organization) }
        else if let active { select(active) }
        else { Task { await restore() } }
    }

    func remove(_ account: ServerAccount, locally: Bool) async {
        authenticationBusy = true
        defer { authenticationBusy = false }
        // Unregister this device first; logout also deletes the session's tokens on the server.
        if let token = PushCenter.shared.deviceToken { await unregisterPush(account.id, token: token) }
        do {
            if active?.id == account.id { clearSelection() }
            if locally { try await accounts.forget(account.id) }
            else { try await accounts.signOut(account.id) }
            if ended?.id == account.id { ended = nil }
            profiles = try await accounts.profiles()
        } catch { self.error = Self.message(error) }
    }

    private func handle(_ reason: any Error, id: UUID) async {
        guard loadID == id, !Task.isCancelled else { return }
        busy = false
        if case AccountError.signInRequired = reason {
            let account = active
            clearSelection()
            // Refresh the saved accounts first so the prompt never shows beside a stale list.
            do { profiles = try await accounts.profiles() } catch { self.error = Self.message(error) }
            ended = account
            return // The ended-session prompt explains this case.
        }
        error = Self.message(reason)
    }

    /// Asks for notification permission (only from the settings button), then registers.
    func enablePush() async {
        pushMessage = await PushCenter.shared.requestPermission() ? nil : "Notifications are off for Schoty in Settings."
    }

    /// Registers the device token for the active account (the server keeps one owner per token).
    func registerPush() async {
        guard pushEnabled, let token = PushCenter.shared.deviceToken, let session, let organization else { return }
        do {
            try await IssueAPI(session: session, org: organization.id).registerPushDevice(token)
            pushMessage = "Push notifications are on for this account."
        } catch { pushMessage = "Could not register for push: \(describe(error))" }
    }

    private func unregisterPush(_ key: AccountKey, token: String) async {
        guard let session = try? await accounts.session(for: key) else { return }
        defer { session.close() }
        guard let org = try? await session.organizations().first else { return }
        try? await IssueAPI(session: session, org: org.id).removePushDevice(token)
    }

    /// A tapped push: only for an installation saved on this device, and only once that
    /// account's own session has fetched the notification. Anything else is ignored.
    func open(_ payload: PushPayload) async {
        guard let saved = try? await accounts.profiles() else { return }
        for account in saved where account.id.instanceID == payload.instance {
            guard let session = try? await accounts.session(for: account.id) else { continue }
            let notification = try? await IssueAPI(session: session, org: payload.org).markNotification(payload.notification, read: true)
            session.close()
            guard let notification else { continue }
            if active?.id == account.id, self.session != nil, let org = organizations.first(where: { $0.id == payload.org }) {
                if organization?.id != org.id { selectOrganization(org) }
            } else {
                select(account, organization: payload.org)
            }
            openRequest = OpenIssueRequest(key: notification.issueKey)
            return
        }
    }

    func openedIssue() { openRequest = nil }

    private func clearSelection() {
        operation?.cancel()
        session?.close()
        DeviceData.clear(newScope: nil)
        session = nil
        pushEnabled = false
        pushMessage = nil
        loadID = UUID()
        active = nil
        organizations = []
        organization = nil
        projects = []
        busy = false
        error = nil
    }

    private static func message(_ error: any Error) -> String {
        switch error {
        case ServerURLError.insecureRemote: return "HTTPS is required for non-loopback servers."
        case ServerURLError.invalid: return "Enter a valid server address."
        case SignInError.stateMismatch, SignInError.badCallback: return "The sign-in response could not be verified. Try again."
        case SignInError.noWindow: return "The sign-in browser could not open. Try again."
        case AccountError.storage: return "Could not access this device’s Keychain."
        case AccountError.differentInstance: return "This address now points to a different Schoty instance. Sign in again to use it."
        case AccountError.signInRequired: return "Your session has ended. Sign in again."
        case AccountError.response(403), AccountError.response(404): return "This workspace is no longer available to this account."
        case AccountError.response: return "The server could not complete the request."
        default: return ServerHealthModel.message(for: error)
        }
    }
}

struct AccountScreen: View {
    let model: AccountScreenModel
    @State private var health = ServerHealthModel()
    @State private var pendingForget: ServerAccount?

    var body: some View {
        NavigationStack {
            List {
                if let error = model.error {
                    Section {
                        Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.red)
                        Button("Retry", action: model.reload)
                    }
                }
                if let ended = model.ended {
                    Section {
                        Label("The session for \(ended.email) on \(ended.id.server.host() ?? "this server") ended. Sign in again to continue.",
                              systemImage: "person.crop.circle.badge.exclamationmark")
                            .accessibilityIdentifier("sessionEnded")
                        Button("Sign in again") { Task { await model.signIn(ended.id.server.absoluteString) } }
                            .disabled(model.authenticationBusy)
                            .accessibilityIdentifier("signInAgain")
                    }
                }
                Section("Server") {
                    HealthSection(model: health)
                    Button("Sign in with browser") { Task { await model.signIn(health.address) } }
                        .disabled(model.authenticationBusy)
                        .accessibilityIdentifier("signIn")
                    if model.authenticationBusy { ProgressView("Working…") }
                }
                if !model.profiles.isEmpty {
                    Section("Accounts") {
                        ForEach(model.profiles) { account in
                            Button {
                                model.select(account)
                            } label: {
                                VStack(alignment: .leading, spacing: 3) {
                                    Label(account.name, systemImage: model.active?.id == account.id ? "checkmark.circle.fill" : "person.crop.circle")
                                    Text(account.email).font(.subheadline)
                                    Text(account.id.server.absoluteString).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            .disabled(model.authenticationBusy)
                            .contextMenu {
                                Button("Forget on this device", role: .destructive) { pendingForget = account }
                            }
                        }
                    }
                }
                if let account = model.active {
                    Section("Workspace · \(account.id.server.host() ?? "")") {
                        if !model.organizations.isEmpty {
                            Picker("Organization", selection: Binding(
                                get: { model.organization?.id ?? "" },
                                set: { id in
                                    if let item = model.organizations.first(where: { $0.id == id }) { model.selectOrganization(item) }
                                }
                            )) {
                                ForEach(model.organizations, id: \.id) { Text($0.name).tag($0.id) }
                            }
                        }
                        if model.busy { ProgressView("Loading workspace…") }
                        else if model.projects.isEmpty && model.error == nil { Text("No projects are available.").foregroundStyle(.secondary) }
                        ForEach(model.projects, id: \.id) { project in
                            VStack(alignment: .leading) {
                                Text(project.name)
                                Text(project.key).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                        }
                    }
                    // Hidden when the server has no APNs credentials.
                    if model.pushEnabled {
                        Section {
                            Button("Turn on push notifications") { Task { await model.enablePush() } }
                                .accessibilityIdentifier("enablePush")
                            if let message = model.pushMessage { Text(message).font(.footnote).foregroundStyle(.secondary) }
                        } header: {
                            Text("Notifications")
                        } footer: {
                            Text("Pushes name only the kind of notification; Schoty fetches the details from this server.")
                        }
                    }
                    Section {
                        Button("Sign out on this device", role: .destructive) { Task { await model.remove(account, locally: false) } }
                            .disabled(model.authenticationBusy)
                    }
                }
            }
            .navigationTitle("Schoty")
            .task { await model.restore() }
            .confirmationDialog("Forget this account?", isPresented: Binding(
                get: { pendingForget != nil },
                set: { if !$0 { pendingForget = nil } }
            ), presenting: pendingForget) { account in
                Button("Forget on this device", role: .destructive) { Task { await model.remove(account, locally: true) } }
            } message: { _ in
                Text("Schoty will remove the saved credentials from this device. The server session may remain active.")
            }
        }
    }
}
