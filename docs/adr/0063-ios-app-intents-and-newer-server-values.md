# ADR 0063 — iOS App Intents and newer server values

- Status — Accepted
- Date — 2026-12-05

## Context

V8-5 (docs/21 "App Intents (iOS)", "Compatibility policy") adds Shortcuts and Siri actions to the iOS app and makes the app survive values a newer server sends (docs/COMPATIBILITY.md: iOS N−1 against server N). The app keeps one account model (`AccountScreenModel`) with one `Accounts` actor; refresh tokens are single use, so two `Accounts` reading the same Keychain item would race on a refresh and the loser would sign the account out. The generated Swift client decodes closed enums (`@frozen`), so an additive enum value fails the whole response with a `DecodingError` inside the runtime's `ClientError`.

## Decision

- **Which account.** Intents act for the account and organization the app last opened: `selectOrganization` saves `IntentScope` (`AccountKey` — server URL, instance ID, user ID — and organization ID) in the app's `UserDefaults`. No token or other credential is written there; the session is opened through the app's own `Accounts` (Keychain, the same refresh path, instance check before any credential is sent). `IntentHost.model` is that model; `SchotyRoot` uses the same instance, so an intent never creates a second `Accounts`. A scope whose account is no longer saved (signed out, forgotten) or whose session the server ended throws `AppIntentError.UserActionRequired.signin`; nothing is sent.
- **Intents.** `OpenMyWorkIntent` and `OpenIssueIntent` (`supportedModes .foreground`) hand an `OpenIssueRequest` to the model, which opens that account and organization (as a tapped notification does; a nil key means My work). `OpenIssueIntent` first reads the issue by key (trimmed, upper-cased) with the account; 400, 403 and 404 all give "That issue was not found or is not available." and open nothing, so an unreadable, trashed and unknown key look the same. `CreateIssueIntent` (`project` key, `issueTitle`, optional `details`; background) resolves the project among those the account can read (an unknown or unreadable key gives the same neutral project message), then `requestConfirmation(actionName: .create, dialog: "Create “title” in project?")`, then calls `createIssue` with an idempotency key fixed for the intent instance, so a re-run `perform()` cannot create twice; the description is plain text paragraphs (`textDocument`). No intent deletes, transitions or edits. `SchotyShortcuts` exposes the three as App Shortcuts. Errors are `CustomLocalizedStringResourceConvertible` (`IntentFailure`) or the system's sign-in error.
- **Project as a string.** The project parameter is its key, not an `AppEntity`: an entity query would need the network and the scope for every Shortcuts editor suggestion. It can become an entity later without changing the intent's type name.
- **Newer server values.** `describe(_:)` maps a `ClientError` whose underlying error is a `DecodingError` (and a bare `DecodingError`) to "This server is newer than the app. Update Schoty."; every screen that shows `describe` (board, list, issue detail, My work, dashboards, …) shows that message instead of a generic failure. Saved views are fetched as raw JSON (`APISession.get`, same bearer middleware and renewal as generated calls) and decoded one item at a time; an item that does not decode is listed in the sidebar by name with the same message, and the other views load. `#if DEBUG` UI tests name one view in `SCHOTY_UITEST_NEWER_VIEW` to stand in for a newer value, since the product server only sends values this app knows; unit tests decode a real unknown enum value.

## Consequences

- The scope is the last opened organization on this device, not a choice in Shortcuts; a person with several accounts runs intents against the one they used last.
- Generated types stay closed; tolerance is per screen and for the saved-view list only. Other lists still fail as a whole, with the update message.
- `IntentScope` survives sign-out but is useless without the Keychain item; it holds no secret.
- Board background images (ADR 0061) are fetched with the session and kept in memory for the workspace only; reference chips and "Referenced by" use the read-only attributes and endpoint from ADR 0060.
