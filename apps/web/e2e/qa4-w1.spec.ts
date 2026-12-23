import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA run 419a3f8a (2026-12-17), fix agent W1: board cards stay in their column with a long parent (A06-1, A14-3, A17-1),
// phone columns (A15-11; one at a time since R2), a second status joins its chip (A06-8), "1 issue" (A01-10) and the empty board's
// pointer to the backlog (A17-10).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

type Issue = { id: string; key: string; version: number };

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (workspace) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

const newProject = async (page: Page, suffix: string) => (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
  { slug: `w1${suffix}-${run}`, key: `W${suffix.toUpperCase()}${run.toUpperCase()}`.slice(0, 10), name: `W1 ${suffix} ${run}`, visibility: "workspace" }, 201)).id;
const issue = (page: Page, project: string, title: string, extra: object = {}) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);
const transition = (page: Page, item: Issue, status: string) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${item.id}/transition`, { toStatus: status }, 200, { "If-Match": `"${String(item.version)}"` });

test("A17-10, A01-10, A06-1, A17-1, A15-11: an empty board points to the backlog; cards stay in their column; phone columns swipe one at a time", async ({ page, browser }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await newProject(page, "b");
  // One issue, in the backlog: the board is empty and says where it is; the Issues page counts "1 issue".
  const parent = await issue(page, project, `A parent issue whose title runs on long enough to fill a whole card head ${run}`);
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(page.getByText("1 issue is in the backlog, which this board leaves out.")).toBeVisible();
  await page.getByRole("link", { name: "Open the backlog" }).click();
  await expect(page.locator(".view-count")).toHaveText("1 issue");

  // A child of that parent, both on the board: the "› parent" chip is cut, not the column.
  const child = await transition(page, await issue(page, project, `Child ${run}`, { parentId: parent.id }), "todo");
  await transition(page, await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${parent.id}`), "todo");
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const card = page.locator(`[data-issue="${child.id}"]`);
  await expect(card.locator(".card-parent")).toBeVisible();
  const sizes = await page.$$eval(".board > section.column", (columns) => columns.map((column) => {
    const box = column.getBoundingClientRect();
    return [...column.querySelectorAll(".card")].map((item) => item.getBoundingClientRect().right - box.right);
  }).flat());
  expect(Math.max(...sizes)).toBeLessThanOrEqual(0);
  expect(await card.locator(".card-parent").evaluate((chip) => chip.scrollWidth > chip.clientWidth)).toBe(true);
  await expect(page.getByText(/in the backlog, which this board leaves out/u)).toHaveCount(0);

  // A15-11, R2: on a phone the board shows one column at a time, side by side and 8px apart, with a peek of the next one;
  // the column strip names them and brings one into view, and the page itself never scrolls sideways.
  const phone = await (await browser.newContext({ baseURL: base, viewport: { width: 375, height: 812 }, storageState: await page.context().storageState() })).newPage();
  await phone.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(phone.locator(".board > section.column").first()).toBeVisible();
  const boxes = await phone.$$eval(".board > section.column", (columns) => columns.map((column) => {
    const box = column.getBoundingClientRect();
    return { left: box.left, width: Math.round(box.width), top: Math.round(box.top) };
  }));
  expect(new Set(boxes.map((box) => box.width)).size).toBe(1);
  expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
  expect(boxes[0]?.width ?? 0).toBeLessThan(375 - 16);
  for (let at = 1; at < boxes.length; at++) expect((boxes[at]?.left ?? 0) - (boxes[at - 1]?.left ?? 0) - (boxes[0]?.width ?? 0)).toBeGreaterThanOrEqual(6);
  expect(boxes[1]?.left ?? 0).toBeLessThan(375);
  const strip = phone.getByRole("navigation", { name: "Columns" });
  await expect(strip.getByRole("button").first()).toHaveAttribute("aria-current", "true");
  await strip.getByRole("button").nth(1).click();
  await expect(strip.getByRole("button").nth(1)).toHaveAttribute("aria-current", "true");
  await expect.poll(() => phone.locator(".board").evaluate((board) => board.scrollLeft)).toBeGreaterThan(0);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await phone.context().close();
});

test("A06-8: a second status from Filter joins the Status chip, matched with OR", async ({ page }) => {
  await signIn(page);
  const project = await newProject(page, "f");
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  for (const value of ["In progress", "Done"]) {
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Status", exact: true }).click();
    const popup = page.getByRole("dialog", { name: "Filter by Status" });
    await popup.getByRole("combobox").click();
    await popup.getByRole("option", { name: value, exact: true }).click();
    await page.keyboard.press("Escape");
  }
  await expect(page.locator(".filter-bar .chip-edit")).toHaveText(["Status: In progress, Done"]);
  const filter = JSON.parse(new URL(page.url()).searchParams.get("filter") ?? "{}") as { kind?: string; children?: unknown[] };
  expect(filter.kind).toBe("or");
  expect(filter.children).toHaveLength(2);
});

test("A17-14 (e): a saved view's page shows the view's own filter as fixed chips", async ({ page }) => {
  await signIn(page);
  const project = await newProject(page, "v");
  const filter = { kind: "and", children: [{ kind: "project", id: project }, { kind: "or", children: [{ kind: "priority", value: "high" }, { kind: "priority", value: "urgent" }] }] };
  for (const layout of ["list", "board"] as const) {
    const view = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/views`, {
      name: `Urgent work ${layout} ${run}`, scope: "project", scopeId: project, query: { filter },
      display: { layout, grouping: "none", columns: [] },
    }, 201);
    await page.goto(`/?workspace=${workspace}&view=${view.id}`);
    const saved = page.getByRole("list", { name: "Saved in this view" });
    await expect(saved.getByRole("listitem")).toHaveText(["Priority: High, Urgent"]);
    // The reader's own chips stay separate and removable; the saved ones have no Remove button.
    await expect(saved.getByRole("button")).toHaveCount(0);
  }
});
