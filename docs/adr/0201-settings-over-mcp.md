# ADR 0201 — An agent changes the workspace's settings: the `settings` token scope and the MCP settings tools

- Status — Accepted (the owner asked for it on 2026-12-25 and decided §3 the same day; how it works was chosen while building and is not reviewed by
  him yet)
- Date — 2026-12-25
- Amends — ADR 0044 (what a token may call), ADR 0047 and ADR 0140 (the MCP tools), ADR 0174 (recent sign-in)

## Context

The owner finds the pipeline settings hard to use and would rather ask Claude to change them: "an MCP (or maybe an api wrapper or something)"
over all settings, not only pipelines, and without approvals or confirmation steps per call. Until now a token reached issues and the agent protocol only
(ADR 0044): settings needed a signed-in session. The REST API has about 320 operations, 134 of them settings of a workspace, so one tool for each
would fill an agent's context before it did anything.

## Decision

1. **A new scope, `settings`,** beside `issues:read`, `issues:write`, `agent` and `mcp` (migration 00200). Only a person's own token can have
   it: 422 for a service identity's, and plugin manifests cannot ask for it. Tokens never change scope, so nobody has it until they make a token with it.
   It gives no right of its own. Each request passes the same admission, two-factor policy, role and project checks, versions, limits and audit as before,
   as the person whose token it is.
2. **What it reaches is a list,** `settingsOperations`, over REST and MCP alike. Every workspace operation of the contract is either on it or on
   `settingsClosed` with a reason, and a test fails for one that is on neither, so a new endpoint stays closed until someone decides. A token without the scope
   gets the answers it got before.
3. **Making the token stands for the password confirmation** of the operations in `settingsConfirmed`. Some settings ask a session for a password
   confirmed in the last 10 minutes, which a token can never have. Making a token with any scope asks for one, and that counts for: workflows, issue types,
   custom fields, creating, editing, archiving, deleting and undeleting projects, project grants, members and their roles, invitations, and budgets.
   The owner was told the risk, that whoever gets hold of the token could change members and roles, and answered on 2026-12-25: "yes, let the mcp change
   all of those too". The list names operations; the check is not off for tokens. An operation that starts to ask for a confirmation is refused
   (`recent_auth_required`, which tells to use the web app) until it is added, and sessions and other tokens keep the check. Loosening who may publish
   public boards, changing the two-factor policy and putting a public board back online are not on the list, so they still need the web app.
4. **Never, whatever the scope.** Asking for one of these says why.

   | Closed | Because |
   |---|---|
   | API tokens and service identities' tokens: list, create, revoke; run tokens | a token must not make or widen tokens |
   | Webhook secrets, new public board links, plugin installs and secrets | the answer holds a secret |
   | Git connections, model providers and plugins: create, change, delete (reading them is open) | stored credentials |
   | Passwords, two-factor, passkeys, sessions, the account, everything under `/admin` (accounts, workspaces, backup) | outside the workspace |
   | Deleting the workspace, purging a project, workspace export and import, CSV import | gone for good, or all data at once |
   | Approvals, of agents and of issues | a person's own decision |
   | The audit log | signed-in people only (ADR 0054) |
   | Issues, comments, agent runs, files | not settings; the issue and agent scopes have their own tools |

   **An invitation is made without its token.** The answer to `createWorkspaceInvite` and `renewWorkspaceInvite` normally holds the one-time token with
   which anyone can join as the invited person. A caller with an API token does not get it (`WorkspaceInviteCreated.token` is optional now). The invitation is
   listed under Members; New token there makes one to send.
5. **Three MCP tools,** listed only for tokens with the scope:
   - `find_settings_operations` searches the operations by words, and describes one: path, query and the JSON Schema of the body.
   - `call_settings_operation` calls one with path parameters, query, body and `version` (sent as `If-Match`). The workspace is filled in.
   - `set_pipeline` creates or replaces a pipeline from its stages and publishes it. Problems come back as a list per stage and the draft is kept.

   A call is a request to the server's own router with the caller's token, in process. There is no second authorization, validation or audit to keep in
   step. The descriptions come from the OpenAPI contract, which the generator now embeds in the server, so a described operation is what is served.
6. **No confirmation step per call,** as the owner asked. What protects a change is the version check and the audit log, which has the token's id with every write.
   Invitations made with a token had lost it on the way; they have it now.

## Considered

- *A tool per setting:* clearer names, but over a hundred tools, and a new one by hand for every endpoint. Pipelines got one because creating and publishing
  took three calls with a version carried between them.
- *A command-line wrapper over REST:* the client setup exists for MCP, and REST with this scope serves scripts too.
- *Letting the tools call the services directly,* as the issue tools do: every check that sits in the HTTP layer would have to be repeated.

## Consequences

- A leaked settings token is worth as much as its owner's role: an owner's can remove people, make another owner and change what agents and automation rules do.
  It cannot make itself permanent through a new token, but a person it invites or promotes, or access it gives to a service identity, stays after
  it is revoked. Give it an expiry, keep it as a secret, and look at the audit log's `tokenId` when in doubt.
- An agent that reads hostile text (an issue, a web page) while it has this token can be talked into a change. Issue text and names in answers are
  marked untrusted, which is advice to the model and not a barrier. Leave the scope off tokens for agents that work on others' text.
- Project grants are open, so a settings token can widen what existing tokens of a service identity reach, as its person can.
- The embedded contract adds `kin-openapi` and three modules it needs to the server binary, all under licenses already allowed.
- One token makes at most 30 writes a minute over MCP (ADR 0047).
