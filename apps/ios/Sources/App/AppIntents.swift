import AppIntents
import Foundation

/// The account model intents act through: the app's own, so they share its `Accounts` (one
/// refresh at a time per account) and its navigation. Tests substitute a model.
@MainActor enum IntentHost {
    static var model = SchotyRoot.makeModel()
}

/// Failures intents report. Unreadable, trashed and unknown keys give the same message.
enum IntentFailure: Error, Equatable, CustomLocalizedStringResourceConvertible {
    case issueNotAvailable, projectNotAvailable, workspaceNotAvailable
    case failed(String)

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .issueNotAvailable: "That issue was not found or is not available."
        case .projectNotAvailable: "That project was not found or is not available."
        case .workspaceNotAvailable: "The workspace Schoty last opened is no longer available to this account. Open Schoty to choose another."
        case .failed(let message): "\(message)"
        }
    }
}

/// Opens My work of the account and workspace Schoty last opened (ADR 0063).
struct OpenMyWorkIntent: AppIntent {
    static let title: LocalizedStringResource = "Open My Work"
    static let description = IntentDescription("Opens My work in Schoty.")
    static var supportedModes: IntentModes { .foreground }
    /// Not from a locked device: every intent reads or writes the account's work.
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    @MainActor func perform() async throws -> some IntentResult {
        let model = IntentHost.model
        let (account, workspace, session) = try await model.intentSession()
        session.close()
        model.show(nil, account: account, workspace: workspace)
        return .result()
    }
}

/// Opens an issue by key when the account can read it; otherwise a neutral message.
struct OpenIssueIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Issue"
    static let description = IntentDescription("Opens an issue in Schoty by its key, such as CORE-12.")
    static var supportedModes: IntentModes { .foreground }
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    @Parameter(title: "Issue key") var key: String

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$key)") }

    @MainActor func perform() async throws -> some IntentResult {
        let model = IntentHost.model
        let (account, workspace, session) = try await model.intentSession()
        defer { session.close() }
        let issue: Issue
        do { issue = try await IssueAPI(session: session, workspace: workspace).issue(key.trimmingCharacters(in: .whitespaces).uppercased()) }
        catch let problem as APIProblem where [400, 403, 404].contains(problem.status) { throw IntentFailure.issueNotAvailable }
        catch { throw IntentFailure.failed(describe(error)) }
        model.show(issue.key, account: account, workspace: workspace)
        return .result()
    }
}

/// Creates an issue after the person confirms project and title. Never edits, moves or deletes.
struct CreateIssueIntent: AppIntent {
    static let title: LocalizedStringResource = "Create Issue"
    static let description = IntentDescription("Creates an issue in a Schoty project after you confirm it.")
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    @Parameter(title: "Project key") var project: String
    @Parameter(title: "Title") var issueTitle: String
    @Parameter(title: "Description", inputOptions: .init(multiline: true)) var details: String?
    /// One per intent instance: a perform the system runs again on it cannot create a second issue.
    let idempotencyKey = UUID().uuidString

    static var parameterSummary: some ParameterSummary {
        Summary("Create \(\.$issueTitle) in \(\.$project)") { \.$details }
    }

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let title = issueTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { throw $issueTitle.needsValueError("What is the issue’s title?") }
        let (_, workspace, session) = try await IntentHost.model.intentSession()
        defer { session.close() }
        let target: ProductProject
        do {
            let projects = try await session.projects(workspace: workspace)
            guard let found = projects.first(where: { $0.key.caseInsensitiveCompare(project.trimmingCharacters(in: .whitespaces)) == .orderedSame })
            else { throw IntentFailure.projectNotAvailable }
            target = found
        } catch let failure as IntentFailure { throw failure } catch { throw IntentFailure.failed(describe(error)) }
        try await requestConfirmation(actionName: .create, dialog: "Create “\(title)” in \(target.name)?")
        let text = details?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        do {
            let issue = try await IssueAPI(session: session, workspace: workspace).create(
                .init(projectId: target.id, title: title, description: text.isEmpty ? nil : textDocument(text)), idempotencyKey: idempotencyKey)
            return .result(dialog: "Created \(issue.key).")
        } catch { throw IntentFailure.failed(describe(error)) }
    }
}

struct SchotyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenMyWorkIntent(), phrases: ["Open my work in \(.applicationName)", "Show my work in \(.applicationName)"],
                    shortTitle: "My Work", systemImageName: "person.crop.circle.badge.checkmark")
        AppShortcut(intent: OpenIssueIntent(), phrases: ["Open an issue in \(.applicationName)"],
                    shortTitle: "Open Issue", systemImageName: "doc.text")
        AppShortcut(intent: CreateIssueIntent(), phrases: ["Create an issue in \(.applicationName)", "New \(.applicationName) issue"],
                    shortTitle: "Create Issue", systemImageName: "plus.circle")
    }
}
