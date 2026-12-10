import OSLog
import SchotyAPI
import SwiftUI

typealias PluginIssueLink = Components.Schemas.PluginIssueLink

/// A plugin's issue link as the server built it (template filled with IDs, ADR 0053).
struct PluginLinkItem: Identifiable, Equatable {
    let id: String
    let label: String
    let plugin: String
    let url: URL

    /// Only https links are shown; the URL is used exactly as returned.
    static func openable(_ links: [PluginIssueLink]) -> [PluginLinkItem] {
        links.enumerated().compactMap { index, link in
            guard let url = URL(string: link.url), url.scheme?.lowercased() == "https", url.host() != nil else { return nil }
            return PluginLinkItem(id: "\(link.installId)-\(index)", label: link.label, plugin: link.pluginName, url: url)
        }
    }
}

extension IssueAPI {
    func pluginLinks(_ issue: String) async throws -> [PluginIssueLink] {
        switch try await session.run({ try await $0.listIssuePluginLinks(path: .init(workspace: workspace, issue: issue)) }) {
        case .ok(let r): return try r.body.json.items
        case .default(let s, let r): throw APIProblem(s, try? r.body.applicationProblemJson)
        }
    }
}

/// Plugin links on issue detail, opened in the system browser. Nothing is shown without links;
/// a failed request is only logged so it never holds up the detail.
struct PluginLinksSection: View {
    static let log = Logger(subsystem: "dev.schoty", category: "plugins")
    let links: [PluginLinkItem]
    @Environment(\.openURL) private var openURL

    var body: some View {
        if !links.isEmpty {
            Section(titled: "Plugins") {
                ForEach(Array(links.enumerated()), id: \.element.id) { index, link in
                    Button { openURL(link.url) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Label { Text(verbatim: link.label) } icon: { Image(systemName: "arrow.up.forward.app") }
                                .labelStyle(WrappingLabelStyle())
                            Text(verbatim: link.plugin).font(.footnote).foregroundStyle(.readableSecondary)
                        }
                    }
                    .accessibilityValue(link.url.absoluteString)
                    .accessibilityHint("Opens in the browser.")
                    .accessibilityIdentifier("pluginLink-\(index)")
                }
            }
        }
    }
}
