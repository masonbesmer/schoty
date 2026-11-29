# ADR 0008 — accounts, sessions and second factors
Status: accepted (2026-11-29). Evidence: `make test-integration` (internal/identity, internal/httpserver), P1-2 entries in docs/STATUS.md.

## Decisions
- **Bootstrap**: setup tokens come only from the operator CLI (`atlas admin setup-token`, 1 h, single use, hashed). `POST /setup` locks the `instance_settings` row; exactly one first admin.
- **Passwords**: Argon2id m=19 MiB, t=2, p=1 (OWASP baseline; ~19 ms on Apple M-series, to be measured on Pi-class hardware in M20), 12–256 chars, parameters encoded per hash with rehash-on-login. Unknown accounts verify against a dummy hash.
- **Browser sessions**: 256-bit opaque cookie, SHA-256 at rest, `__Host-` + Secure over HTTPS, HttpOnly, SameSite=Lax; idle 7 d, absolute 30 d; status/revocation checked on every request.
- **CSRF**: non-bearer unsafe `/api` requests must carry this instance's exact Origin; SameSite=Lax is defence in depth.
- **Login rate limits** (revised after security review): ≤20 attempts/min per IP; ≤5 failures/min per account+IP (blocks that address even with the right password, so it gives no oracle); ≤100 failures/15 min per account across all IPs. An attacker on one address cannot lock out the user on another. Residual risk: a large distributed attacker can lock an account for up to 15 minutes; accepted for 2–10 user installs, revisit with step-up challenges if needed. Limits are in-process (one app instance per database).
- **TOTP**: RFC 6238 SHA-1/6 digits/30 s, ±1 step, last-used step stored (no replay), secret AES-256-GCM under the instance master key with `totp:<user>` as AAD; fail closed without a key. Enrolment/disable need a password confirmation within 10 minutes (`/auth/reauthenticate`). An active factor must be disabled before re-enrolling.
- **MFA flow**: password login on a TOTP account yields an MFA-pending session (10 min, no access except second-factor endpoints and logout). Success rotates the session secret (anti-fixation) and grants full lifetime. 10 recovery codes (80-bit), hashed, single use; second-factor attempts ≤5/min per user.
- **Recovery**: admin-issued single-use reset link (24 h); signs out everywhere; does not remove second factors. No email/SMS.
- **Audit**: security events in append-only `audit_events` (app role has no UPDATE/DELETE), never secrets.

- **Passkeys**: RP ID = base URL host, single origin, off unless HTTPS/localhost; resident key + UV required; ceremonies single-use and consumed before verification; clone warnings rejected; a UV passkey sign-in is a full session.
- **Native apps** (revised after security review): `GET /auth/authorize` never issues a code; it validates and routes to a consent page. The code is issued only by an Origin-checked `POST /auth/authorize` after the signed-in user approves, so an app hijacking the `atlas://` scheme cannot get silent codes. The native session inherits the browser session's recent-auth time (migration 00003), so a stale browser session cannot mint step-up rights. Universal-link redirects (RFC 8252 §8.6) are preferred once a domain exists. Then: authorization code + PKCE S256 for registered public clients with exact redirect URIs (invalid requests never redirect); one session per device with 15-min access tokens and rotating refresh tokens (reuse revokes the device); codes consumed before verification so failed attempts burn them.
- **OIDC** (one optional provider, e.g. Authentik): code + PKCE + state + nonce, ID token issuer/audience/expiry/signature checks via go-oidc; identities keyed by (issuer, subject); **no account creation and no email matching** — a signed-in user with recent auth links explicitly; one identity per account. OIDC sign-in still requires TOTP when the account has it. Discovery is lazy so an IdP outage never blocks startup; only the configured issuer is contacted.

## Deferred
- Org membership on invite redemption (P1-3). Linking an OIDC identity during invite redemption (P1-5 UI).
- Web pages for login/MFA/passkeys/SSO (P1-5) and iOS switch from `authpoc` to these endpoints with Keychain storage (P1-5/P4-1).
- OIDC verified against a fake provider only; a real Authentik instance is not yet tested.
