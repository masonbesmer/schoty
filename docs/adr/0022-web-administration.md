# ADR 0022 — Web administration screens

- Status — Accepted
- Date — 2026-12-01

## Scope and permissions

Settings at `/?org=…&settings=…` has five sections: Projects, Teams, Members, Types and fields, and Workflows. Every member sees Projects and Teams. Projects lists only projects whose `capabilities.administer` is true. Members, Types and fields, and Workflows appear only for organization owners and admins. A direct link to a hidden section shows a permission message. The server still makes every decision: the UI never assumes success, and the browser test checks that a member's direct API calls are rejected.

Endpoints that require recent authentication, such as role changes, removals, and invitation revocation, return `recent_auth_required`. The client then asks for the password, calls `POST /auth/reauthenticate`, and retries the same action once. The password is not stored.

## Configuration flows

- Fields: editing a field runs the server preview first. If stored values or binding defaults no longer fit, the client shows the counts and offers one explicit action that clears them. Replacement values per issue remain an API-only option.
- Workflows: the editor changes statuses, transitions, and two kinds of rules. Conditions can be a list of roles. Validators can require fields, completed children, and no open blockers. A rule outside that shape is shown as custom and kept unchanged. Publication always previews first. Removed statuses get an issue mapping, board mappings can be re-pointed or removed, and publishing uses the preview token.
- Project types: managers turn types on or off, choose bound fields and creation requirements, and bind the latest published version of a workflow. The server rejects bindings that would change existing statuses' categories.
- Boards: view editors map each readable project status to a column with a per-column default, and can rename, reorder, add, or remove columns. View sharing changes the scope through the existing saved-view update. It is refused in the client when the reader cannot see the full saved query.

## Custom field values

Issue create and the issue panel render bound fields by kind. Person fields are read-only in the web client until an authorized people picker exists. Listing members is an admin-only endpoint, so a picker needs a scoped user lookup first.
