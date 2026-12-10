import AppIntents
import Observation
import OSLog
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
    private(set) var workspaces: [ProductWorkspace] = []
    private(set) var workspace: ProductWorkspace?
    private(set) var projects: [ProductProject] = []
    private(set) var busy = false
    private(set) var authenticationBusy = false
    private(set) var error: String?
    /// Whether the active server accepts push and Live Activity tokens (`Instance.pushEnabled`);
    /// nil until known, or when the check failed (`pushCheckError`, retried on the next load).
    private(set) var pushEnabled: Bool?
    private(set) var pushCheckError: String?
    private(set) var pushMessage: String?
    /// The last registration failed; retried on foreground and workspace load.
    private var registrationFailed = false
    /// Something the person must see wherever they are (shown as an alert).
    private(set) var notice: Notice?
    /// A sign out or forget that could not unregister this device's push token.
    private(set) var pendingRemoval: PendingRemoval?
    /// An issue a tapped notification asked the workspace to open, after it was fetched.
    private(set) var openRequest: OpenIssueRequest?
    /// The active account's accent (`/me/preferences`); blue until loaded and after sign-out.
    private(set) var accent = Accent.blue
    /// The caller's notification level per project of the open workspace.
    private(set) var notificationLevels: [String: NotificationLevel] = [:]
    private(set) var levelsError: String?
    /// Projects whose level is being saved; their picker waits, so saves never overlap.
    private(set) var savingLevels: Set<String> = []

    /// The open workspace requires two factors and this account has none (ADR 0057): every
    /// other workspace route answers 403, so the workspace is replaced by the enrollment notice.
    var twoFactorRequired: Bool {
        twoFactorRefused || (workspace?.requireTwoFactor == true && workspace?.callerCompliant == false)
    }
    /// The event stream reported the refusal; set until the workspace is read again, so a
    /// failed read cannot leave the workspace open.
    private var twoFactorRefused = false

    static let log = Logger(subsystem: "dev.schoty", category: "accounts")

    struct Notice: Identifiable {
        let id = UUID()
        let message: String
        /// Offer to register the push token again.
        var retryPush = false
    }

    struct PendingRemoval: Identifiable {
        let id = UUID()
        let account: ServerAccount
        let locally: Bool
        let message: String
    }

    struct OpenIssueRequest: Equatable {
        let id = UUID()
        let account: AccountKey
        let workspace: String
        /// The issue to open; nil opens My work (App Intents).
        let key: String?

        /// Only the workspace of the account and workspace the notification belongs to opens it.
        func matches(_ api: IssueAPI) -> Bool { account == api.session.account && workspace == api.workspace }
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
        Self.log.info("UI test sign-in: started")
        do {
            let url = try normalizeServerURL(server)
            let account = try await accounts.completeSignIn(server: url, instanceID: try await accounts.instance(at: url),
                                                            code: code, verifier: verifier)
            profiles = try await accounts.profiles()
            Self.log.info("UI test sign-in: account saved, \(self.profiles.count, privacy: .public) saved account(s); opening it")
            select(account)
        } catch {
            Self.log.error("UI test sign-in failed: \(String(describing: error), privacy: .public)")
            self.error = Self.message(error)
        }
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
    func select(_ account: ServerAccount, workspace preferred: String? = nil) {
        clearSelection()
        active = account
        busy = true
        let id = loadID
        operation = Task {
            do {
                let opened = try await accounts.session(for: account.id)
                guard loadID == id, !Task.isCancelled else {
                    Self.log.info("account load superseded before the session opened")
                    return opened.close()
                }
                session = opened
                Task { await loadAccent(opened, id: id) }
                await checkPush(opened, id: id)
                let items = try await opened.workspaces()
                guard loadID == id, !Task.isCancelled else {
                    Self.log.info("account load superseded before the workspaces arrived")
                    return
                }
                workspaces = items
                busy = false
                if let preferred {
                    // A notification's workspace: never another one instead.
                    guard let workspace = items.first(where: { $0.id == preferred }) else {
                        openRequest = nil
                        error = "The notification’s workspace is no longer available to this account."
                        return
                    }
                    selectWorkspace(workspace)
                } else if let first = items.first { selectWorkspace(first) }
            } catch { await handle(error, id: id) }
        }
    }

    func selectWorkspace(_ workspace: ProductWorkspace) {
        guard let session, workspaces.contains(where: { $0.id == workspace.id }) else { return }
        operation?.cancel()
        self.workspace = workspace
        twoFactorRefused = false
        Self.intentScope = IntentScope(account: session.account, workspace: workspace.id)
        let scope = IssueAPI(session: session, workspace: workspace.id).scope
        DeviceData.enter(scope, session: ObjectIdentifier(session))
        projects = []
        notificationLevels = [:]
        savingLevels = []
        levelsError = nil
        error = nil
        let id = UUID()
        loadID = id
        // Nothing else of the workspace is open to this account until it has two factors.
        guard !twoFactorRequired else {
            busy = false
            DeviceData.leave(scope)
            return
        }
        busy = true
        operation = Task {
            do {
                let items = try await session.projects(workspace: workspace.id)
                guard loadID == id, !Task.isCancelled else { return }
                projects = items
                busy = false
                await loadNotificationLevels(id: id)
                if pushEnabled == nil { await checkPush(session, id: id) }
                await registerPush()
            } catch AccountError.response(403) {
                // The policy may have turned on since the workspace was read.
                guard loadID == id, !Task.isCancelled else { return }
                await recheckWorkspace()
            } catch { await handle(error, id: id) }
        }
    }

    /// The event stream refused the open workspace for two-factor: the workspace closes at
    /// once and its device data goes, then the workspace is read again.
    func twoFactorRevoked() async {
        guard session != nil, workspace != nil else { return }
        twoFactorRefused = true
        closeRefusedWorkspace()
        await recheckWorkspace(reopen: true)
    }

    private func closeRefusedWorkspace() {
        operation?.cancel()
        projects = []
        notificationLevels = [:]
        busy = false
        if let session, let workspace { DeviceData.leave(IssueAPI(session: session, workspace: workspace.id).scope) }
    }

    /// Reads the open workspace again for its two-factor state. Once the account complies
    /// the workspace opens anew, with a new workspace and event subscription; a refusal
    /// shows the enrollment notice (ADR 0057). `reopen` opens a compliant workspace again
    /// (its event stream ended); otherwise a 403 without the policy is reported.
    func recheckWorkspace(reopen: Bool = false) async {
        guard let session, let current = workspace else { return }
        let id = loadID
        do {
            let items = try await session.workspaces()
            guard loadID == id, session === self.session else { return }
            workspaces = items
            guard let fresh = items.first(where: { $0.id == current.id }) else {
                workspace = nil
                projects = []
                busy = false
                error = "This workspace is no longer available to this account."
                return
            }
            let wasRequired = twoFactorRequired
            workspace = fresh
            twoFactorRefused = false
            if twoFactorRequired {
                closeRefusedWorkspace()
            } else if wasRequired || reopen {
                selectWorkspace(fresh)
            } else {
                busy = false
                error = Self.message(AccountError.response(403))
            }
        } catch { await handle(error, id: id) }
    }

    private func loadAccent(_ session: APISession, id: UUID) async {
        do {
            let preferences = try await session.preferences()
            guard self.session === session else { return }
            accent = preferences.accent
        } catch {
            // The default accent stays; nothing else depends on it.
            Self.log.error("accent not loaded: \(String(describing: error), privacy: .public)")
        }
    }

    private func loadNotificationLevels(id: UUID) async {
        guard let session, let workspace else { return }
        do {
            let levels = try await IssueAPI(session: session, workspace: workspace.id).notificationLevels()
            guard loadID == id else { return }
            notificationLevels = levels
            levelsError = nil
        } catch {
            guard loadID == id else { return }
            levelsError = "Notification settings could not be loaded: \(describe(error))"
        }
    }

    func setNotificationLevel(_ project: String, _ level: NotificationLevel) async {
        guard let session, let workspace, !savingLevels.contains(project) else { return }
        let id = loadID
        let previous = notificationLevels[project]
        notificationLevels[project] = level
        savingLevels.insert(project)
        defer { if loadID == id { savingLevels.remove(project) } }
        do {
            try await IssueAPI(session: session, workspace: workspace.id).setNotificationLevel(project, level)
            guard loadID == id else { return }
            levelsError = nil
        } catch {
            guard loadID == id else { return }
            notificationLevels[project] = previous
            levelsError = "The notification level was not saved: \(describe(error))"
        }
    }

    /// The server ended `ended` (seen by the event stream or a feature model): clear
    /// the workspace and offer a fresh sign-in, as for any other `signInRequired`.
    func sessionEnded(_ ended: APISession) {
        guard session === ended else { return }
        AttachmentPreviews.removeAll()
        self.ended = active
        if let active { DeviceData.remove(instance: active.id.instanceID, user: active.id.userID) }
        clearSelection()
        Task { await restore() }
    }

    func reload() {
        if let workspace, session != nil { selectWorkspace(workspace) }
        else if let active { select(active) }
        else { Task { await restore() } }
    }

    /// Signs out or forgets an account. This device's push token is removed from the server
    /// first; if that fails the person chooses to retry or to remove the account anyway.
    func remove(_ account: ServerAccount, locally: Bool, keepingPushToken: Bool = false) async {
        authenticationBusy = true
        defer { authenticationBusy = false }
        pendingRemoval = nil
        if !keepingPushToken, let token = PushCenter.shared.deviceToken {
            do { try await unregisterPush(account.id, token: token) } catch {
                pendingRemoval = PendingRemoval(account: account, locally: locally,
                                                message: "This device could not be removed from push notifications for \(account.email): \(describe(error))")
                return
            }
        }
        do {
            if active?.id == account.id { clearSelection() }
            DeviceData.remove(instance: account.id.instanceID, user: account.id.userID)
            if locally { try await accounts.forget(account.id) }
            else { try await accounts.signOut(account.id) }
            if ended?.id == account.id { ended = nil }
            profiles = try await accounts.profiles()
        } catch { self.error = Self.message(error) }
    }

    func cancelRemoval() { pendingRemoval = nil }
    func dismissNotice() { notice = nil }

    private func handle(_ reason: any Error, id: UUID) async {
        guard loadID == id, !Task.isCancelled else { return }
        busy = false
        openRequest = nil
        if case AccountError.signInRequired = reason {
            let account = active
            if let account { DeviceData.remove(instance: account.id.instanceID, user: account.id.userID) }
            clearSelection()
            // Refresh the saved accounts first so the prompt never shows beside a stale list.
            do { profiles = try await accounts.profiles() } catch { self.error = Self.message(error) }
            ended = account
            return // The ended-session prompt explains this case.
        }
        error = Self.message(reason)
    }

    /// Asks for notification permission (only from the settings button); registration follows
    /// when the system delivers the token.
    func enablePush() async {
        do {
            pushMessage = try await PushCenter.shared.requestPermission() ? nil : "Notifications are off for Schoty. Turn them on in Settings."
        } catch {
            pushMessage = "Schoty could not ask for permission to send notifications: \(error.localizedDescription)"
        }
    }

    private func checkPush(_ session: APISession, id: UUID) async {
        do {
            let enabled = try await session.pushEnabled()
            guard loadID == id else { return }
            pushEnabled = enabled
            pushCheckError = nil
        } catch {
            guard loadID == id else { return }
            pushEnabled = nil
            pushCheckError = "Could not check whether this server sends push notifications (\(describe(error))). Schoty checks again when the workspace reloads."
        }
    }

    /// Registers the device token for the active account (the server keeps one owner per token).
    /// A failure is shown and retried on the next workspace load or return to the foreground.
    func registerPush() async {
        guard pushEnabled == true, let token = PushCenter.shared.deviceToken, let session, let workspace else { return }
        let id = loadID
        do {
            try await IssueAPI(session: session, workspace: workspace.id).registerPushDevice(token)
            guard loadID == id else { return }
            pushMessage = "Push notifications are on for this account."
            registrationFailed = false
            if notice?.retryPush == true { notice = nil }
        } catch {
            guard loadID == id else { return }
            registrationFailed = true
            notice = Notice(message: "Push notifications could not be turned on for this account: \(describe(error))", retryPush: true)
        }
    }

    /// Back in the foreground: retry what failed.
    func foreground() async {
        // Back from enrolling a second factor elsewhere, or the accent changed on the web.
        if twoFactorRequired { await recheckWorkspace() }
        if let session { await loadAccent(session, id: loadID) }
        if pushEnabled == nil, let session, workspace != nil { await checkPush(session, id: loadID) }
        if registrationFailed { await registerPush() }
    }

    /// Removes this device's token for `key`. Already gone (404) or a session that no longer
    /// exists (the server deleted its tokens) count as removed.
    private func unregisterPush(_ key: AccountKey, token: String) async throws {
        let session: APISession
        do { session = try await accounts.session(for: key) } catch AccountError.signInRequired { return }
        defer { session.close() }
        do {
            guard let workspace = try await session.workspaces().first else { return }
            try await IssueAPI(session: session, workspace: workspace.id).removePushDevice(token)
        } catch AccountError.signInRequired {
            return
        } catch let problem as APIProblem where problem.status == 404 {
            return
        }
    }

    /// A tapped push: only for an installation saved on this device, and only once that
    /// account's own session has fetched the notification. Pushes for other installations
    /// are ignored; a saved account that cannot fetch it is reported.
    func open(_ payload: PushPayload) async {
        let saved: [ServerAccount]
        do { saved = try await accounts.profiles() } catch { self.error = Self.message(error); return }
        let matching = saved.filter { $0.id.instanceID == payload.instance }
        var failure: (any Error)?
        for account in matching {
            do {
                let session = try await accounts.session(for: account.id)
                defer { session.close() }
                let notification = try await IssueAPI(session: session, workspace: payload.workspace).markNotification(payload.notification, read: true)
                show(notification.issueKey, account: account, workspace: payload.workspace)
                return
            } catch { failure = error }
        }
        guard let failure, let account = matching.first else { return }
        if case AccountError.signInRequired = failure {
            ended = account
            profiles = (try? await accounts.profiles()) ?? profiles
            notice = Notice(message: "Your session for \(account.email) ended. Open Accounts to sign in again and see the notification.")
        } else {
            notice = Notice(message: "The notification could not be opened: \(describe(failure))")
        }
    }

    func show(_ key: String?, account: ServerAccount, workspace: String) {
        if active?.id == account.id, session != nil, !workspaces.isEmpty {
            guard let item = workspaces.first(where: { $0.id == workspace }) else {
                notice = Notice(message: "The notification’s workspace is no longer available to this account.")
                return
            }
            if self.workspace?.id != item.id { selectWorkspace(item) }
        } else {
            select(account, workspace: workspace)
        }
        openRequest = OpenIssueRequest(account: account.id, workspace: workspace, key: key)
    }

    func openedIssue() { openRequest = nil }

    private func clearSelection() {
        operation?.cancel()
        session?.close()
        DeviceData.suspend()
        session = nil
        pushEnabled = nil
        pushCheckError = nil
        pushMessage = nil
        registrationFailed = false
        openRequest = nil
        loadID = UUID()
        active = nil
        workspaces = []
        workspace = nil
        twoFactorRefused = false
        projects = []
        notificationLevels = [:]
        savingLevels = []
        levelsError = nil
        accent = .blue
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
        case AccountError.instanceSavedElsewhere: return "This Schoty instance is already saved under another address. Use that account, or forget it before adding this address."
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
                        Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.readableRed)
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
                Section(titled: "Server") {
                    HealthSection(model: health)
                    Button("Sign in with browser") { Task { await model.signIn(health.address) } }
                        .disabled(model.authenticationBusy)
                        .accessibilityIdentifier("signIn")
                    if model.authenticationBusy { ProgressView("Working…") }
                }
                if !model.profiles.isEmpty {
                    Section(titled: "Accounts") {
                        ForEach(model.profiles) { account in
                            Button {
                                model.select(account)
                            } label: {
                                // Primary text: the tint faded to secondary had too little contrast.
                                VStack(alignment: .leading, spacing: 3) {
                                    Label {
                                        Text(account.name)
                                    } icon: {
                                        Image(systemName: model.active?.id == account.id ? "checkmark.circle.fill" : "person.crop.circle").foregroundStyle(.tint)
                                    }
                                    .labelStyle(WrappingLabelStyle())
                                    Text(account.email).font(.subheadline)
                                    Text(account.id.server.absoluteString).font(.footnote).foregroundStyle(.readableSecondary)
                                }
                                .foregroundStyle(Color.primary)
                            }
                            .disabled(model.authenticationBusy)
                            .contextMenu {
                                Button("Forget on this device", role: .destructive) { pendingForget = account }
                            }
                        }
                    }
                }
                if let account = model.active {
                    Section(titled: "Workspace · \(account.id.server.host() ?? "")") {
                        if !model.workspaces.isEmpty {
                            Picker("Workspace", selection: Binding(
                                get: { model.workspace?.id ?? "" },
                                set: { id in
                                    if let item = model.workspaces.first(where: { $0.id == id }) { model.selectWorkspace(item) }
                                }
                            )) {
                                ForEach(model.workspaces, id: \.id) { Text($0.name).tag($0.id) }
                            }
                        }
                        if model.busy { ProgressView("Loading workspace…") }
                        else if model.twoFactorRequired, let workspace = model.workspace { TwoFactorNotice(model: model, workspace: workspace, server: account.id.server) }
                        else if model.projects.isEmpty && model.error == nil { Text("No projects are available.").foregroundStyle(.readableSecondary) }
                        ForEach(model.projects, id: \.id) { project in
                            VStack(alignment: .leading) {
                                Text(project.name)
                                Text(project.key).font(.caption.monospaced()).foregroundStyle(.readableSecondary)
                            }
                        }
                    }
                    if !model.projects.isEmpty { NotificationLevelsSection(model: model) }
                    if let message = model.pushCheckError {
                        Section { Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.readableWarning) }
                    }
                    // Hidden when the server has no APNs credentials.
                    if model.pushEnabled == true {
                        Section {
                            Button("Turn on push notifications") { Task { await model.enablePush() } }
                                .accessibilityIdentifier("enablePush")
                            if let message = model.pushMessage { Text(message).font(.footnote).foregroundStyle(.readableSecondary) }
                            if let failure = PushCenter.shared.registrationError {
                                Label("Apple push registration failed: \(failure)", systemImage: "exclamationmark.triangle").foregroundStyle(.readableWarning)
                                Button("Try again") { PushCenter.shared.register() }
                            }
                        } header: {
                            Text("Notifications").foregroundStyle(.readableSecondary)
                        } footer: {
                            Text("Pushes name only the kind of notification; Schoty fetches the details from this server.").foregroundStyle(.readableSecondary)
                        }
                    }
                    Section {
                        Button(role: .destructive) { Task { await model.remove(account, locally: false) } } label: {
                            // System red is 3.6:1 on white; this red passes 4.5:1.
                            Text("Sign out on this device").foregroundStyle(.readableRed)
                        }
                            .disabled(model.authenticationBusy)
                    }
                }
                // Last, so it never pushes workspace content (two-factor notice) below the fold.
                Section(titled: "About") {
                    Link("Privacy policy", destination: URL(string: "https://github.com/masonbesmer/schoty/blob/main/docs/PRIVACY.md")!)
                        .accessibilityHint("Opens in the browser")
                        .accessibilityIdentifier("privacyPolicy")
                    Link("Support", destination: URL(string: "https://github.com/masonbesmer/schoty/blob/main/docs/SUPPORT.md")!)
                        .accessibilityHint("Opens in the browser")
                        .accessibilityIdentifier("support")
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
            .alert("Push notifications not removed", isPresented: Binding(
                get: { model.pendingRemoval != nil },
                set: { if !$0 { model.cancelRemoval() } }
            ), presenting: model.pendingRemoval) { pending in
                Button("Try again") { Task { await model.remove(pending.account, locally: pending.locally) } }
                Button(pending.locally ? "Forget anyway" : "Sign out anyway", role: .destructive) {
                    Task { await model.remove(pending.account, locally: pending.locally, keepingPushToken: true) }
                }
                Button("Cancel", role: .cancel) { model.cancelRemoval() }
            } message: { pending in
                Text("\(pending.message)\n\nIf you continue, this device may still receive notifications for this account until the server ends its session.")
            }
        }
    }
}

