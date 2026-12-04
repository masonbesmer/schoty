import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers.ts";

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
