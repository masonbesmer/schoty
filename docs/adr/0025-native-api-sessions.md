# ADR 0025 — Native API sessions and server switching

- Status — Accepted
- Date — 2026-12-01
- Amends — ADR 0013 (instance check timing)

## Session scope

`Accounts.session(for:)` returns an `APISession` for one account key (normalized API origin, installation ID, account ID). Feature models call the generated `Client` it holds. The `SessionBearer` middleware adds that account's access token, refuses any base URL other than the account's server, and after a 401 drops the token, refreshes once, and replays the request. A request body that cannot be replayed is not retried.

`APISession.close()` makes the middleware throw `CancellationError` before sending and after receiving. The account screen closes the current session before every account, server, sign-out, or forget change, so a late response from the old scope never reaches a model. Feature models in P4-2 and later receive the session from the account screen and must not build their own clients.

## Instance check

ADR 0013 verified the installation ID before every authenticated request. That doubled the request count for the daily issue screens. The check now runs:

- when a session opens, before any access token is sent, and
- before every refresh-token grant, because the refresh token outlives sessions and is the most valuable credential.

Within an open session, access tokens go only to the verified origin. TLS protects that origin on non-loopback hosts, and plain HTTP is accepted only for loopback. A short-lived access token sent to a replaced loopback service is the remaining exposure, and it is limited to the token's lifetime.

## Revocation

When the server rejects the access token and the refresh grant returns `invalid_grant`, the Keychain entry is removed and the session throws `signInRequired`. The account screen clears all workspace content, keeps other accounts untouched, and shows which account and server ended, with a "Sign in again" action for that server. Other accounts' sessions and Keychain entries are unaffected.

## Tests

`task test-ios-product` now starts two independent disposable instances (separate databases, secrets, and installation IDs). The live test signs the same email into both, checks separate Keychain entries and organizations, checks that server B denies server A's organization ID, revokes A's native session from A's web session list, and confirms that only A ends.