/// The workspace requires two-factor authentication and this account has neither an
/// authenticator app nor a passkey, or signed in without one (ADR 0057, ADR 0066). Enrollment happens on the web; Schoty checks
/// again when asked and when it returns to the foreground.
struct TwoFactorNotice: View {
    let model: AccountScreenModel
    let workspace: ProductWorkspace
    let server: URL
    @Environment(\.openURL) private var openURL

    var body: some View {
        Label("\(workspace.name) requires two-factor authentication. Add an authenticator app or a passkey to your account on the web, then check again. If you already have one, sign out and sign in again with it.",
              systemImage: "lock.shield")
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("twoFactorRequired")
        let security = Self.accountPage(server)
        Button("Open account security on the web", systemImage: "safari") { openURL(security) }
            .accessibilityIdentifier("openAccountSecurity")
            .accessibilityValue(security.absoluteString)
        Button("Check again", systemImage: "arrow.clockwise") { Task { await model.recheckWorkspace() } }
            .accessibilityIdentifier("checkTwoFactor")
    }

    /// The web app's account page (`/account`) beside the saved API address (`…/api/v2`).
    static func accountPage(_ server: URL) -> URL {
        var components = URLComponents(url: server, resolvingAgainstBaseURL: false)
        let path = components?.path ?? ""
        components?.path = (path.hasSuffix("/api/v2") ? String(path.dropLast("/api/v2".count)) : path) + "/account"
        return components?.url ?? server
    }
}

