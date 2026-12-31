import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Laws of UX overhaul, area "settings": signing in, the account, Settings and instance administration. Each test is one
// law-driven behaviour: a chunked, filterable settings navigation with a trail and the old addresses (Hick, Miller, choice
// overload, working memory, Jakob), roles side by side (choice overload, cognitive bias), unsaved changes kept in view and
// guarded (Zeigarnik), token purposes and secrets in groups (Hick, chunking), the account page's parts (chunking, mental model,
// Doherty), sign-in conventions and steps (Jakob, Parkinson, goal-gradient), and a project's danger zone last (Von Restorff,
// serial position). The owner has no second factor here, and this spec turns none on.
test.describe.configure({ mode: "serial", timeout: 90_000 });

const run = Date.now().toString(36).slice(-5);
let page: Page;
let ws = "";

async function call<T>(at: Page, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object): Promise<T> {
  const response = await at.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }) }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}
const go = (query: string) => page.goto(`/?workspace=${ws}&${query}`);

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? "";
});
test.afterAll(async () => { await page.context().close(); });

test("settings: groups of at most seven, a filter that opens the first match, a trail, and old addresses", async () => {
  await go("settings=projects");
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(nav.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
  // Every group is labelled and short (Miller's law); the most used section is first and the personal one last (serial position).
  const groups = nav.getByRole("list");
  expect(await groups.count()).toBeGreaterThanOrEqual(5);
  for (const size of await groups.evaluateAll((lists) => lists.map((list) => list.querySelectorAll("a").length))) expect(size).toBeLessThanOrEqual(7);
  const links = nav.getByRole("link");
  await expect(links.first()).toHaveText("Projects");
  await expect(links.last()).toHaveText("Notifications");

  // Choice overload: typing narrows the list, Enter opens the first match.
  const find = page.getByRole("searchbox", { name: "Find a setting" });
  await find.fill("backup");
  await expect(links).toHaveText(["Backups and import"]);
  await find.press("Enter");
  await expect(page).toHaveURL(/settings=backups/u);
  await expect(page.getByRole("heading", { name: "Backups", level: 2 })).toBeVisible();
  await expect(find).toHaveValue("");
  // Working memory: the trail says where this is.
  const trail = page.getByRole("navigation", { name: "You are here" });
  await expect(trail).toContainText("Administration");
  await expect(trail.locator("[aria-current=page]")).toHaveText("Backups and import");
  // Nothing matches: say so, and offer the way back; account words point to the account page.
  await find.fill("passkey");
  await expect(page.getByRole("link", { name: "your account page" })).toBeVisible();
  await find.fill("zzzz");
  await expect(nav.getByText("No setting matches “zzzz”.")).toBeVisible();
  await nav.getByRole("button", { name: "Show all settings" }).click();
  await expect(links.first()).toHaveText("Projects");

  // Jakob's law: a natural address for a section opens it under its own address.
  await go("settings=people");
  await expect(page).toHaveURL(/settings=members/u);
  await expect(nav.getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
});

test("members: the roles to invite with stand side by side, the everyday one recommended and picked", async () => {
  await go("settings=members");
  const role = page.getByRole("group", { name: "Role", exact: true });
  await expect(role).toBeVisible();
  await expect(role.locator("input[type=radio][name=role][value=member]")).toBeChecked();
  await expect(role.locator(".ux-compare-option[data-recommended]")).toContainText("Member");
  await expect(role.locator(".ux-compare-option[data-recommended]")).toContainText("Recommended");
  // Each card lists the same facts, so differences show at once.
  for (const value of ["guest", "member", "admin"]) {
    await expect(role.locator(".ux-compare-option", { has: page.locator(`input[value=${value}]`) }).locator(".ux-fact")).toHaveCount(6);
  }
  await role.locator("input[type=radio][name=role][value=guest]").check();
  await expect(role.locator("input[type=radio][name=role][value=guest]")).toBeChecked();
});

test("workspace settings: changes not saved are marked, kept in reach, and leaving asks first", async () => {
  await go("settings=workspace");
  const region = page.getByRole("region", { name: "Workspace", exact: true });
  const field = region.getByLabel("Name");
  const before = await field.inputValue();
  await field.fill(`${before} ${run}`);
  await expect(region.getByText("Not saved", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Members" }).click();
  const leave = page.getByRole("dialog", { name: "Leave without saving?" });
  await expect(leave).toContainText("not saved");
  await expect(leave.getByRole("button", { name: "Cancel" })).toBeFocused();
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/settings=workspace/u);
  await expect(field).toHaveValue(`${before} ${run}`);
  // Back to what is stored: nothing is unsaved any more.
  await field.fill(before);
  await expect(region.getByText("Not saved", { exact: true })).toHaveCount(0);
});

test("API tokens: a purpose sets the scopes, and the secret is shown once in groups that copy whole", async () => {
  await page.goto("/account");
  const tokens = page.getByRole("region", { name: "API tokens" });
  const form = tokens.getByRole("group", { name: "New token" });
  // Read only is the safe default.
  await expect(form.locator("input[name=purpose][value=read]")).toBeChecked();
  const scope = (id: string) => form.locator(`input[name=scope][value='${id}']`);
  await expect(scope("issues:write")).not.toBeChecked();
  await form.locator("input[name=purpose][value=write]").check();
  await expect(scope("issues:read")).toBeChecked();
  await expect(scope("issues:write")).toBeChecked();
  // The cards are the one comparison; the ticks one by one are folded away (Occam's razor) until asked for.
  await expect(form.getByRole("checkbox", { name: "Create and edit issues, transitions and comments" })).toBeHidden();
  await form.getByText("Choose scopes one by one").click();
  // A scope changed by hand moves the purpose to the one that matches.
  await form.getByRole("checkbox", { name: "Create and edit issues, transitions and comments" }).uncheck();
  await expect(form.locator("input[name=purpose][value=read]")).toBeChecked();
  await form.getByLabel("Token name").fill(`Laws ${run}`);
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  await expect(shown).toBeFocused();
  const code = shown.locator("code");
  const secret = (await code.textContent()) ?? "";
  expect(secret).toMatch(/^schoty_pat_\S+$/u);
  expect(await code.locator("span").count()).toBeGreaterThan(2);
  await shown.getByRole("button", { name: "Done" }).click();
  await tokens.getByRole("button", { name: `Revoke Laws ${run}` }).click();
  await page.getByRole("dialog", { name: `Revoke the token Laws ${run}?` }).getByRole("button", { name: "Revoke" }).click();
  await expect(tokens.getByRole("button", { name: `Revoke Laws ${run}` })).toHaveCount(0);
});

test("account: four parts a press away, this device named, and a picked accent says Saved at once", async () => {
  await page.goto("/account");
  const parts = page.getByRole("navigation", { name: "Parts of this page" });
  await expect(parts.getByRole("link")).toHaveText(["Appearance", "Sign-in and security", "API tokens", "Workspaces"]);
  await parts.getByRole("link", { name: "Sign-in and security" }).click();
  await expect(page.getByRole("heading", { name: "Sign-in and security" })).toBeFocused();
  await expect(page.getByRole("region", { name: "Sessions" }).getByText("This device", { exact: true })).toBeVisible();

  const appearance = page.getByRole("region", { name: "Appearance" });
  const was = await appearance.locator("input[name=accent]:checked").getAttribute("value");
  const other = was === "teal" ? "Purple" : "Teal";
  await appearance.getByRole("radio", { name: other }).check();
  await expect(appearance.getByText("Saved.", { exact: true })).toBeVisible();
  // Put back what it was, for the specs after this one.
  if (was) await appearance.locator(`input[name=accent][value=${was}]`).check();
  await expect(appearance.locator(`input[name=accent][value=${was ?? "blue"}]`)).toBeChecked();
});

test("sign-in: the conventions people know, filled in by the browser, and steps for a password reset", async ({ browser }) => {
  const visitor = await (await browser.newContext({ baseURL: base })).newPage();
  try {
    await visitor.goto("/login");
    await expect(visitor.getByLabel("Email", { exact: true })).toHaveAttribute("autocomplete", "username");
    await expect(visitor.getByLabel("Email", { exact: true })).toBeFocused();
    await expect(visitor.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
    await expect(visitor.getByRole("button", { name: "Show password" })).toBeVisible();
    await visitor.getByRole("link", { name: "Forgot password?" }).click();
    await expect(visitor).toHaveURL(/\/reset$/u);
    const steps = visitor.getByRole("group", { name: "Resetting your password" });
    await expect(steps).toContainText("Step 1 of 3");
    await expect(visitor.getByLabel("New password")).toHaveAttribute("autocomplete", "new-password");
    await visitor.getByLabel("New password").focus();
    await expect(steps).toContainText("Step 2 of 3");
    // A token pasted with spaces around it is taken as it is meant.
    await visitor.getByLabel("Recovery token").fill("  not-a-real-token  ");
    await visitor.getByLabel("New password").fill("a long enough password here");
    await visitor.getByRole("button", { name: "Reset password" }).click();
    await expect(visitor.getByRole("alert").first()).toBeVisible();
    await expect(visitor.getByLabel("Recovery token")).toHaveValue("not-a-real-token");
  } finally { await visitor.context().close(); }
});

test("project settings: one group of parts at a time, and the danger zone last in its group, apart from Save project", async () => {
  const project = await call<{ id: string; name: string }>(page, "POST", `/workspaces/${ws}/projects`, { slug: `laws-${run}`, key: `L${run.toUpperCase()}`, name: `Laws ${run}`, visibility: "private" });
  await go(`settings=projects&item=${project.id}`);
  const parts = page.getByRole("navigation", { name: "Project settings" });
  for (const group of ["Project", "Issues", "Automation", "Sharing"]) await expect(parts.getByRole("group", { name: group })).toBeVisible();
  await expect(parts.getByRole("group", { name: "Project" }).getByRole("link").last()).toHaveText("Danger zone");
  const danger = page.getByRole("region", { name: "Danger zone" });
  await expect(danger.getByRole("button", { name: "Archive project" })).toBeVisible();
  await expect(danger.getByRole("button", { name: "Save project" })).toHaveCount(0);
  // The danger zone is the last part of the group in view; the other groups wait behind their links (Hick's law, chunking).
  const shown = page.locator(".settings-content .project-part:not([hidden])");
  expect(await shown.locator("section[aria-labelledby]").last().getAttribute("aria-labelledby")).toBe("project-danger-title");
  await expect(page.getByRole("region", { name: "Automations" })).toBeHidden();
  await parts.getByRole("link", { name: "Automations", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Automations", level: 3 })).toBeFocused();
  await expect(danger).toBeHidden();
  await parts.getByRole("link", { name: "General", exact: true }).click();
  // The general form says when it holds changes.
  const general = page.getByRole("region", { name: "General" });
  await general.getByLabel("Project name").fill(`Laws ${run} renamed`);
  await expect(general.getByText("Not saved", { exact: true })).toBeVisible();
  await general.getByRole("button", { name: "Save project" }).click();
  await expect(general.getByText("Not saved", { exact: true })).toHaveCount(0);
  await call(page, "DELETE", `/workspaces/${ws}/projects/${project.id}`);
});

test("peak-end: deleting one's own workspace ends on a toast that says so on the page it lands on, not a bare page load", async () => {
  const name = `Laws gone ${run}`;
  const doomed = await call<{ id: string }>(page, "POST", "/workspaces", { name, slug: `laws-gone-${run}` });
  await page.goto(`/?workspace=${doomed.id}&settings=workspace`);
  await page.getByRole("button", { name: "Delete workspace", exact: true }).click();
  await page.getByRole("dialog", { name: `Delete ${name}?` }).getByRole("button", { name: "Delete workspace" }).click();
  await expect(page.locator("#toast")).toContainText(`${name} is deleted for everyone. Only an instance administrator can restore it.`);
  // The words were carried in the address and taken out of it again.
  await expect(page).not.toHaveURL(/notice=/u);
});
