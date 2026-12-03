# ADR 0007 — native sign-in, passkeys and LAN TLS
Status: proven on hardware except OIDC (2026-11-29). Evidence: `go test -race ./internal/identity/...` (P0-5 core).

## Decided and proven
- Native app signs in through `ASWebAuthenticationSession` on the configured server's own HTTPS login page (passwords, passkeys, TOTP and OIDC all happen there, never in app UI or the editor WebView).
- Server issues a one-time authorization code bound to client id, exact redirect URI and PKCE S256 challenge (`plain` refused). Codes and refresh tokens are stored as SHA-256 hashes; codes live 60 s; any failed redemption consumes the code; concurrent redemption has exactly one winner.
- Refresh tokens rotate on every use; presenting a rotated token revokes the whole family (theft detection). Idle limit 7 days; absolute family limit 30 days fixed at sign-in and never extended by rotation (security review finding, fixed with tests).
- `internal/identity/nativeauth` holds this logic behind a `Store` interface; the SQL store with row-level single-use semantics lands in P1-2.

## Proven on the physical iPhone Duo
- Trusted LAN HTTPS on a Bonjour hostname with an operator-trusted private CA; untrusted CA rejected first (no bypass).
- Passkey registration (resident key, user verification required) and discoverable sign-in on the server's own page inside `ASWebAuthenticationSession`, RP ID = LAN hostname; custom-scheme callback with `state` check; PKCE exchange; replay rejected. Evidence: docs/evidence/p0-5/.
- Lesson: never put a custom-scheme URL in an `html/template` attribute whose name contains uri/url/src.

## Originally blocked (status above)
- **Passkeys across arbitrary self-hosted hostnames**: WebAuthn requires a secure context and an RP ID matching a trusted HTTPS hostname. Plan: LAN DNS name + certificate from an administrator-trusted private CA (e.g. mkcert), installed on the Mac and the device. Installing a CA changes system trust settings and needs explicit operator approval. Raw LAN IP + plain HTTP is not a supported passkey deployment.
- **OIDC test IdP** (Authentik-compatible) on a trusted hostname: same TLS prerequisite.
- **ASWebAuthenticationSession** end-to-end on simulator/device with the callback scheme `schoty://auth/callback` (or universal link once a domain exists).
These remain open for G0/M02. The localhost secure-context exception may be used for automated browser passkey tests (Playwright virtual authenticator) in P1-2, but that does not prove LAN deployment.
