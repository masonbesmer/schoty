import Foundation

/// Native side of editor bridge protocol 1 (packages/editor/src/bridge.ts).
/// Every message is JSON text; nothing is ever interpolated into JavaScript source.
enum EditorBridge {
    static let version = 1
    static let maxMessageBytes = 1_100_000

    enum Event: Equatable {
        case ready
        case change(doc: Data)
        case height(Double)
        case openLink(URL)
        case focus(Bool)
    }

    enum BridgeError: Error, Equatable {
        case notString, tooLarge, malformed, unsupportedVersion, unknownType, invalidField(String), failed(String)
    }

    /// Validates an event posted by the editor page. Unknown or malformed input is rejected.
    static func decodeEvent(_ body: Any) throws -> Event {
        guard let text = body as? String else { throw BridgeError.notString }
        guard text.utf8.count <= maxMessageBytes else { throw BridgeError.tooLarge }
        guard let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { throw BridgeError.malformed }
        guard obj["v"] as? Int == version else { throw BridgeError.unsupportedVersion }
        switch obj["type"] as? String {
        case "ready":
            return .ready
        case "change":
            guard let doc = obj["doc"] as? [String: Any], doc["type"] as? String == "doc" else { throw BridgeError.invalidField("doc") }
            return .change(doc: try JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys]))
        case "height":
            guard let px = obj["px"] as? Double, px.isFinite, px >= 0, px < 100_000 else { throw BridgeError.invalidField("px") }
            return .height(px)
        case "openLink":
            guard let href = obj["href"] as? String, let url = safeExternalURL(href) else { throw BridgeError.invalidField("href") }
            return .openLink(url)
        case "focus":
            guard let value = obj["focused"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { throw BridgeError.invalidField("focused") }
            return .focus(value.boolValue)
        default:
            throw BridgeError.unknownType
        }
    }

    /// Only http(s) and mailto leave the app, opened by the system, never inside the editor.
    static func safeExternalURL(_ href: String) -> URL? {
        guard href.count <= 2048, let url = URL(string: href), let scheme = url.scheme?.lowercased() else { return nil }
        switch scheme {
        case "https", "http": return url.host?.isEmpty == false ? url : nil
        case "mailto": return url
        default: return nil
        }
    }

    static func request(id: String, cmd: String, fields: [String: Any] = [:]) throws -> String {
        var obj = fields
        obj["v"] = version
        obj["id"] = id
        obj["cmd"] = cmd
        let data = try JSONSerialization.data(withJSONObject: obj)
        guard data.count <= maxMessageBytes else { throw BridgeError.tooLarge }
        return String(decoding: data, as: UTF8.self)
    }

    /// Parses the editor's reply; returns the document JSON for getDocument.
    static func decodeResponse(_ value: Any?, id: String) throws -> Data? {
        guard let text = value as? String,
              let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              obj["v"] as? Int == version
        else { throw BridgeError.malformed }
        guard obj["ok"] as? Bool == true else { throw BridgeError.failed(obj["error"] as? String ?? "unknown") }
        guard obj["id"] as? String == id else { throw BridgeError.invalidField("id") }
        guard let doc = obj["doc"] else { return nil }
        return try JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys])
    }
}
