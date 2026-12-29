import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login, post } from "./helpers.ts";

// v0.4 journeys (docs/16-v0.4.md). Runs after the v0.3 journeys.
test.describe.configure({ mode: "serial" });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  const workspace = workspaces.items[0]?.id;
  if (!workspace) throw new Error("no workspace");
  return workspace;
}

async function createToken(page: Page, scope: string) {
  const form = page.getByRole("group", { name: "New token" });
  await form.getByLabel("Token name").fill(`${scope} token`);
  // The purpose sets the scopes (Laws of UX: Hick's law); the ticks one by one are folded away under "Choose scopes one by one".
  if (scope === "issues:write") await form.locator("input[name=purpose][value=write]").check();
  await expect(form.locator("input[name=scope][value='issues:write']")).toBeChecked({ checked: scope === "issues:write" });
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  // It takes focus in the middle of the window, wherever the form's button was (R08-1).
  await expect(shown).toBeFocused();
  await expect(shown).toBeInViewport({ ratio: 1 });
  const secret = (await shown.locator("code").textContent()) ?? "";
  expect(secret).toMatch(/^schoty_pat_/u);
  return { shown, secret };
}

test("create a service identity and a token shown once (V4-1, C01)", async ({ page }) => {
  const workspace = await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=service-identities`);
  const settings = page.getByRole("region", { name: "Service identities" });
  await settings.getByLabel("Service identity name").fill("Build bot");
  await settings.getByLabel("Description").fill("Runs CI triage");
  await settings.getByRole("button", { name: "Create service identity" }).click();
  await expect(settings.getByRole("row", { name: /Build bot/u })).toContainText("Active");

  const tokens = page.getByRole("region", { name: "Tokens of Build bot" });
  await expect(tokens).toBeVisible();
  // Settings are for people's own tokens (ADR 0201).
  await expect(tokens.locator("input[name=scope][value=settings]")).toHaveCount(0);
  const { shown, secret } = await createToken(page, "issues:read");
  const result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // The token reads issues in its workspace and nothing about the account.
  const auth = { headers: { Authorization: `Bearer ${secret}` } };
  expect((await page.request.get(`/api/v4/workspaces/${workspace}`, auth)).status()).toBe(200);
  expect((await page.request.get("/api/v4/me", auth)).status()).toBe(403);

  await shown.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(secret)).toHaveCount(0);
  await expect(tokens.getByRole("table", { name: "Tokens of Build bot" })).toContainText("issues:read token");

  // Disabling the identity revokes the token.
  await settings.getByRole("button", { name: "Disable Build bot" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disable", exact: true }).click();
  await expect(settings.getByRole("row", { name: /Build bot/u })).toContainText("Disabled");
  expect((await page.request.get(`/api/v4/workspaces/${workspace}`, auth)).status()).toBe(401);
});

test("create and revoke a personal API token (V4-1)", async ({ page }) => {
  const workspace = await signIn(page);
  await page.goto("/account");
  const section = page.getByRole("region", { name: "API tokens" });
  await expect(section.getByRole("group", { name: "New token" })).toBeVisible();
  // MCP client help (V4-4): the endpoint of this instance and a Claude Code example.
  const mcpURL = new URL("/mcp", page.url()).href;
  await expect(section).toContainText(JSON.stringify({ mcpServers: { schoty: { type: "http", url: mcpURL, headers: { Authorization: "Bearer ${SCHOTY_MCP_TOKEN}" } } } }));
  const { shown, secret } = await createToken(page, "issues:write");
  // This one has no settings scope, which the form offers and explains (ADR 0201).
  await expect(section.locator("input[name=scope][value=settings]")).not.toBeChecked();
  await expect(section).toContainText("Tokens, passwords, secrets, stored credentials and deleting the workspace stay out of its reach.");
  const auth = { headers: { Authorization: `Bearer ${secret}` } };
  expect((await page.request.get(`/api/v4/workspaces/${workspace}`, auth)).status()).toBe(200);
  expect((await page.request.get(`/api/v4/workspaces/${workspace}/workflows`, auth)).status()).toBe(403);
  await shown.getByRole("button", { name: "Done" }).click();
  const result = await new AxeBuilder({ page }).include(".tokens").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  await section.getByRole("button", { name: "Revoke issues:write token" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke", exact: true }).click();
  // A revoked token goes out of the way; it can still be seen (R08-13).
  await expect(section.getByRole("button", { name: "Revoke issues:write token" })).toHaveCount(0);
  await section.getByRole("button", { name: /^Show revoked/u }).click();
  await expect(section.getByRole("row", { name: /issues:write token/u }).first()).toContainText("Revoked");
  expect((await page.request.get(`/api/v4/workspaces/${workspace}`, auth)).status()).toBe(401);
});

test("configure an AI provider and a budget, then summarize and suggest subtasks (V4-2)", async ({ page }) => {
  const workspace = await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=ai-providers`);
  const providers = page.getByRole("region", { name: "AI providers" });
  await providers.getByRole("button", { name: "Create provider" }).click();
  const form = providers.getByRole("group", { name: "New provider" });
  await form.getByLabel("Provider name").fill("Fake model");
  await form.getByLabel("Kind").selectOption("openai_compatible");
  await form.getByLabel("Base URL").fill("https://fakegit:8443");
  await form.getByLabel("Model").fill("fake-1");
  await form.getByLabel(/API key/u).fill("fake-ai-key");
  await form.getByLabel("Input price").fill("300");
  await form.getByLabel("Output price").fill("1500");
  await form.getByRole("checkbox", { name: "Description" }).check();
  await form.getByRole("button", { name: "Create provider" }).click();
  const row = providers.getByRole("row", { name: /Fake model/u });
  await expect(row).toContainText("Stored");
  await expect(row).toContainText("Title, Description");
  await expect(page.getByText("fake-ai-key")).toHaveCount(0);
  let result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  await page.goto(`/?workspace=${workspace}&settings=budgets`);
  const budgets = page.getByRole("region", { name: "Budgets" });
  const create = budgets.getByRole("group", { name: "New budget" });
  await create.getByLabel("Token limit").fill("1000000");
  await create.getByRole("button", { name: "Create budget" }).click();
  await expect(budgets.getByRole("row", { name: /Workspace/u })).toContainText("1,000,000 tokens");
  // Editing opens under the row and takes focus; Escape and Cancel give it back to Edit (R09a-1).
  const edit = budgets.getByRole("button", { name: "Edit Workspace monthly" });
  await edit.click();
  const limits = budgets.getByRole("form", { name: "Limits of Workspace monthly" });
  await expect(limits.getByLabel("Cost limit")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await edit.click();
  await limits.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toBeFocused();
  result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  const projects = await (await page.request.get(`/api/v4/workspaces/${workspace}/projects`)).json() as { items: { id: string }[] };
  const project = projects.items[0]?.id ?? "";
  const created = await page.request.post(`/api/v4/workspaces/${workspace}/issues`, { headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
    data: { projectId: project, title: "Export fails for large files" } });
  expect(created.status()).toBe(201);
  const issue = await created.json() as { id: string; key: string };
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.id}`);
  const assist = page.getByRole("region", { name: "AI assist" });
  await assist.getByRole("button", { name: "Summarize" }).click();
  const dialog = page.getByRole("dialog", { name: "Summarize issue" });
  await expect(dialog.getByRole("checkbox", { name: "Title" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Comments" })).toHaveCount(0); // not allowed by the provider
  await dialog.getByRole("checkbox", { name: "Description" }).check();
  await dialog.getByRole("button", { name: "Summarize" }).click();
  await expect(dialog.getByRole("status", { name: "Result" })).toContainText("fix it and add a test");
  await expect(dialog.getByRole("status", { name: "Result" })).toContainText("1,500 tokens");
  result = await new AxeBuilder({ page }).include("dialog").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  await dialog.getByRole("button", { name: "Close" }).click();

  await assist.getByRole("button", { name: "Suggest sub-issues" }).click();
  const suggest = page.getByRole("dialog", { name: "Suggest sub-issues" });
  await suggest.getByRole("button", { name: "Suggest sub-issues" }).click();
  const list = suggest.getByRole("list", { name: "Suggested sub-issues" });
  await expect(list).toContainText("Write a regression test");
  await list.getByRole("button", { name: "Create sub-issue Reproduce the defect" }).click();
  await expect(list).toContainText(/Created [A-Z0-9]+-\d+/u);
  await suggest.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("region", { name: "Sub-issues" })).toContainText("Reproduce the defect");

  await page.goto(`/?workspace=${workspace}&settings=budgets`);
  await expect(budgets.getByRole("row", { name: /Workspace/u })).toContainText("3,000 tokens"); // two calls of 1,500 reported tokens
});

test("run an agent on an issue: profile, pipeline, start approval, agent protocol to a pull request (V4-3, C04, C05)", async ({ page }) => {
  const workspace = await signIn(page);
  const json = async <T,>(response: Awaited<ReturnType<typeof page.request.get>>, status: number) => {
    expect(response.status(), await response.text()).toBe(status);
    return await response.json() as T;
  };
  const projects = await json<{ items: { id: string; name: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/projects`), 200);
  const project = projects.items[0];
  if (!project) throw new Error("no project");

  // The agent's service identity, its project grant and its agent-scoped token.
  const identity = await json<{ id: string }>(await post(page, `/workspaces/${workspace}/service-identities`, { name: "Coding agent" }), 201);
  const projectRes = await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project.id}`);
  await json(await page.request.post(`/api/v4/workspaces/${workspace}/projects/${project.id}/grants`, {
    headers: { Origin: base, "If-Match": projectRes.headers().etag ?? "" }, data: { userId: identity.id, role: "contributor" } }), 201);
  const token = await json<{ secret: string }>(await post(page, `/workspaces/${workspace}/service-identities/${identity.id}/tokens`, { name: "agent", scopes: ["agent"] }), 201);
  const agent = { headers: { Authorization: `Bearer ${token.secret}` } };

  // Workspace settings › Agent profiles.
  await page.goto(`/?workspace=${workspace}&settings=agent-profiles`);
  const profiles = page.getByRole("region", { name: "Agent profiles" });
  await profiles.getByRole("button", { name: "Create agent profile" }).click();
  const form = profiles.getByRole("group", { name: "New agent profile" });
  // Identities are data: a searchable list (Laws of UX: choice overload).
  await form.getByRole("combobox", { name: "Service identity" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Coding agent", exact: true }).click();
  await form.getByLabel("Agent name").fill("Coder");
  await form.getByLabel("Capabilities (comma-separated)").fill("coding");
  await form.getByLabel("Harness").fill("claude-code");
  await form.getByRole("button", { name: "Create agent profile" }).click();
  await expect(profiles.getByRole("row", { name: /Coder/u })).toContainText("Required");
  let result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // Project settings › Pipelines, edited and published with the keyboard.
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project.id}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Pipelines", exact: true }).click();
  const pipelines = page.getByRole("region", { name: "Pipelines" });
  await pipelines.getByLabel("New pipeline name").fill("Fix the issue");
  await pipelines.getByLabel("New pipeline name").press("Enter");
  const editor = page.getByRole("region", { name: "Edit Fix the issue" });
  const stage = editor.getByRole("group", { name: /Stage 1/u });
  await stage.getByLabel("Stage name").fill("Implement");
  await stage.getByRole("button", { name: "Add output to stage 1" }).press("Enter");
  await stage.getByLabel("Output name").fill("pr");
  await stage.getByLabel("Type").selectOption("pull_request");
  await editor.getByRole("button", { name: "Publish" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("list", { name: "Published versions" }).first()).toContainText("Version 1: Implement");
  // Checked from the top of the page: scrolled, the stage fields pass under the project's sticky section links, and axe counts
  // a field half under them as a small target.
  await page.evaluate(() => { document.scrollingElement?.scrollTo(0, 0); });
  result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // Run the agent on an issue; the start approval gates it.
  const issue = await json<{ id: string }>(await page.request.post(`/api/v4/workspaces/${workspace}/issues`, { headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
    data: { projectId: project.id, title: "Search ignores accents" } }), 201);
  await page.goto(`/?workspace=${workspace}&project=${project.id}&tab=issues&issue=${issue.id}`);
  const runs = page.getByRole("region", { name: "Agent runs" });
  await runs.getByRole("button", { name: "Run agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Run agent" });
  // Searchable choices (choice overload): open one, pick the option.
  await dialog.getByRole("combobox", { name: "Agent" }).click();
  await dialog.getByRole("option", { name: "Coder (needs start approval)" }).click();
  await dialog.getByRole("combobox", { name: "Pipeline" }).click();
  await dialog.getByRole("option", { name: "Fix the issue (version 1)" }).click();
  await expect(dialog.getByRole("combobox", { name: "Pipeline" })).toHaveText("Fix the issue (version 1)");
  result = await new AxeBuilder({ page }).include("dialog").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  await dialog.getByRole("button", { name: "Queue run" }).click();
  await expect(runs.getByRole("list", { name: "Agent runs" })).toContainText("Needs start approval");
  const ready = await json<{ items: unknown[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/agent-runs?state=ready`, agent), 200);
  expect(ready.items).toHaveLength(0);

  await page.getByRole("link", { name: "Approvals" }).click();
  const approval = page.getByRole("article", { name: /Start approval for/u });
  await expect(approval).toContainText("Start Fix the issue on");
  result = await new AxeBuilder({ page }).include("#main-content").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  await approval.getByLabel("Comment").fill("Go ahead");
  await approval.getByRole("button", { name: /^Approve/u }).click();
  await expect(page.getByText(/^(?:No agent|Nothing) waits for your approval\.$/u)).toBeVisible();

  // The agent side: poll, claim, report the stage and the pull request, complete.
  const list = await json<{ items: { id: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/agent-runs?state=ready`, agent), 200);
  const run = list.items[0]?.id ?? "";
  expect(list.items).toHaveLength(1);
  const call = (path: string, data: object) => page.request.post(`/api/v4/workspaces/${workspace}/agent-runs/${run}/${path}`, { ...agent, data });
  const snapshot = await json<{ issue: { title: string; untrusted: boolean } }>(await page.request.get(`/api/v4/workspaces/${workspace}/agent-runs/${run}/pipeline`, agent), 200);
  expect(snapshot.issue).toMatchObject({ title: "Search ignores accents", untrusted: true });
  const lease = await json<{ fence: number; leaseSecret: string }>(await call("claim", {}), 200);
  const proof = { fence: lease.fence, leaseSecret: lease.leaseSecret };
  await json(await call("heartbeat", proof), 200);
  await json(await call("events", { ...proof, seq: 1, stageId: "stage1", stageState: "running", message: "Working on it" }), 200);
  await json(await call("events", { ...proof, seq: 2, stageId: "stage1", stageState: "succeeded", message: "Opened a pull request",
    pullRequest: { url: "https://github.com/acme/app/pull/42", number: 42 } }), 200);
  await json(await call("usage", { ...proof, usageId: "u1", inputTokens: 1200, outputTokens: 300 }), 200);
  const done = await json<{ state: string }>(await call("complete", { ...proof, outcome: "succeeded", outputs: { pr: "https://github.com/acme/app/pull/42" } }), 200);
  expect(done.state).toBe("succeeded");

  await page.goto(`/?workspace=${workspace}&project=${project.id}&tab=issues&issue=${issue.id}`);
  const item = runs.getByRole("list", { name: "Agent runs" });
  await expect(item).toContainText("Succeeded");
  await expect(item.getByRole("link", { name: "Pull request #42" })).toHaveAttribute("href", "https://github.com/acme/app/pull/42");
  result = await new AxeBuilder({ page }).include(".issue-view").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});

test("agents dashboard: keyboard-published pipeline, start and stage approvals, events, pull request, cancel (V4-6, C08)", async ({ page }) => {
  test.setTimeout(90_000);
  const workspace = await signIn(page);
  const axe = async (include: string) => {
    const result = await new AxeBuilder({ page }).include(include).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  };
  const json = async <T,>(response: Awaited<ReturnType<typeof page.request.get>>) => {
    expect(response.ok(), await response.text()).toBe(true);
    return await response.json() as T;
  };
  const projects = await json<{ items: { id: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/projects`));
  const project = projects.items[0]?.id ?? "";

  // The agent's identity and its agent-scoped token, created in settings and shown once.
  await page.goto(`/?workspace=${workspace}&settings=service-identities`);
  const settings = page.getByRole("region", { name: "Service identities" });
  await settings.getByLabel("Service identity name").fill("Release agent");
  await settings.getByRole("button", { name: "Create service identity" }).click();
  await expect(page.getByRole("region", { name: "Tokens of Release agent" })).toBeVisible();
  const tokenForm = page.getByRole("group", { name: "New token" });
  await tokenForm.getByLabel("Token name").fill("adapter");
  // The purpose "Agent adapter" sets exactly the agent scope.
  await tokenForm.locator("input[name=purpose][value=agent]").check();
  await expect(tokenForm.locator("input[name=scope][value='issues:read']")).not.toBeChecked();
  await expect(tokenForm.locator("input[name=scope][value=agent]")).toBeChecked();
  await tokenForm.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  const secret = (await shown.locator("code").textContent()) ?? "";
  expect(secret).toMatch(/^schoty_pat_/u);
  await shown.getByRole("button", { name: "Done" }).click();
  const agent = { headers: { Authorization: `Bearer ${secret}` } };
  const identities = await json<{ items: { id: string; name: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/service-identities`));
  const identity = identities.items.find((i) => i.name === "Release agent")?.id ?? "";
  const projectRes = await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`);
  await json(await page.request.post(`/api/v4/workspaces/${workspace}/projects/${project}/grants`, {
    headers: { Origin: base, "If-Match": projectRes.headers().etag ?? "" }, data: { userId: identity, role: "contributor" } }));
  const profile = await json<{ id: string }>(await post(page, `/workspaces/${workspace}/agent-profiles`,
    { serviceIdentityId: identity, displayName: "Releaser", avatarColor: "#336699", capabilities: ["coding"], concurrency: 2, startApproval: true, enabled: true }));

  // A two-stage pipeline with a stage approval, edited and published with the keyboard only.
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Pipelines", exact: true }).click();
  const pipelines = page.getByRole("region", { name: "Pipelines" });
  await pipelines.getByLabel("New pipeline name").focus();
  await page.keyboard.type("Review and ship");
  await page.keyboard.press("Enter");
  const editor = page.getByRole("region", { name: "Edit Review and ship" });
  const first = editor.getByRole("group", { name: /^Stage 1/u });
  await first.getByLabel("Stage name").focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Implement");
  await editor.getByRole("button", { name: "Add stage" }).focus();
  await page.keyboard.press("Enter");
  const second = editor.getByRole("group", { name: /^Stage 2/u });
  await second.getByLabel("Stage name").focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Ship");
  await second.getByRole("checkbox", { name: "Implement" }).focus();
  await page.keyboard.press("Space");
  await second.getByRole("checkbox", { name: "Needs approval before it starts" }).focus();
  await page.keyboard.press("Space");
  const preview = editor.getByRole("figure");
  await expect(preview.locator(".react-flow__node")).toHaveCount(2);
  await expect(preview.locator(".react-flow__edge")).toHaveCount(1);
  await editor.getByRole("button", { name: "Publish" }).focus();
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("list", { name: "Published versions" })).toContainText("Version 1: Implement → Ship");
  // From the top of the page, clear of the sticky section links (as in the test before).
  await page.evaluate(() => { document.scrollingElement?.scrollTo(0, 0); });
  await axe(".settings");
  const pipelineList = await json<{ items: { id: string; name: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}/pipelines`));
  const pipeline = pipelineList.items.find((p) => p.name === "Review and ship")?.id ?? "";

  // Two issues: one run queued from the issue, one through the API to cancel later.
  const newIssue = async (title: string) => json<{ id: string; key: string }>(await page.request.post(`/api/v4/workspaces/${workspace}/issues`,
    { headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, title } }));
  const issue = await newIssue("Release notes miss the date");
  const other = await newIssue("Changelog has duplicates");
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.id}`);
  await page.getByRole("region", { name: "Agent runs" }).getByRole("button", { name: "Run agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Run agent" });
  await dialog.getByRole("combobox", { name: "Agent" }).click();
  await dialog.getByRole("option", { name: "Releaser (needs start approval)" }).click();
  await dialog.getByRole("combobox", { name: "Pipeline" }).click();
  await dialog.getByRole("option", { name: "Review and ship (version 1)" }).click();
  await expect(dialog.getByRole("combobox", { name: "Agent" })).toHaveText("Releaser (needs start approval)");
  await dialog.getByRole("button", { name: "Queue run" }).click();
  await expect(dialog).toHaveCount(0);
  await post(page, `/workspaces/${workspace}/issues/${other.id}/agent-runs`, { agentProfileId: profile.id, pipelineId: pipeline });

  // The dashboard lists both, filtered by agent; the approvals badge counts pending approvals.
  await page.getByRole("link", { name: "Agents", exact: true }).click();
  await expect(page.getByRole("link", { name: /Approvals \d+ pending/u })).toBeVisible();
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await page.getByRole("option", { name: "Releaser", exact: true }).click();
  const dashboard = page.getByRole("region", { name: "Agent runs" });
  const runLink = (title: string) => page.getByRole("link", { name: new RegExp(`^${title}\\s*—\\s*Releaser`, "u") });
  await expect(dashboard.getByRole("listitem")).toHaveCount(2);
  await expect(dashboard.getByRole("listitem").filter({ has: runLink("Release notes miss the date") })).toContainText("Needs start approval");
  await axe("#main-content");

  await page.getByRole("link", { name: "Approvals" }).click();
  await expect(page.getByRole("article", { name: `Start approval for ${other.key}` })).toBeVisible();
  await axe("#main-content");

  // Run detail: approve the start; the agent claims and reports through the protocol.
  await page.getByRole("link", { name: "Agents", exact: true }).click();
  await runLink("Release notes miss the date").click();
  const detail = page.getByRole("region", { name: new RegExp(`Review and ship on ${issue.key}`, "u") });
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  const start = detail.getByRole("article", { name: `Start approval for ${issue.key}` });
  await start.getByLabel("Comment").fill("Go");
  await start.getByRole("button", { name: /^Approve/u }).click();
  await expect(detail.getByRole("list", { name: "Decided approvals" })).toContainText("Approved");

  const ready = await json<{ items: { id: string; issueId: string }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/agent-runs?state=ready`, agent));
  const run = ready.items.find((r) => r.issueId === issue.id)?.id ?? "";
  const call = async (path: string, body: object) => json<Record<string, unknown>>(await page.request.post(`/api/v4/workspaces/${workspace}/agent-runs/${run}/${path}`, { ...agent, data: body }));
  const lease = await call("claim", {}) as { fence: number; leaseSecret: string };
  const proof = { fence: lease.fence, leaseSecret: lease.leaseSecret };
  await call("heartbeat", proof);
  await call("events", { ...proof, seq: 1, stageId: "stage1", stageState: "running", message: "Implementing <b>not markup</b>" });
  await call("events", { ...proof, seq: 2, stageId: "stage1", stageState: "succeeded", message: "Opened a pull request",
    artifacts: [{ kind: "log", url: "https://ci.example.com/build/7", label: "Build log" }], pullRequest: { url: "https://github.com/acme/app/pull/77", number: 77 } });
  await call("approval-requests", { ...proof, kind: "stage", stageId: "stage2", summary: "Ship to staging", payload: { target: "staging", note: "<script>alert(1)</script>" } });

  const stageApproval = detail.getByRole("article", { name: `Stage approval for ${issue.key}` });
  await expect(stageApproval).toBeVisible({ timeout: 15_000 });
  await expect(detail).toContainText("Waiting for approval");
  await expect(stageApproval.getByRole("group", { name: /^What the agent sent/u })).toContainText("<script>alert(1)</script>");
  await expect(detail.getByRole("list", { name: "Stages" })).toContainText("Implement: Succeeded");
  await axe("#main-content");
  await stageApproval.getByLabel("Comment").fill("Ship it");
  await stageApproval.getByRole("button", { name: /^Approve/u }).click();
  await expect(detail.getByRole("list", { name: "Decided approvals" })).toContainText("Ship it");

  await call("heartbeat", proof);
  await call("events", { ...proof, seq: 3, stageId: "stage2", stageState: "running", message: "Shipping" });

  // A question while the stage runs (ADR 0077): shown as text, answered, read by heartbeat.
  await call("approval-requests", { ...proof, kind: "question", stageId: "stage2", summary: "Which region?",
    payload: { question: "Which region?\n<img src=x onerror=alert(1)> eu or us?" } });
  const asked = detail.getByRole("article", { name: `Question for ${issue.key}` });
  await expect(asked).toBeVisible({ timeout: 15_000 });
  await expect(asked.getByLabel(`Question text for ${issue.key}`)).toContainText("<img src=x onerror=alert(1)> eu or us?");
  await expect(asked.getByRole("button", { name: /^Send answer/u })).toBeDisabled();
  await axe("#main-content");
  await asked.getByLabel("Answer").fill("eu-west, as for the last release");
  await asked.getByRole("button", { name: /^Send answer/u }).click();
  await expect(detail.getByRole("list", { name: "Decided approvals" })).toContainText("eu-west, as for the last release");
  const beat = await call("heartbeat", proof) as { approval?: { kind: string; answer?: string } };
  expect(beat.approval).toMatchObject({ kind: "question", answer: "eu-west, as for the last release" });
  await call("events", { ...proof, seq: 4, stageId: "stage2", stageState: "succeeded", message: "Shipped" });
  await call("usage", { ...proof, usageId: "u1", inputTokens: 500, outputTokens: 100 });
  await call("complete", { ...proof, outcome: "succeeded" });

  const stages = detail.getByRole("list", { name: "Stages" });
  await expect(stages).toContainText("Ship: Succeeded", { timeout: 15_000 });
  await expect(detail.locator(".run-outcome")).toContainText("Finished in");
  await expect(detail.getByRole("link", { name: "Review pull request #77" })).toHaveAttribute("href", "https://github.com/acme/app/pull/77");
  await expect(detail.locator("p .run-state")).toHaveText("Succeeded");
  await expect(detail.getByRole("figure").locator(".react-flow__edge")).toHaveCount(1);
  const events = detail.getByRole("table");
  // The header, a heading row for each stage's updates (Implement, Ship: chunked by stage) and the four updates.
  await expect(events.getByRole("row")).toHaveCount(7);
  await expect(events).toContainText("Implement · 2 updates");
  await expect(events).toContainText("Implementing <b>not markup</b>");
  await expect(events.getByRole("link", { name: "Build log" })).toHaveAttribute("href", "https://ci.example.com/build/7");
  await expect(detail.getByRole("link", { name: "Pull request #77" }).first()).toHaveAttribute("href", "https://github.com/acme/app/pull/77");
  // Usage and budget sit in the Details column beside the work, always shown.
  await expect(detail.getByRole("complementary", { name: "Details" })).toContainText("Requested by");
  await expect(detail.getByRole("region", { name: "Usage and budget" })).toContainText("500 in · 100 out");
  await expect(detail.getByRole("region", { name: "Usage and budget" })).toContainText(/Cost\s*unknown/u);
  await axe("#main-content");

  // Cancel the other run from its detail page.
  await detail.getByRole("link", { name: "All runs" }).click();
  await runLink("Changelog has duplicates").click();
  await page.getByRole("button", { name: "Cancel run of Review and ship" }).click();
  await page.getByRole("dialog", { name: /^Cancel the run of Review and ship/u }).getByRole("button", { name: "Cancel run", exact: true }).click();
  await expect(page.locator("#main-content p .run-state")).toHaveText("Canceled");

  // ADR 0078: a plan approval lists steps and grants, marking broad ones; a call outside the
  // plan is allowed or denied once.
  const planStage = (id: string, needs: string[], approval: boolean, plan: boolean) => ({ id, name: id, capability: "coding", needs,
    timeoutSeconds: 600, approval, retries: 0, inputs: [], outputs: [], workspace: "none", plan });
  const pipelinesPath = `/api/v4/workspaces/${workspace}/projects/${project}/pipelines`;
  const triage = await json<{ id: string; version: number }>(await page.request.post(pipelinesPath, { headers: { Origin: base },
    data: { name: "Triage", draft: { schemaVersion: 1, stages: [planStage("plan", [], false, true), planStage("act", ["plan"], true, false)] } } }));
  await page.request.post(`${pipelinesPath}/${triage.id}/publish`, { headers: { Origin: base, "If-Match": `"${String(triage.version)}"` } });
  const third = await newIssue("Backlog needs labels");
  // ADR 0080: an auto-merge profile's plan approval warns that code may land unread.
  const profiles = await json<{ items: { id: string; version: number }[] }>(await page.request.get(`/api/v4/workspaces/${workspace}/agent-profiles`));
  const releaser = profiles.items.find((p) => p.id === profile.id);
  expect((await page.request.patch(`/api/v4/workspaces/${workspace}/agent-profiles/${profile.id}`, { headers: { Origin: base, "If-Match": `"${String(releaser?.version)}"` },
    data: { mergePolicy: "auto" } })).status()).toBe(200);
  const triageRun = await json<{ id: string; approvals: { id: string }[] }>(await post(page, `/workspaces/${workspace}/issues/${third.id}/agent-runs`, { agentProfileId: profile.id, pipelineId: triage.id }));
  await post(page, `/workspaces/${workspace}/approvals/${triageRun.approvals[0]?.id ?? ""}/approve`, {}, 200);
  const act = async (path: string, body: object) => json<Record<string, unknown>>(await page.request.post(`/api/v4/workspaces/${workspace}/agent-runs/${triageRun.id}/${path}`, { ...agent, data: body }));
  const lease2 = await act("claim", {}) as { fence: number; leaseSecret: string };
  const proof2 = { fence: lease2.fence, leaseSecret: lease2.leaseSecret };
  await act("events", { ...proof2, seq: 1, stageId: "plan", stageState: "running" });
  await act("events", { ...proof2, seq: 2, stageId: "plan", stageState: "succeeded" });
  await act("approval-requests", { ...proof2, kind: "plan", stageId: "act", summary: `Approve the plan for ${third.key}`,
    payload: { summary: "Label stale issues <b>now</b>", steps: ["Find stale issues", "Label them"],
      grants: [{ tool: "mcp__schoty__update_issue", why: "add labels" }, { tool: "Bash", why: "anything" }] } });
  await page.getByRole("link", { name: /^Approvals/u }).click();
  const planApproval = page.getByRole("article", { name: `Plan approval for ${third.key}` });
  await expect(planApproval).toBeVisible({ timeout: 15_000 });
  await expect(planApproval).toContainText("Label stale issues <b>now</b>");
  await expect(planApproval.getByRole("list", { name: `Plan steps for ${third.key}` }).getByRole("listitem")).toHaveCount(2);
  const grants = planApproval.getByRole("table", { name: `Tools granted by the plan for ${third.key}` });
  await expect(grants.getByRole("row", { name: /^Bash/u })).toContainText("Broad: full autonomy for this tool");
  await expect(grants.getByRole("row", { name: /update_issue/u })).not.toContainText("Broad");
  await expect(planApproval.getByRole("note")).toContainText("merge automatically");
  await axe("#main-content");
  // This agent did not say that it can change its plan, so nobody is offered to ask for changes (ADR 0205).
  await expect(planApproval.getByRole("button", { name: /^Request changes/u })).toHaveCount(0);
  await planApproval.getByRole("button", { name: /^Approve/u }).click();
  await expect(planApproval).toHaveCount(0);
  await act("heartbeat", proof2);
  await act("events", { ...proof2, seq: 3, stageId: "act", stageState: "running" });
  await act("approval-requests", { ...proof2, kind: "permission", stageId: "act", summary: "Allow Bash outside the plan",
    payload: { tool: "Bash", input: { command: "rm -rf build" } } });
  await page.reload();
  const permission = page.getByRole("article", { name: `Tool outside the plan approval for ${third.key}` });
  await expect(permission).toBeVisible({ timeout: 15_000 });
  // What each answer does stands beside the other, in the same words (cognitive bias).
  await expect(permission.locator(".approval-effect")).toContainText("only this call is refused; the stage goes on.");
  await permission.getByRole("button", { name: /^Deny/u }).click();
  await expect(permission).toHaveCount(0);
  const denied = await act("heartbeat", proof2) as { state: string; approval?: { kind: string; state: string } };
  expect(denied).toMatchObject({ state: "running", approval: { kind: "permission", state: "rejected" } });
});
