import Foundation
import Security

struct AccountKey: Codable, Hashable, Sendable {
    let server: URL
    let instanceID: String
    let userID: String
}

struct ServerAccount: Codable, Equatable, Identifiable, Sendable {
    let id: AccountKey
    let name: String
    let email: String
}

struct StoredAccount: Codable, Sendable {
    let profile: ServerAccount
    let refreshToken: String
}

protocol AccountStore: Sendable {
    func profiles() throws -> [ServerAccount]
    func load(_ key: AccountKey) throws -> StoredAccount?
    func save(_ value: StoredAccount) throws
    func remove(_ key: AccountKey) throws
}

struct KeychainAccountStore: AccountStore {
    var service = "dev.schoty.accounts.v1"

    private func query(_ key: AccountKey? = nil) -> [String: Any] {
        var result: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let key {
            result[kSecAttrAccount as String] = [key.server.absoluteString, key.instanceID, key.userID].joined(separator: "\n")
        }
        return result
    }

    func profiles() throws -> [ServerAccount] {
        var options = query()
        options[kSecReturnAttributes as String] = true
        options[kSecMatchLimit as String] = kSecMatchLimitAll
        var match: CFTypeRef?
        let status = SecItemCopyMatching(options as CFDictionary, &match)
        if status == errSecItemNotFound { return [] }
        try check(status)
        let records = match as? [[String: Any]] ?? []
        return try records.compactMap { attributes in
            guard let label = attributes[kSecAttrLabel as String] as? String else { return nil }
            return try JSONDecoder().decode(ServerAccount.self, from: Data(label.utf8))
        }.sorted {
            ($0.id.server.absoluteString, $0.email) < ($1.id.server.absoluteString, $1.email)
        }
    }

    func load(_ key: AccountKey) throws -> StoredAccount? {
        var options = query(key)
        options[kSecReturnData as String] = true
        options[kSecMatchLimit as String] = kSecMatchLimitOne
        var match: CFTypeRef?
        let status = SecItemCopyMatching(options as CFDictionary, &match)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let data = match as? Data else { throw AccountError.storage }
        let value = try JSONDecoder().decode(StoredAccount.self, from: data)
        guard value.profile.id == key else { throw AccountError.storage }
        return value
    }

    func save(_ value: StoredAccount) throws {
        let selector = query(value.profile.id)
        let fields: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(value),
            kSecAttrLabel as String: String(decoding: try JSONEncoder().encode(value.profile), as: UTF8.self),
        ]
        let status = SecItemUpdate(selector as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            var item = selector.merging(fields) { _, new in new }
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            try check(SecItemAdd(item as CFDictionary, nil))
        } else { try check(status) }
    }

    func remove(_ key: AccountKey) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }

    private func check(_ status: OSStatus) throws {
        if status != errSecSuccess { throw AccountError.storage }
    }
}
