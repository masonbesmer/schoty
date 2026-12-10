# Schoty plugin SDK and author guide

A Schoty plugin is an external HTTPS service. Schoty never loads or runs plugin code, in the server or in the browser. Your service receives signed webhooks that carry IDs only, and it reads or changes data through the Schoty API with the install's own token. Design: docs/18-v0.6.md, ADR 0053.

`@schoty/plugin-sdk` is TypeScript with no runtime dependencies beyond the generated API client (`@schoty/sdk`). It provides:

- `validateManifest(jsonTextOrValue)` and `validateConfig(schema, values)`: the server's validation rules. Both return `{ ok: true, value }` or `{ ok: false, field, code }`, where `field` names the first invalid member (`links[0].url`).
- `verifyWebhook({ secret, headers, body })`, `signWebhook(...)` and `WebhookVerificationError`.
- `parseWebhookEvent(body)` and the `WebhookEvent` union (`IssueEvent | CommentEvent | PingEvent`).
- `ReplayGuard`: tracks delivery IDs (in progress or done) with a TTL.
- `createPluginClient({ baseUrl, token })`: the typed API client, authenticated with the install token.
- Types: `PluginManifest`, `PluginManifestInput`, `ConfigSchema`, `Scope`, `EventType`, `SCOPES`, `EVENT_TYPES`.

The package exports TypeScript sources. Use it with Node 24+ (which strips types) or with a bundler. `examples/plugin-hello` is a complete plugin: about 140 lines of `node:https`, no framework.

## Manifest

The manifest is JSON (`packages/api-contract/plugin-manifest.schema.json`, at most 64 KiB). Unknown members are refused.

