import Foundation
import SchotyAPI
import Testing
@testable import Schoty

/// V6-6: plugin links on issue detail use the URL the server built from IDs, https only.
struct PluginLinkTests {
    private let workspace = "0b6f3c1e-8f7a-4d2b-9c1e-2a3b4c5d6e7f"
    private let project = "1c7a4d2f-9a8b-4e3c-8d2f-3b4c5d6e7f80"
    private let issue = "2d8b5e3a-0b9c-4f4d-9e3a-4c5d6e7f8091"

    private func links(_ urls: [String]) throws -> [PluginIssueLink] {
        let items = urls.enumerated().map { index, url in
            ["installId": "3e9c6f4b-1cad-4a5e-8f4b-5d6e7f8091a\(index)", "pluginId": "dev.schoty.hello",
             "pluginName": "Hello", "label": "Open in Hello", "url": url]
        }
        let body = try JSONSerialization.data(withJSONObject: ["items": items])
        return try JSONDecoder().decode(Components.Schemas.PluginIssueLinkList.self, from: body).items
    }

    @Test func linkUsesTheURLAsReturned() throws {
        let returned = "https://hello.example.com/workspaces/\(workspace)/projects/\(project)/issues/\(issue)?from=schoty"
        let shown = PluginLinkItem.openable(try links([returned]))
        #expect(shown.count == 1)
        #expect(shown.first?.url.absoluteString == returned)
        #expect(shown.first?.label == "Open in Hello")
        #expect(shown.first?.plugin == "Hello")
    }

    @Test func nonHTTPSLinksAreIgnored() throws {
        let kept = "https://hello.example.com/issues/\(issue)"
        let shown = PluginLinkItem.openable(try links([
            "http://hello.example.com/issues/\(issue)", "javascript:alert(1)", "schoty://issue/\(issue)", "https:///no-host", "not a url", kept,
        ]))
        #expect(shown.map(\.url.absoluteString) == [kept])
    }
}