/// The account and workspace App Intents act for: the last workspace this app opened
/// (ADR 0063). Identifiers only; the credentials stay in the Keychain.
struct IntentScope: Codable, Equatable {
    let account: AccountKey
    let workspace: String
    /// Stored as "org" by Schoty 1, so the saved scope still decodes after the update (ADR 0083).
    enum CodingKeys: String, CodingKey { case account, workspace = "org" }
}

extension AccountScreenModel {
    private static let intentScopeKey = "intentScope.v1"

    static var intentScope: IntentScope? {
        get { UserDefaults.standard.data(forKey: intentScopeKey).flatMap { try? JSONDecoder().decode(IntentScope.self, from: $0) } }
        set { UserDefaults.standard.set(try? newValue.map(JSONEncoder().encode), forKey: intentScopeKey) }
    }

    /// The saved account and workspace intents act for, with a session of that account
    /// (the caller closes it). Throws the system's sign-in error when no account is signed in, and
    /// `workspaceNotAvailable` when the account can no longer open the workspace.
    func intentSession() async throws -> (account: ServerAccount, workspace: String, session: APISession) {
        do {
            guard let scope = Self.intentScope,
                  let account = try await accounts.profiles().first(where: { $0.id == scope.account }) else {
                throw AppIntentError.UserActionRequired.signin
            }
            let session = try await accounts.session(for: account.id)
            do {
                guard try await session.workspaces().contains(where: { $0.id == scope.workspace }) else {
                    throw IntentFailure.workspaceNotAvailable
                }
            } catch { session.close(); throw error }
            return (account, scope.workspace, session)
        } catch AccountError.signInRequired {
            throw AppIntentError.UserActionRequired.signin
        } catch AccountError.storage {
            throw IntentFailure.failed("Schoty could not read its saved accounts on this device.")
        } catch AccountError.differentInstance {
            throw IntentFailure.failed("The server no longer reports the installation this account was saved for.")
        } catch let error as AppIntentError { throw error
        } catch let error as IntentFailure { throw error
        } catch { throw IntentFailure.failed(describe(error)) }
    }
}
