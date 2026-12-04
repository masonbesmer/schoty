# ADR 0044 — Service identities and API tokens

- Status — Accepted
- Date — 2026-12-03

## Context

docs/16 V4-1 and docs/08 ("AI control plane", automation "scoped service identity") need non-human principals for automations, agents and MCP clients, and a credential for programs. ADR 0043 runs automation as the person who published the rule. Every existing authorization rule is written for organization members and project grants, and the API had only browser sessions and native access tokens.

## Decision

**Kinds of user.** Migration 00029 adds `users.kind` (`person` default, `service`). A service identity is a `service` user plus a `service_identities` row (organization, description, creator, `disabled_at`, version); its name is the user's display name and its id is the user id. It has an organization membership with role `member` and gets project access only through project grants, so it is assignable, mentionable and authorized exactly like a member. Its address is `svc-<uuid>@service.invalid` (RFC 2606 reserved, never routable). Organization owners and admins create, rename, disable and enable service identities (`/orgs/{org}/service-identities`); its membership role cannot be changed and it cannot be removed from the organization (disable it instead).

**No sign-in.** Service users have no password, passkey, single sign-on link, invitation or reset path. Password login, password reset issue and redemption, OIDC linking, passkey registration and login refuse them explicitly, and every browser session is created through one function that refuses non-person users. Invitations to their address cannot be accepted (the account exists and cannot sign in).

**API tokens.** `api_tokens` rows belong to one organization and one member (`ON DELETE CASCADE` from the membership): a person's own tokens (`/orgs/{org}/me/api-tokens`) or a service identity's (managed by organization owners and admins under `/orgs/{org}/service-identities/{id}/tokens`). The secret is `schoty_pat_` + 32 random bytes (base64url), returned once; only its SHA-256 hash and a short display prefix are stored. Scopes are a non-empty subset of `issues:read`, `issues:write`, `agent`, `mcp`; expiry is optional and at most one year. Creating a token requires recent authentication (10 minutes) and writes `api_token.created`; revoking writes `api_token.revoked`. Disabling a service identity sets the user inactive and revokes all its tokens in the same transaction. `last_used_at` is updated at most once a minute.

**Authentication.** A bearer value with the `schoty_pat_` prefix is resolved before any organization scope through the `SECURITY DEFINER` function `api_token_principal(hash)`, which returns only id, organization, user, scopes and last use for a live (unrevoked, unexpired) token of an active user. The principal carries `TokenID`, `TokenOrg` and `Scopes`. It is not attached as the request principal by the authentication middleware; only the token admission middleware on the generated API does that, after routing. So every route outside the generated API (the event stream, webhooks) treats a token as signed out (401).

**Scopes are deny-by-default.** `httpserver.tokenOperations` maps `METHOD route-pattern` to the scope it needs. An operation not in the table is refused with 403 `token_not_allowed`; a path whose `{org}` is not the token's organization is 404; a missing scope is 403 `insufficient_scope`. `issues:read` covers reading the organization, projects, issue types, milestones, labels, search, issue queries, issues, children, relations, transitions, comments, activity and Markdown; `issues:write` covers creating and updating issues, transitions and creating and editing comments. Account, session and security routes, instance administration, organization management (members, invitations, teams, grants, settings, Git, automations), export/import, the event stream and token management are never listed. `agent` and `mcp` exist now and gain operations in V4-3 and V4-4. A unit test checks the table against the generated routes and the refused areas. After admission the request runs with the token owner's ordinary authorization.

**Automation runAs.** `automation_rules.run_as` references a service identity of the same organization. Only project administrators edit rules (ADR 0043), and they may set `runAs` only to an active service identity that can edit issues in the project. When set, the executor acts as that identity and rechecks, in each step's transaction, that it is an active member who can edit issues in the project; otherwise the rule is disabled with `run_as_lost_access` and the run fails. Without `runAs` the owner rule of ADR 0043 applies unchanged. `runAs` is part of the rule input (`PUT` replaces it).

**Export.** Service identities are exported as members; tokens are never exported.

## Consequences

- Automations and agents act through the same authorization code as people; giving or taking a project grant is how access is controlled.
- A leaked token is limited to one organization and its scopes and can be revoked; it never reaches account or administrative operations.
- Personal tokens act as the person: a person with broad project access gets a token with the same project reach within its scopes.
- New operations are unreachable by tokens until they are added to the table.
- On import into another server, service identities become ordinary members without credentials; an administrator recreates service identities and tokens there.
