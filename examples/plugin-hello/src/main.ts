// plugin-hello: a minimal Schoty plugin (docs/18 V6-4). It serves its manifest, verifies
// webhooks, and comments "Hello from plugin-hello" on every new issue through the API.
//
// Environment (secrets are read from the file, or the variable, on every request, so the
// plugin can start before it is installed and a rotated secret applies without a restart;
// they are never logged):
//   SCHOTY_URL                           base URL of the Schoty instance, e.g. https://schoty.example.com
//   PLUGIN_PUBLIC_URL                    this service's https origin, e.g. https://hello.example.com
//   PLUGIN_TOKEN_FILE | PLUGIN_TOKEN     install API token (schoty_pat_…)
//   PLUGIN_WEBHOOK_SECRET_FILE | PLUGIN_WEBHOOK_SECRET   webhook secret (schoty_whs_…)
//   TLS_CERT_FILE, TLS_KEY_FILE          certificate and key (the endpoint must be https)
//   PORT                                 listen port, default 8443
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import {
  createPluginClient,
  parseWebhookEvent,
  ReplayGuard,
  validateManifest,
  verifyWebhook,
  WebhookVerificationError,
  type PluginManifestInput,
  type WebhookEvent,
} from "@schoty/plugin-sdk";

const MAX_BODY_BYTES = 1 << 20;
const COMMENT_TEXT = "Hello from plugin-hello";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** The secret from NAME_FILE or NAME, read now; undefined until it is provisioned. */
function secret(name: string): string | undefined {
  const file = process.env[name + "_FILE"];
  if (file) {
    try {
      return readFileSync(file, "utf8").trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return process.env[name] || undefined;
}

const schotyUrl = required("SCHOTY_URL");
const publicUrl = required("PLUGIN_PUBLIC_URL").replace(/\/+$/, "");

const manifestInput: PluginManifestInput = {
  manifestVersion: 1,
  id: "dev.schoty.plugin-hello",
  name: "Hello",
  publisher: "Schoty examples",
  version: "1.0.0",
  description: `Comments "${COMMENT_TEXT}" on new issues.`,
  apiVersion: 2,
  endpoint: publicUrl + "/webhook",
  scopes: ["issues:read", "issues:write"],
  events: ["issue.created", "plugin.ping"],
  configSchema: { type: "object" },
};
const checked = validateManifest(manifestInput);
if (!checked.ok) throw new Error(`invalid manifest: ${checked.field} (${checked.code})`);
const manifestJSON = JSON.stringify(checked.value);

const guard = new ReplayGuard();

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function comment(event: WebhookEvent, token: string): Promise<void> {
  if (event.type !== "issue.created") return;
  const client = createPluginClient({ baseUrl: schotyUrl, token });
  const path = { workspace: event.workspace, issue: event.issue };
  const issue = await client.GET("/workspaces/{workspace}/issues/{issue}", { params: { path } });
  const etag = issue.response.headers.get("ETag");
  if (!issue.response.ok || !etag) throw new Error(`read issue: HTTP ${String(issue.response.status)}`);
  const created = await client.POST("/workspaces/{workspace}/issues/{issue}/comments", {
    // The delivery id is the same on every attempt, so a retry cannot comment twice.
    params: { path, header: { "If-Match": etag, "Idempotency-Key": `plugin-hello-${event.id}` } },
    body: { body: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: COMMENT_TEXT }] }] } },
  });
  if (!created.response.ok) throw new Error(`create comment: HTTP ${String(created.response.status)}`);
}

async function webhook(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  if (!body) return void res.writeHead(413).end();
  const webhookSecret = secret("PLUGIN_WEBHOOK_SECRET");
  const token = secret("PLUGIN_TOKEN");
  // Not provisioned yet: 503 makes the server retry later.
  if (!webhookSecret || !token) return void res.writeHead(503).end();
  let id: string;
  try {
    ({ id } = verifyWebhook({ secret: webhookSecret, headers: req.headers, body }));
  } catch (e) {
    if (!(e instanceof WebhookVerificationError)) throw e;
    console.warn(`webhook refused: ${e.reason}`);
    return void res.writeHead(401).end();
  }
  const state = guard.begin(id);
  if (state !== "new") {
    // In progress: 503 so the server retries after this attempt finishes. Done: replay.
    console.warn(`webhook ${id} refused: ${state}`);
    return void res.writeHead(state === "in_progress" ? 503 : 401).end();
  }
  let event: WebhookEvent;
  try {
    event = parseWebhookEvent(body);
  } catch {
    // Signed but not an event this plugin understands: retrying will not help.
    guard.complete(id);
    console.warn(`webhook ${id} refused: unexpected body`);
    return void res.writeHead(400).end();
  }
  try {
    await comment(event, token);
    guard.complete(id);
    console.info(`webhook ${id} ${event.type} handled`);
    res.writeHead(204).end();
  } catch (e) {
    // Let the server's retry (same id) through.
    guard.forget(id);
    console.error(`webhook ${id} failed: ${e instanceof Error ? e.message : "error"}`);
    res.writeHead(500).end();
  }
}

const tls = { cert: readFileSync(required("TLS_CERT_FILE")), key: readFileSync(required("TLS_KEY_FILE")) };
const server = createServer({ ...tls, requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
  const route = `${req.method ?? ""} ${req.url ?? ""}`;
  if (route === "GET /manifest.json") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(manifestJSON);
  } else if (route === "POST /webhook") {
    webhook(req, res).catch(() => res.headersSent || res.writeHead(500).end());
  } else {
    res.writeHead(404).end();
  }
});
server.listen(Number(process.env.PORT ?? 8443), () => {
  console.info(`plugin-hello listening for ${manifestInput.endpoint}`);
});
process.on("SIGTERM", () => server.close());
