import { expect, test, type Page } from "@playwright/test";
import { base, login, ownerEmail } from "./helpers.ts";

// QA fixes for setup, sign-in, Settings and instance administration (2026-12-14 run, batch B7).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  return workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

test("A01-5: a deep link to /admin survives sign-in", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/u);
  await login(page);
  await expect(page).toHaveURL(/\/admin$/u);
  await expect(page.getByRole("heading", { name: "Instance administration" })).toBeVisible();
});

test("A03-6, A03-11, A17-14: the new project form suggests key and slug, and works for names without Latin letters", async ({ page }) => {
  const workspace = await setup(page);
  await page.goto(`/?workspace=${workspace}&settings=projects`);
  const form = page.locator("form", { has: page.getByRole("button", { name: "Create project" }) });
  await form.getByLabel("New project name").fill("Ünïcödé Team");
  await expect(form.getByLabel("Key")).toHaveValue("UT");
  await expect(form.getByLabel("Slug")).toHaveValue("unicode-team");

  // A Cyrillic name: the slug follows the key the person types.
  await form.getByLabel("New project name").fill("Проект");
  await expect(form.getByLabel("Key")).toHaveValue("");
  const key = `R${run.toUpperCase()}`;
  await form.getByLabel("Key").fill(key);
  await expect(form.getByLabel("Slug")).toHaveValue(key.toLowerCase());
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: `${key} Проект` })).toBeVisible();

  // The same slug again names the slug field in the message. The open project's page leads back to the form.
  await expect(form).toHaveCount(0);
  await page.getByRole("region", { name: "Projects you manage" }).getByRole("button", { name: "New project" }).click();
  await expect(form.getByLabel("New project name")).toBeFocused();
  await form.getByLabel("New project name").fill(`Again ${run}`);
  await form.getByLabel("Key").fill(`S${run.toUpperCase()}`);
  await form.getByLabel("Slug").fill(key.toLowerCase());
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Choose another slug." })).toBeVisible();

  // A look at another project takes nothing typed away (REV1-4).
  await page.getByRole("navigation", { name: "Managed projects" }).getByRole("link", { name: "Проект" }).click();
  await expect(form).toHaveCount(0);
  await page.getByRole("region", { name: "Projects you manage" }).getByRole("button", { name: "New project" }).click();
  await expect(form.getByLabel("New project name")).toHaveValue(`Again ${run}`);
});

test("A07-3: a custom issue type can be added to a project from its settings", async ({ page }) => {
  const workspace = await setup(page);
  const typeKey = `incident-${run}`;
  await call(page, "POST", `/workspaces/${workspace}/issue-types`, { key: typeKey, settings: { name: `Incident ${run}`, icon: "incident" } }, {}, 201);
  const project = await call<{ id: string; name: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `types-${run}`, key: `Y${run.toUpperCase()}`, name: `Types ${run}`, visibility: "private" }, {}, 201);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project.id}`);
  // A project's settings show one group at a time; the part's link opens its group (Laws of UX: Hick's law, chunking).
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Issue types", exact: true }).click();
  const types = page.locator("section[aria-labelledby=types-title]");
  await types.getByRole("button", { name: `Add Incident ${run} to Types ${run}` }).click();
  // It opens at once, to choose its fields (ADR 0197).
  await expect(types.getByRole("group", { name: `Incident ${run} settings` })).toBeVisible();
  await expect(types.getByRole("button", { name: `Add Incident ${run} to Types ${run}` })).toHaveCount(0);
  const configured = await call<{ items: { type: { key: string }; active: boolean }[] }>(page, "GET", `/workspaces/${workspace}/projects/${project.id}/issue-types`);
  expect(configured.items.find((item) => item.type.key === typeKey)?.active).toBe(true);
  await call(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project.id, title: "Typed", type: typeKey }, { "Idempotency-Key": crypto.randomUUID() }, 201);
});

test("A03-2: the invitation gives a link that fills in the workspace", async ({ page, browser, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const workspace = await setup(page);
  await page.goto(`/?workspace=${workspace}&settings=workspace`);
  await expect(page.getByText(`Workspace ID ${workspace}`)).toBeVisible();
  await page.goto(`/?workspace=${workspace}&settings=members`);
  await page.getByLabel("Email").fill(`linked-${run}@example.test`);
  await page.getByRole("button", { name: "Invite" }).click();
  const link = (await page.locator(".notice code.command").innerText()).trim();
  expect(link).toBe(`${base}/invite?workspace=${workspace}`);
  const token = (await page.locator("code.one-time").innerText()).trim();
  expect(link).not.toContain(token);
  await page.getByRole("button", { name: "Copy link and token" }).click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/gu, "\n")).toBe(`Join the workspace at ${link}\nInvitation token: ${token}`);

  const invitee = await browser.newPage({ baseURL: base });
  try {
    await invitee.goto(link);
    // The link names the workspace, so only the token is asked for (P01-016).
    await expect(invitee.getByLabel("Invitation token")).toBeFocused();
    await expect(invitee.getByLabel(/^Workspace/u)).toHaveCount(0);
    await invitee.getByLabel("Invitation token").fill(token);
    await invitee.getByLabel("Display name").fill(`Linked ${run}`);
    await invitee.getByLabel("Password", { exact: true }).fill("linked member fixture password only");
    await invitee.getByRole("button", { name: "Accept invitation" }).click();
    // After the flow's designed last step ("You joined …"), which goes on by itself.
    await expect(invitee.getByRole("button", { name: `Account: Linked ${run}` })).toBeVisible({ timeout: 10_000 });
  } finally {
    await invitee.close();
  }
});

test("A01-7, A07-4, A15-8: first-run hints, date bounds, normal radio buttons", async ({ page }) => {
  await setup(page);
  // An owner's empty workspace offers to create a project.
  const created = await call<{ id: string }>(page, "POST", "/workspaces", { slug: `empty-${run}`, name: `Empty ${run}` }, {}, 201);
  await page.goto(`/?workspace=${created.id}`);
  await page.getByRole("main").getByRole("link", { name: "Create a project" }).click(); // The empty navigator offers it too.
  await expect(page.getByRole("button", { name: "Create project" })).toBeVisible();

  await page.goto(`/?workspace=${created.id}&settings=fields`);
  await page.getByRole("button", { name: "New field" }).click();
  const dialog = page.getByRole("dialog", { name: "New field" });
  // Twelve kinds: a searchable list (Laws of UX: choice overload).
  const kind = async (label: string) => {
    await dialog.getByRole("combobox", { name: "Kind" }).click();
    await page.getByRole("listbox").getByRole("option", { name: label, exact: true }).click();
  };
  await kind("Whole number");
  await expect(dialog.getByLabel("Minimum")).toBeVisible();
  // Dates and date-times take bounds (A07-4), typed as people write them (Postel's law); kinds without an order do not.
  await kind("Date");
  await expect(dialog.getByLabel("Minimum")).toHaveAttribute("data-normalise", "date");
  await kind("Yes/no");
  await expect(dialog.getByLabel("Minimum")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto(`/?workspace=${created.id}&settings=github`);
  for (const name of ["Fine-grained access token", "GitHub App installation"]) {
    const box = await page.getByRole("radio", { name }).boundingBox();
    expect(box?.width ?? 0, name).toBeLessThan(24);
  }

  // The account page names its own session (A01-8), as the device in hand (Laws of UX: mental model).
  await page.goto("/account");
  await expect(page.getByText("This device", { exact: true })).toBeVisible();
  await expect(page.getByText(ownerEmail).first()).toBeVisible();
});
