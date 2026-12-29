import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA fix run 2, batch F2 (2026-12-15): MCP transitions for agents (A11-1, A11-2, A11-3, ADR 0115) and a retried
// automation webhook in the run history (A10-7).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";
let project = "";

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (workspace) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `f2-${run}`, key: `F${run.toUpperCase()}`, name: `F2 ${run}`, visibility: "private" }, 201)).id;
}

type RPC = { result?: Record<string, unknown> & { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text: string }[] }; error?: unknown };

/** A minimal MCP client over streamable HTTP: one session, JSON-RPC requests, JSON or event-stream answers. */
async function mcpSession(page: Page, token: string) {
  let session = "";
  let id = 0;
  const send = async (method: string, params: object, notify = false): Promise<RPC> => {
    const response = await page.request.post("/mcp", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
        ...(session && { "Mcp-Session-Id": session, "MCP-Protocol-Version": "2025-06-18" }) },
      data: { jsonrpc: "2.0", method, params, ...(!notify && { id: ++id }) },
    });
    expect(response.status(), `${method}: ${await response.text()}`).toBeLessThan(300);
    session ||= response.headers()["mcp-session-id"] ?? "";
    if (notify) return {};
    const text = await response.text();
    const json = text.trimStart().startsWith("{") ? text : text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).at(-1) ?? "{}";
    return JSON.parse(json) as RPC;
  };
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
  await send("notifications/initialized", {}, true);
  const tool = async (name: string, args: object) => (await send("tools/call", { name, arguments: args })).result ?? {};
  return { send, tool };
}

test("A11-1, A11-2, A11-3: an agent sees where an issue can move, a retried move replays, tools/list is private", async ({ page }) => {
  await signIn(page);
  const { secret } = await call<{ secret: string }>(page, "POST", `/workspaces/${workspace}/me/api-tokens`,
    { name: `MCP ${run}`, scopes: ["mcp", "issues:read", "issues:write"] }, 201);
  const mcp = await mcpSession(page, secret);
  expect((await mcp.send("tools/list", {})).result?.cacheScope).toBe("private");

  const issue = await call<{ id: string; key: string }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Agent move ${run}` }, 201);
  const read = (await mcp.tool("get_issue", { issue: issue.key })).structuredContent as { status: string; version: number;
    availableTransitions: { id: string; to: string }[]; directStatuses: string[] };
  expect(read.availableTransitions.length + read.directStatuses.length).toBeGreaterThan(0);
  const target = read.availableTransitions[0]?.to ?? read.directStatuses[0] ?? "";

  // Moving to the current status says so and where to look.
  const same = await mcp.tool("transition_issue", { issue: issue.key, status: read.status, expectedVersion: read.version });
  expect(same.isError).toBe(true);
  expect(same.content?.[0]?.text).toContain(`already in ${read.status}`);
  expect(same.content?.[0]?.text).toContain("get_issue lists");

  const move = { issue: issue.key, status: target, expectedVersion: read.version, idempotencyKey: `move-${run}` };
  const first = await mcp.tool("transition_issue", move);
  const again = await mcp.tool("transition_issue", move);
  expect(first.isError ?? false).toBe(false);
  expect(again.isError ?? false, again.content?.[0]?.text).toBe(false);
  expect(again.structuredContent?.version).toBe(first.structuredContent?.version);
  expect(again.structuredContent?.status).toBe(target);
});

test("A10-7: a webhook to a host that cannot be reached shows the failed attempt in the run history while it is retried", async ({ page }) => {
  await signIn(page);
  const rules = `/workspaces/${workspace}/projects/${project}/automations`;
  const name = `Unreachable ${run}`;
  const rule = await call<{ id: string; version: number }>(page, "POST", rules, { name, draft: { schemaVersion: 1, trigger: { type: "issue.created" },
    nodes: [{ id: "out", type: "action", action: { type: "webhook", url: `https://no-such-host-${run}.invalid/hook` } }], edges: [{ from: "trigger", to: "out" }] } }, 201);
  const published = await call<{ version: number }>(page, "POST", `${rules}/${rule.id}/publish`, undefined, 200, { "If-Match": `"${String(rule.version)}"` });
  await call(page, "POST", `${rules}/${rule.id}/state`, { enabled: true }, 200, { "If-Match": `"${String(published.version)}"` });
  await call(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Hook ${run}` }, 201);

  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
  const panel = page.getByRole("region", { name: "Automations" });
  await panel.getByRole("listitem", { name }).getByRole("button", { name: "Open" }).click();
  const runs = panel.getByRole("table");
  await expect(async () => {
    await page.reload();
    await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
    await panel.getByRole("listitem", { name }).getByRole("button", { name: "Open" }).click();
    await expect(runs).toContainText(/Step out, attempt \d of 5: webhook failed: the destination could not be reached; retrying\./u, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(runs).toContainText("Step 1: Send webhook: waiting");
});
