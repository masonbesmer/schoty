import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, choose, login } from "./helpers.ts";

// ADR 0206 (SHOT-4): quick issue creation in the Backlog, Jira-like. A "Create issue" row at the foot of the backlog opens a
// composer with a type picker; Enter creates and keeps it open; several pasted lines make one issue each; a refused create
// offers the full form; read-only members get no composer.
test.describe.configure({ timeout: 90_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "quick create member fixture";
type Issue = { id: string; key: string; title: string; type: string; status: string };

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, ...(body && { data: body }),
    headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers } });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

let page: Page;
let workspace = "";
let ws = "";
let project = "";

const backlog = (on: Page) => on.getByRole("region", { name: "Backlog", exact: true });
const foot = (on: Page) => backlog(on).getByRole("button", { name: "Create issue in Backlog", exact: true });
const field = (on: Page) => on.getByRole("textbox", { name: "New issue in Backlog", exact: true });
const typePicker = (on: Page) => on.getByRole("combobox", { name: "Type of the new issue in Backlog", exact: true });
const rowTitles = (on: Page) => backlog(on).locator(".issue-rows > .issue-row .row-title > a");
const ranked = async () => (await call<{ items: Issue[] }>(page, "GET", `${ws}/projects/${project}/backlog`)).items;
const open = (on: Page, id = project) => on.goto(`/?workspace=${workspace}&project=${id}&tab=issues&mode=backlog`);
async function paste(on: Page, text: string) {
  await field(on).evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const { items } = await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces");
  workspace = items.find((item) => item.slug === "workspace")?.id ?? items[0]?.id ?? "";
  ws = `/workspaces/${workspace}`;
  project = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `quick-${run}`, key: `Q${run.toUpperCase()}`, name: `Quick ${run}`, visibility: "workspace" })).id;
  await call(page, "POST", `${ws}/issues`, { projectId: project, title: `Existing ${run}` });
});
test.afterAll(async () => { await page.context().close(); });

test("the backlog's foot creates issues one after another with the chosen type, at the end of the backlog", async () => {
  await open(page);
  await expect(rowTitles(page)).toHaveText([`Existing ${run}`]);
  await foot(page).click();
  await expect(field(page)).toBeFocused();
  await choose(page, "Type of the new issue in Backlog", "Bug");
  await field(page).fill(`First bug ${run}`);
  await field(page).press("Enter");
  await expect(page.locator("#announcer")).toHaveText(/^Created \S+ in Backlog\.$/u);
  // The composer stays open, empty and focused, with the type kept.
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();
  await expect(typePicker(page)).toHaveAttribute("data-value", "bug");
  await page.keyboard.type(`Second bug ${run}`);
  await page.keyboard.press("Enter");
  await expect(rowTitles(page)).toHaveText([`Existing ${run}`, `First bug ${run}`, `Second bug ${run}`]);
  const items = await ranked();
  expect(items.map((item) => [item.title, item.type])).toEqual([[`Existing ${run}`, "task"], [`First bug ${run}`, "bug"], [`Second bug ${run}`, "bug"]]);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((item) => item.id), "backlog composer").toEqual([]);

  // Escape closes it and gives focus back to the foot's button.
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  await expect(foot(page)).toBeFocused();
  // The type chosen last is where the composer starts next time, also after a reload (per device).
  await page.reload();
  await foot(page).click();
  await expect(typePicker(page)).toHaveAttribute("data-value", "bug");
  // Leaving it empty closes it.
  await rowTitles(page).first().focus();
  await expect(field(page)).toHaveCount(0);
  // The header's "+" opens the same composer at the foot.
  await backlog(page).getByRole("button", { name: "New issue in Backlog", exact: true }).click();
  await expect(field(page)).toBeFocused();
  await expect(foot(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(backlog(page).getByRole("button", { name: "New issue in Backlog", exact: true })).toBeFocused();
});

test("pasting several lines offers one issue a line", async () => {
  await open(page);
  await foot(page).click();
  await choose(page, "Type of the new issue in Backlog", "Task");
  await paste(page, `  Paste one ${run}\n\nPaste two ${run}\r\nPaste three ${run}\n`);
  const offer = page.getByRole("group", { name: "Pasted lines" });
  // Worded and weighted as the New issue dialog's offer (Laws of UX: similarity).
  await expect(offer).toContainText("You pasted 3 lines");
  await expect(offer).toContainText("Create one issue per line?");
  await expect(field(page)).toHaveValue("");
  await offer.getByRole("button", { name: "Create 3 issues" }).click();
  await expect(page.locator("#announcer")).toHaveText("Created 3 issues in Backlog.");
  await expect(offer).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  await expect(rowTitles(page)).toHaveText([`Existing ${run}`, `First bug ${run}`, `Second bug ${run}`, `Paste one ${run}`, `Paste two ${run}`, `Paste three ${run}`]);

  // "Keep as one title" puts the lines into the title, joined by spaces.
  await paste(page, `Joined a ${run}\nJoined b ${run}`);
  await page.getByRole("button", { name: "Keep as one title" }).click();
  await expect(field(page)).toHaveValue(`Joined a ${run} Joined b ${run}`);
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");
});

test("a refused create keeps the title and opens the full form with it", async () => {
  const etag = (await page.request.get(`/api/v4${ws}/projects/${project}`)).headers().etag ?? "";
  const required = await call<{ id: string }>(page, "POST", `${ws}/fields`, { name: `Severity ${run}`, kind: "short-text", active: true });
  await call(page, "PUT", `${ws}/projects/${project}/issue-types/bug`, { active: true, fields: [{ fieldId: required.id, required: true }] }, { "If-Match": etag });
  await open(page);
  await foot(page).click();
  await choose(page, "Type of the new issue in Backlog", "Bug");
  await field(page).fill(`Needs severity ${run}`);
  await field(page).press("Enter");
  await expect(page.locator(".quick-create [role=alert]")).toBeVisible();
  await expect(field(page)).toHaveValue(`Needs severity ${run}`);
  await page.getByRole("button", { name: "Open full form" }).click();
  const dialog = page.getByRole("dialog", { name: /^New issue in Quick/u });
  await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(`Needs severity ${run}`);
  await expect(dialog).toContainText("Bug");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(field(page)).toHaveValue(`Needs severity ${run}`);
  await page.keyboard.press("Escape");
});

test("a read-only member gets no Create issue row", async ({ browser }) => {
  const email = `quick-${run}@example.test`;
  const invited = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email, role: "member" });
  const member = await browser.newPage({ baseURL: base });
  await call(member, "POST", `${ws}/invites/redeem`, { token: invited.token, displayName: `Quick member ${run}`, password: memberPassword });
  await open(member);
  await expect(rowTitles(member).first()).toBeVisible();
  await expect(member.getByText("You can view this project. Ask a project manager for access to change issues.")).toBeVisible();
  await expect(foot(member)).toHaveCount(0);
  await expect(backlog(member).getByRole("button", { name: "New issue in Backlog" })).toHaveCount(0);
  await member.close();
});
