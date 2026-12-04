import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// v0.4 journeys (docs/16-v0.4.md). Runs after the v0.3 journeys.
test.describe.configure({ mode: "serial" });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const orgs = await (await page.request.get("/api/v1/orgs")).json() as { items: { id: string }[] };
  const org = orgs.items[0]?.id;
  if (!org) throw new Error("no organization");
  return org;
}

async function createToken(page: Page, scope: string) {
  const form = page.getByRole("group", { name: "New token" });
  await form.getByLabel("Token name").fill(`${scope} token`);
  const write = form.getByRole("checkbox", { name: /issues:write/u });
  if (scope === "issues:write") await write.check();
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  await expect(shown).toBeVisible();
  const secret = (await shown.locator("code").textContent()) ?? "";
  expect(secret).toMatch(/^schoty_pat_/u);
  return { shown, secret };
}

test("create a service identity and a token shown once (V4-1, C01)", async ({ page }) => {
  const org = await signIn(page);
  await page.goto(`/?org=${org}&settings=service-identities`);
  const settings = page.getByRole("region", { name: "Service identities" });
  await settings.getByLabel("Service identity name").fill("Build bot");
  await settings.getByLabel("Description").fill("Runs CI triage");
  await settings.getByRole("button", { name: "Create service identity" }).click();
  await expect(settings.getByRole("row", { name: /Build bot/u })).toContainText("Active");

  const tokens = page.getByRole("region", { name: "Tokens of Build bot" });
  await expect(tokens).toBeVisible();
  const { shown, secret } = await createToken(page, "issues:read");
  const result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // The token reads issues in its organization and nothing about the account.
  const auth = { headers: { Authorization: `Bearer ${secret}` } };
  expect((await page.request.get(`/api/v1/orgs/${org}`, auth)).status()).toBe(200);
  expect((await page.request.get("/api/v1/me", auth)).status()).toBe(403);

  await shown.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(secret)).toHaveCount(0);
  await expect(tokens.getByRole("list", { name: "Tokens of Build bot" })).toContainText("issues:read token");

  // Disabling the identity revokes the token.
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await settings.getByRole("button", { name: "Disable Build bot" }).click();
  await expect(settings.getByRole("row", { name: /Build bot/u })).toContainText("Disabled");
  expect((await page.request.get(`/api/v1/orgs/${org}`, auth)).status()).toBe(401);
});

test("create and revoke a personal API token (V4-1)", async ({ page }) => {
  const org = await signIn(page);
  await page.goto("/account");
  const section = page.getByRole("region", { name: "API tokens" });
  await expect(section.getByRole("group", { name: "New token" })).toBeVisible();
  const { shown, secret } = await createToken(page, "issues:write");
  const auth = { headers: { Authorization: `Bearer ${secret}` } };
  expect((await page.request.get(`/api/v1/orgs/${org}`, auth)).status()).toBe(200);
  await shown.getByRole("button", { name: "Done" }).click();
  const result = await new AxeBuilder({ page }).include(".tokens").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  page.once("dialog", (dialog) => { void dialog.accept(); });
  await section.getByRole("button", { name: "Revoke issues:write token" }).click();
  await expect(section).toContainText("Revoked");
  expect((await page.request.get(`/api/v1/orgs/${org}`, auth)).status()).toBe(401);
});

test("configure an AI provider and a budget, then summarize and suggest subtasks (V4-2)", async ({ page }) => {
  const org = await signIn(page);
  await page.goto(`/?org=${org}&settings=ai-providers`);
  const providers = page.getByRole("region", { name: "AI providers" });
  await providers.getByRole("button", { name: "Add provider" }).click();
  const form = providers.getByRole("group", { name: "New provider" });
  await form.getByLabel("Provider name").fill("Fake model");
  await form.getByLabel("Kind").selectOption("openai_compatible");
  await form.getByLabel("Base URL").fill("https://fakegit:8443");
  await form.getByLabel("Model").fill("fake-1");
  await form.getByLabel(/API key/u).fill("fake-ai-key");
  await form.getByLabel("Input price per million tokens (minor units)").fill("300");
  await form.getByLabel("Output price per million tokens (minor units)").fill("1500");
  await form.getByRole("checkbox", { name: "Description" }).check();
  await form.getByRole("button", { name: "Create provider" }).click();
  const row = providers.getByRole("row", { name: /Fake model/u });
  await expect(row).toContainText("Stored");
  await expect(row).toContainText("Title, Description");
  await expect(page.getByText("fake-ai-key")).toHaveCount(0);
  let result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  await page.goto(`/?org=${org}&settings=budgets`);
  const budgets = page.getByRole("region", { name: "Budgets" });
  const create = budgets.getByRole("group", { name: "New budget" });
  await create.getByLabel("Token limit").fill("1000000");
  await create.getByRole("button", { name: "Create budget" }).click();
  await expect(budgets.getByRole("row", { name: /Organization/u })).toContainText("1,000,000 tokens");
  result = await new AxeBuilder({ page }).include(".settings").withTags(wcag).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  const projects = await (await page.request.get(`/api/v1/orgs/${org}/projects`)).json() as { items: { id: string }[] };
  const project = projects.items[0]?.id ?? "";
  const created = await page.request.post(`/api/v1/orgs/${org}/issues`, { headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
    data: { projectId: project, title: "Export fails for large files" } });
  expect(created.status()).toBe(201);
  const issue = await created.json() as { id: string; key: string };
  await page.goto(`/?org=${org}&project=${project}&issue=${issue.id}`);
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

  await assist.getByRole("button", { name: "Suggest subtasks" }).click();
  const suggest = page.getByRole("dialog", { name: "Suggest subtasks" });
  await suggest.getByRole("button", { name: "Suggest subtasks" }).click();
  const list = suggest.getByRole("list", { name: "Suggested subtasks" });
  await expect(list).toContainText("Write a regression test");
  await list.getByRole("button", { name: "Create subtask Reproduce the defect" }).click();
  await expect(list).toContainText(/Created [A-Z0-9]+-\d+/u);
  await suggest.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("region", { name: "Child issues" })).toContainText("Reproduce the defect");

  await page.goto(`/?org=${org}&settings=budgets`);
  await expect(budgets.getByRole("row", { name: /Organization/u })).toContainText("3,000 tokens"); // two calls of 1,500 reported tokens
});
