import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { base, login, requiredEnv } from "./helpers.ts";

// v2.0 journeys (docs/27-v2.0.md). V20-2: the upgrade notice banner. The 2.0 migration writes the
// notices; this fresh instance has none, so the test adds one for a new member the way it does.
// V20-3: projects without teams (W04).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

test("V20-2: the upgrade notice shows, passes axe in both themes, and stays dismissed", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const workspaces = (await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string }[] }).items;
  const workspace = workspaces[0]?.id ?? "";
  const invite = await page.request.post(`/api/v2/workspaces/${workspace}/invites`, { headers: { Origin: base }, data: { email: `nora-${run}@example.test`, role: "admin" } });
  expect(invite.status()).toBe(201);
  const { token } = await invite.json() as { token: string };

  const admin = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  const redeemed = await admin.request.post(`/api/v2/workspaces/${workspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Nora ${run}`, password: "v20 admin fixture password only" },
  });
  expect(redeemed.status()).toBe(201);
  const { id } = await (await admin.request.get("/api/v2/me")).json() as { id: string };
  execFileSync("docker", ["exec", "-i", `${requiredEnv("COMPOSE_PROJECT_NAME")}-db-1`, "psql", "-U", "schoty_owner", "-d", "schoty", "-v", "ON_ERROR_STOP=1",
    "-c", `INSERT INTO upgrade_notices (user_id, key) VALUES ('${id}', 'workspaces-2.0')`]);

  await admin.goto(`/?workspace=${workspace}`);
  const banner = admin.getByRole("region", { name: "Schoty 2.0" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Organizations are now workspaces.");
  await expect(banner.getByRole("link", { name: "Settings → Projects" })).toBeVisible();
  await expect(banner.getByRole("link", { name: "Schoty 2.0 release notes" })).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await admin.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page: admin }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), colorScheme).toEqual([]);
  }

  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toBeHidden();
  await admin.reload();
  await expect(admin.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(admin.getByRole("region", { name: "Schoty 2.0" })).toHaveCount(0);
  expect((await (await admin.request.get("/api/v2/me/notices")).json() as { items: unknown[] }).items).toEqual([]);
  // Other people never had the notice.
  await expect(page.getByRole("region", { name: "Schoty 2.0" })).toHaveCount(0);
});

test("V20-3: a new workspace creates a project with no other setup, and its creator manages it", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const workspaces = (await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string }[] }).items;
  const invite = await page.request.post(`/api/v2/workspaces/${workspaces[0]?.id ?? ""}/invites`, { headers: { Origin: base }, data: { email: `wren-${run}@example.test`, role: "member" } });
  expect(invite.status()).toBe(201);
  const { token } = await invite.json() as { token: string };
  const person = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await person.request.post(`/api/v2/workspaces/${workspaces[0]?.id ?? ""}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Wren ${run}`, password: "v20 member fixture password only" },
  })).status()).toBe(201);

  // A workspace of their own, then straight to Settings → Projects: no team to make first.
  const created = await person.request.post("/api/v2/workspaces", { headers: { Origin: base }, data: { slug: `wren-${run}`, name: `Wren ${run}` } });
  expect(created.status()).toBe(201);
  const { id: workspace } = await created.json() as { id: string };
  await person.goto(`/?workspace=${workspace}&settings=projects`);
  const form = person.locator("form", { has: person.getByRole("button", { name: "Create project" }) });
  await expect(form.getByLabel("New project name")).toBeVisible();
  await expect(form.getByLabel("Visibility")).toHaveValue("private");
  await expect(form.getByLabel(/team/iu)).toHaveCount(0);
  await expect(person.getByRole("link", { name: "Teams" })).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await person.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page: person }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), colorScheme).toEqual([]);
  }
  await form.getByLabel("New project name").fill("Garden");
  await form.getByLabel("Key").fill("GDN");
  await form.getByLabel("Visibility").selectOption("workspace");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(person.getByRole("heading", { name: "GDN Garden" })).toBeVisible();
  // The creator manages it: the project's own settings open for them.
  const settings = person.locator("section[aria-labelledby=project-settings]");
  await expect(settings.getByLabel("Visibility")).toHaveValue("workspace");

  const projects = (await (await person.request.get(`/api/v2/workspaces/${workspace}/projects`)).json() as
    { items: { id: string; key: string; visibility: string; capabilities: { administer: boolean } }[] }).items;
  const garden = projects.find((project) => project.key === "GDN");
  expect(garden).toMatchObject({ visibility: "workspace", capabilities: { administer: true } });
  const grants = (await (await person.request.get(`/api/v2/workspaces/${workspace}/projects/${garden?.id ?? ""}/grants`)).json() as
    { items: { userId: string; role: string }[] }).items;
  const { id: me } = await (await person.request.get("/api/v2/me")).json() as { id: string };
  expect(grants).toEqual([expect.objectContaining({ userId: me, role: "manager" })]);
});
