// task test-plugin driver (V6-4): runs against the disposable stack of deploy/test-plugin.sh
// (real server and PostgreSQL, plugin-hello behind a throwaway CA). Exits nonzero on failure.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { createPluginClient, signWebhook, validateManifest } from "@schoty/plugin-sdk";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run task test-plugin`);
  return value;
}
const base = env("SCHOTY_PLUGIN_TEST_URL");
const setupToken = env("SCHOTY_PLUGIN_TEST_SETUP_TOKEN");
const pluginPort = Number(env("SCHOTY_PLUGIN_TEST_PLUGIN_PORT"));
const ca = readFileSync(env("SCHOTY_PLUGIN_TEST_CA_FILE"));
const credentialsDir = env("SCHOTY_PLUGIN_TEST_CREDENTIALS_DIR");
const COMMENT_TEXT = "Hello from plugin-hello";

let cookie = "";
async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(base + "/api/v2" + path, {
    method,
    headers: { Origin: base, Cookie: cookie, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: (text ? JSON.parse(text) : undefined) as Record<string, unknown> };
}

/** Calls plugin-hello on its published port, verifying its certificate for the name "plugin". */
function plugin(method: string, path: string, body = "", headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: pluginPort, servername: "plugin", ca, method, path, headers }, (res) => {
      let data = "";
      res.setEncoding("utf8").on("data", (c: string) => {
        data += c;
      });
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: data });
      });
    });
    req.on("error", reject).end(body);
  });
}

async function eventually<T>(what: string, f: () => Promise<T | undefined>, seconds = 60): Promise<T> {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await f();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function step(name: string) {
  console.info(`plugin test: ${name}`);
}

step("bootstrap the workspace admin");
const setup = await fetch(base + "/api/v2/setup", {
  method: "POST",
  headers: { Origin: base, "Content-Type": "application/json" },
  body: JSON.stringify({ setupToken, email: "plugin-admin@example.test", displayName: "Plugin admin", password: "plugin test fixture password" }),
});
assert.equal(setup.status, 201, "setup");
cookie = setup.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const workspace = ((await api("GET", "/workspaces")).json.items as { id: string }[])[0]?.id;
assert.ok(workspace, "workspace from setup (the server needs SCHOTY_SEED_STARTER=true)");
const project = ((await api("GET", `/workspaces/${workspace}/projects`)).json.items as { id: string }[])[0]?.id;
assert.ok(project, "project from setup");

step("fetch, validate, review and install the manifest");
const served = await plugin("GET", "/manifest.json");
assert.equal(served.status, 200, "manifest served");
const checked = validateManifest(served.body);
assert.ok(checked.ok, "manifest valid for the SDK");
const manifest = checked.value;
const review = await api("POST", `/workspaces/${workspace}/plugins/review`, { manifest });
assert.equal(review.status, 200, `review: ${JSON.stringify(review.json)}`);
assert.equal(review.json.endpointHost, "plugin:8443");
assert.ok((review.json.projects as { id: string }[]).some((p) => p.id === project), "project grantable");
const installed = await api("POST", `/workspaces/${workspace}/plugins`, { manifest, scopes: manifest.scopes, events: manifest.events, projects: [project], grant: "contributor" });
assert.equal(installed.status, 201, `install: ${JSON.stringify(installed.json)}`);
const installId = (installed.json.install as { id: string }).id;
const token = installed.json.token as string;
const webhookSecret = installed.json.webhookSecret as string;
writeFileSync(`${credentialsDir}/token`, token, { mode: 0o600 });
writeFileSync(`${credentialsDir}/webhook_secret`, webhookSecret, { mode: 0o600 });
const client = createPluginClient({ baseUrl: base, token });
const self = await client.GET("/workspaces/{workspace}/plugins/self", { params: { path: { workspace } } });
assert.equal(self.response.status, 200, "token reaches plugins/self");
assert.equal(self.data?.installId, installId);

step("create an issue and wait for the plugin's comment");
const issue = await api("POST", `/workspaces/${workspace}/issues`, { projectId: project, title: "Plugin test issue" }, { "Idempotency-Key": randomUUID() });
assert.equal(issue.status, 201, "issue created");
const issueId = issue.json.id as string;
const comments = await eventually("the plugin comment", async () => {
  const items = (await api("GET", `/workspaces/${workspace}/issues/${issueId}/comments`)).json.items as unknown[];
  return items.some((c) => JSON.stringify(c).includes(COMMENT_TEXT)) ? items : undefined;
});
assert.equal(comments.length, 1, "exactly one comment");
await eventually("the delivery recorded as delivered", async () => {
  const items = (await api("GET", `/workspaces/${workspace}/plugins/${installId}/deliveries`)).json.items as { eventType: string; status: string }[];
  return items.some((d) => d.eventType === "issue.created" && d.status === "delivered") ? true : undefined;
}, 15);

step("refuse unsigned, mis-signed, stale, replayed and malformed webhooks");
const id = randomUUID();
const body = JSON.stringify({ id, type: "plugin.ping", occurredAt: new Date().toISOString(), workspace, project: null, issue: null, comment: null });
const signed = (timestamp: number, secret = webhookSecret) => ({
  "Content-Type": "application/json",
  "Schoty-Webhook-Id": id,
  "Schoty-Webhook-Timestamp": String(timestamp),
  "Schoty-Webhook-Signature": signWebhook(secret, id, String(timestamp), body),
});
const now = Math.floor(Date.now() / 1000);
assert.equal((await plugin("POST", "/webhook", body, { "Content-Type": "application/json" })).status, 401, "unsigned");
assert.equal((await plugin("POST", "/webhook", body, signed(now, "schoty_whs_wrong"))).status, 401, "wrong secret");
assert.equal((await plugin("POST", "/webhook", body, signed(now - 600))).status, 401, "stale timestamp");
const fresh = signed(now);
assert.equal((await plugin("POST", "/webhook", body, fresh)).status, 204, "valid delivery accepted");
assert.equal((await plugin("POST", "/webhook", body, fresh)).status, 401, "replayed delivery");
const oddId = randomUUID();
const odd = JSON.stringify({ id: oddId, type: "issue.exploded" });
const oddHeaders = { "Content-Type": "application/json", "Schoty-Webhook-Id": oddId, "Schoty-Webhook-Timestamp": String(now), "Schoty-Webhook-Signature": signWebhook(webhookSecret, oddId, String(now), odd) };
assert.equal((await plugin("POST", "/webhook", odd, oddHeaders)).status, 400, "signed body of the wrong shape");

step("uninstall and check the token is refused");
const current = await api("GET", `/workspaces/${workspace}/plugins/${installId}`);
const removed = await api("DELETE", `/workspaces/${workspace}/plugins/${installId}`, undefined, { "If-Match": String(current.headers.get("ETag")) });
assert.equal(removed.status, 204, `uninstall: ${JSON.stringify(removed.json)}`);
const after = await client.GET("/workspaces/{workspace}/plugins/self", { params: { path: { workspace } } });
assert.equal(after.response.status, 401, "token refused after uninstall");
const finalComments = (await api("GET", `/workspaces/${workspace}/issues/${issueId}/comments`)).json.items as unknown[];
assert.equal(finalComments.length, 1, "still exactly one comment");
step("passed");
