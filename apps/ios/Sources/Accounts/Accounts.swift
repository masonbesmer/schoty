import Foundation

actor Accounts {
    private let api: any AccountAPI
    private let store: any AccountStore

    private struct Access: Sendable {
        let token: String
        let expiresAt: Date
    }

    private struct Renewal {
        let id: UUID
        let task: Task<Access, any Error>
    }

    private var access: [AccountKey: Access] = [:]
    private var renewals: [AccountKey: Renewal] = [:]

    init(api: any AccountAPI = ProductAPI(), store: any AccountStore = KeychainAccountStore()) {
        self.api = api
        self.store = store
    }

    func profiles() throws -> [ServerAccount] { try store.profiles() }

    func instance(at server: URL) async throws -> String { try await api.instance(at: server) }

    func completeSignIn(server: URL, instanceID: String, code: String, verifier: String) async throws -> ServerAccount {
        guard try await api.instance(at: server) == instanceID else { throw AccountError.differentInstance }
        try Task.checkCancellation()
        let tokens = try await api.exchange(server: server, code: code, verifier: verifier)
        let key = AccountKey(server: server, instanceID: instanceID, userID: tokens.user.id)
        let profile = ServerAccount(id: key, name: tokens.user.displayName, email: tokens.user.email)
        if let pending = renewals[key] { _ = try? await pending.task.value }
        try store.save(StoredAccount(profile: profile, refreshToken: tokens.refreshToken))
        access[key] = Self.credential(tokens)
        return profile
    }

    func organizations(for account: AccountKey) async throws -> [ProductOrg] {
        try await request(account) { [api] token in
            try await api.organizations(server: account.server, bearer: token)
        }
    }

    func projects(for account: AccountKey, org: String) async throws -> [ProductProject] {
        try await request(account) { [api] token in
            try await api.projects(server: account.server, bearer: token, org: org)
        }
    }

    func signOut(_ account: AccountKey) async throws {
        do {
            try await request(account) { [api] token in
                try await api.logout(server: account.server, bearer: token)
            }
        } catch AccountError.signInRequired {
            // The session is already gone. Remove any local record.
        }
        try await forget(account)
    }

    func forget(_ account: AccountKey) async throws {
        if let pending = renewals[account] { _ = try? await pending.task.value }
        try store.remove(account)
        access.removeValue(forKey: account)
    }

    private func request<T: Sendable>(_ key: AccountKey, action: @Sendable (String) async throws -> T) async throws -> T {
        guard try await api.instance(at: key.server) == key.instanceID else { throw AccountError.differentInstance }
        try Task.checkCancellation()
        let current = try await credential(for: key)
        try Task.checkCancellation()
        do { return try await action(current.token) }
        catch AccountError.response(401) {
            if access[key]?.token == current.token { access.removeValue(forKey: key) }
            try Task.checkCancellation()
            let renewed = try await credential(for: key)
            try Task.checkCancellation()
            return try await action(renewed.token)
        }
    }

    private func credential(for key: AccountKey) async throws -> Access {
        if let entry = access[key], entry.expiresAt > Date().addingTimeInterval(15) { return entry }
        if let existing = renewals[key] { return try await existing.task.value }

        // A refresh outlives a view's cancellation so the one-use replacement is
        // durably saved even if the user switches while the request is in flight.
        let renewal = Renewal(id: UUID(), task: Task { try await self.renew(key) })
        renewals[key] = renewal
        defer { if renewals[key]?.id == renewal.id { renewals.removeValue(forKey: key) } }
        return try await renewal.task.value
    }

    private func renew(_ key: AccountKey) async throws -> Access {
        guard let saved = try store.load(key) else { throw AccountError.signInRequired }
        do {
            let tokens = try await api.refresh(server: key.server, token: saved.refreshToken)
            guard tokens.user.id == key.userID else { throw AccountError.signInRequired }
            try store.save(StoredAccount(profile: saved.profile, refreshToken: tokens.refreshToken))
            let current = Self.credential(tokens)
            access[key] = current
            return current
        } catch AccountError.signInRequired {
            access.removeValue(forKey: key)
            try store.remove(key)
            throw AccountError.signInRequired
        }
    }

    private static func credential(_ tokens: ProductTokens) -> Access {
        Access(token: tokens.accessToken, expiresAt: Date().addingTimeInterval(Double(tokens.expiresIn)))
    }
}