| Member | Rule |
|---|---|
| `manifestVersion` | `1` |
| `id` | Reverse-DNS, lowercase: `dev.example.hello`. One install per workspace. |
| `name`, `publisher` | 1–100 characters. |
| `description` | Optional, at most 1000 characters. |
| `version` | Semver: `1.2.3`, `1.2.3-beta.1`. |
| `apiVersion` | `2` |
| `endpoint` | `https://` URL that receives the webhooks. No credentials, query or fragment. The host is stored in IDNA ASCII form (`xn--…`). |
| `scopes` | Non-empty, without duplicates: `issues:read`, `issues:write`, `agent`, `mcp`. Request only what you use. |
| `events` | Optional, without duplicates: see [Events](#events). |
| `configSchema` | `{ "type": "object", "properties": {...}, "required": [...] }`, at most 50 flat properties and 16 KiB. Each property has `type` `string` (optional `enum`, `minLength`, `maxLength` ≤ 10000), `number` (`minimum`, `maximum`) or `boolean`, and a `title` (optional `description`). No other keywords: no `$ref`, nesting or secret fields. |
| `links` | At most 5 `{ "label", "url" }` links shown on issue detail. The URL must have the endpoint's scheme, host and port. It may hold `{workspace}`, `{project}` and `{issue}` only in the path and query, and these are filled with IDs. |

Names, publishers, descriptions, link labels, config titles, config descriptions and enum values may not contain control or format characters (line breaks, zero-width characters, bidi controls). This keeps the install review from being disguised.

Validate before you publish a manifest:

```ts
import { validateManifest } from "@schoty/plugin-sdk";
const result = validateManifest(manifestJSON);
if (!result.ok) throw new Error(`${result.field}: ${result.code}`);
```

The SDK runs every case in `packages/api-contract/fixtures/plugin-manifests.json`, the same cases the server tests, including those marked `serverOnly` (same origin for links, look-alike hosts, schema size).

Configuration values set at install or later are checked against `configSchema`: only known keys, required keys present, correct types, enum and limits, and strings at most 1000 characters unless `maxLength` says otherwise. Read them with `GET /workspaces/{workspace}/plugins/self`.

## Install review

Schoty never fetches a manifest. A workspace owner or admin pastes it, and the server validates it and shows a review: publisher, endpoint host, scopes, events, links, and the projects that can be granted. The admin chooses projects and a grant level (`viewer` or `contributor`), confirms their password, and installs. The install request must repeat exactly the reviewed scopes and events.

The install creates a service identity for the plugin. Its API token (`schoty_pat_…`) and webhook secret (`schoty_whs_…`) are shown **once**. Store both as secrets (files or a secret manager). Never put them in code, logs or URLs.

## Scopes and project access

The token reaches only the granted projects. Other projects answer 404, even ones visible to the whole workspace. It can use only the manifest's scopes: a missing scope answers 403 `insufficient_scope`. Plugin and workspace management are always refused to tokens. `GET /workspaces/{workspace}/plugins/self` returns the install's manifest, configuration and granted projects.

```ts
import { createPluginClient } from "@schoty/plugin-sdk";
const client = createPluginClient({ baseUrl: "https://schoty.example.com", token });
const { data } = await client.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue } } });
```

Mutations follow the normal API rules. For example, creating a comment needs `If-Match` with the issue's `ETag` and an `Idempotency-Key`. Derive the key from the webhook ID so that a retried delivery cannot act twice.

## Events

| Type | `project` | `issue` | `comment` |
|---|---|---|---|
| `issue.created`, `issue.updated`, `issue.transitioned` | ID | ID | `null` |
| `issue.deleted` (trashing an issue) | ID | ID | `null` |
| `comment.created` | ID | ID | ID |
| `plugin.ping` (sent from the admin page) | `null` | `null` | `null` |

The body is `{ id, type, occurredAt, workspace, project, issue, comment }` and carries IDs only. `id` equals the `Schoty-Webhook-Id` header. Fetch anything else through the API. Events are delivered only for projects the install was granted when the event happened, and only while the plugin's identity can still read them. Issue events (other than `issue.deleted`) for an issue trashed before delivery are skipped.

## Verifying webhooks

Each delivery is a `POST` to the endpoint with these headers:

- `Schoty-Webhook-Id`: the delivery ID, the same on every retry.
- `Schoty-Webhook-Timestamp`: Unix seconds of this attempt.
- `Schoty-Webhook-Signature`: `v1=` + base64(HMAC-SHA256(secret, `id + "." + timestamp + "." + body`)). The key is the secret's UTF-8 bytes.

```ts
import { parseWebhookEvent, ReplayGuard, verifyWebhook, WebhookVerificationError } from "@schoty/plugin-sdk";
const guard = new ReplayGuard();

// body: the raw request bytes, read before any JSON parsing
let id;
try {
  ({ id } = verifyWebhook({ secret, headers: req.headers, body }));
} catch (e) {
  if (e instanceof WebhookVerificationError) return reply(401);
  throw e;
}
const state = guard.begin(id);
if (state === "in_progress") return reply(503); // Schoty retries later
if (state === "done") return reply(401); // replayed
let event;
try {
  event = parseWebhookEvent(body);
} catch {
  guard.complete(id);
  return reply(400); // signed, but not an event you understand: not retried
}
try {
  await handle(event);
  guard.complete(id);
  reply(204);
} catch {
  guard.forget(id);
  reply(500); // Schoty retries with the same id
}
```

`verifyWebhook` compares in constant time (`crypto.timingSafeEqual`). It refuses a timestamp more than 5 minutes from your clock, in either direction (`toleranceSeconds`); a non-finite clock or tolerance throws `RangeError`. It accepts the delivery if any of several space- or comma-separated `v1=` values matches; values are compared as canonical base64 text. Verify the exact bytes you received: re-serialized JSON will not match. Keep the secret out of logs. The shared vectors are in `packages/api-contract/fixtures/webhook-signatures.json`.

## Retries and deduplication

- A 2xx answer means delivered.
- 429, 5xx, timeouts and network errors are retried with backoff: 30 s, doubling up to 32 minutes, 8 attempts in all.
- Any other status, including redirects, drops the delivery.
- Schoty waits at most 10 s for an answer and sends at most one delivery per install at a time. Answer quickly and do slow work in the background.

Delivery is at least once, so deduplicate by `Schoty-Webhook-Id`. `ReplayGuard` keeps IDs for 10 minutes by default (twice the timestamp tolerance, the window in which a captured delivery could still verify). `begin(id)` answers `new` (now in progress), `in_progress` (answer 503 so Schoty retries after the first attempt finishes) or `done` (refuse the replay); `complete(id)` marks it done, and `forget(id)` lets Schoty's retry through after your own failure. The guard is in memory: when you run several instances, record IDs in shared storage (for example, a unique key in your database) instead. Admins see the last 100 deliveries (status, attempts, response code) on the plugin's page.

## Endpoint rules (SSRF policy)

- Only `https`. Plain HTTP is never used, TLS is always verified, and redirects are never followed.
- The endpoint must resolve to a public address. The address is checked at connect time. Unless allowlisted, IP literals and `localhost` are refused at review.
- An operator can allow hosts on a private network by listing them in `SCHOTY_PLUGIN_PRIVATE_HOSTS`. They still need https with a certificate trusted by the system roots or by `SCHOTY_GIT_CA_FILE` (docs/INSTALL.md "Plugins").
- Connecting, the TLS handshake and the response headers each have 5 s, and the whole request has 10 s.

## Disable, rotate, uninstall

- **Disable** stops webhooks, and the token answers 401 at once. A request already in flight (at most 10 s) is not recalled. Deliveries pending at disable are recorded `skipped` and are not sent after **Enable**, which resumes the token and new webhooks.
- **Rotate secret** shows a new secret once and signs later attempts with it. `plugin-hello` reads its secret file on every request, so a rotation applies without a restart.
- **Uninstall** revokes the token (401), disables the identity, drops pending deliveries, and deletes the secret, configuration and delivery log. Installing again creates a new identity, token and secret.

## Example and tests

`examples/plugin-hello` serves its manifest at `/manifest.json` and verifies webhooks. It refuses unsigned, mis-signed, stale and replayed deliveries with 401, answers 503 to a delivery that is still being handled and 400 to a signed body that is not an event, and on `issue.created` comments "Hello from plugin-hello" through the API. It is configured through environment variables, listed at the top of `src/main.ts`; secrets come from `*_FILE` paths or variables and are never logged.

- `task test-unit` runs this package's unit tests: the shared manifest, configuration and signature fixtures, the replay guard and the client.
- `task test-plugin` starts a disposable server stack, installs the example through the real review and install API behind a throwaway CA, and checks the comment. It also checks that unsigned, mis-signed, stale and replayed webhooks get 401, a signed malformed body gets 400, and that the token gets 401 after uninstall.
