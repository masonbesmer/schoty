import { expect, test, type Page } from "@playwright/test";
import { base, login, openBacklogGroups } from "./helpers.ts";

// Visual regression baselines for login, board, list rows and issue panel (docs/06), in both themes; cards and
// rows with every field on and off (V12-4). The clock is fixed so short dates keep their year-less form.
// The fixture project and its issues are fixed; times are masked. Baselines are macOS Chromium
// (the -darwin suffix). Refresh with PLAYWRIGHT_ARGS=--update-snapshots task test-e2e.
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 } });

const themes = ["light", "dark"] as const;
const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name} \\d+ cards$`, "u") });

test("login", async ({ page }) => {
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page).toHaveScreenshot(`login-${theme}.png`);
  }
});

test("board and issue panel", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-07T12:00:00"));
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspace = (await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string; slug: string }[] })
    .items.find((o) => o.slug === "workspace")?.id ?? "";
  const created = await page.request.post(`/api/v2/workspaces/${workspace}/projects`, {
    headers: { Origin: base }, data: { slug: "visual", key: "VIS", name: "Visual fixtures" },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json() as { id: string }).id;
  const me = (await (await page.request.get("/api/v2/me")).json() as { id: string }).id;
  const label = async (name: string) => (await (await page.request.post(`/api/v2/workspaces/${workspace}/labels`, {
    headers: { Origin: base }, data: { projectId: project, name },
  })).json() as { id: string }).id;
  const labels = [await label("docs"), await label("release"), await label("web")];
  // VIS-1 carries every card field: type, priority, dates, labels, an assignee and (below) a blocker.
  const fixtures = [
    { title: "Draft release notes", priority: "high", type: "task", assigneeIds: [me], labelIds: labels, startDate: "2026-12-01", dueDate: "2026-12-18" },
    { title: "Fix login timeout on slow networks", priority: "urgent", type: "bug" },
    { title: "Add CSV export to reports", priority: "medium", type: "task" },
    { title: "Review backup schedule", priority: "low", type: "task" },
  ];
  for (const issue of fixtures) {
    const res = await page.request.post(`/api/v2/workspaces/${workspace}/issues`, {
      headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, ...issue },
    });
    expect(res.status(), issue.title).toBe(201);
  }
  const issuePath = async (key: string) => `/api/v2/workspaces/${workspace}/issues/${(await (await page.request.get(`/api/v2/workspaces/${workspace}/issues/by-key/${key}`)).json() as { id: string }).id}`;
  const blocker = await issuePath("VIS-4");
  const blocks = await page.request.post(`${blocker}/relations`, {
    headers: { Origin: base, "Idempotency-Key": crypto.randomUUID(), "If-Match": (await page.request.get(blocker)).headers().etag ?? "" },
    data: { kind: "blocks", issueId: (await issuePath("VIS-1")).split("/").at(-1) },
  });
  expect(blocks.status(), await blocks.text()).toBe(201);

  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("link", { name: "VIS Visual fixtures" }).click();
  await page.getByRole("button", { name: "New board" }).click();
  const dialog = page.getByRole("dialog", { name: "New board" });
  await dialog.getByLabel("Board name").fill("Release board");
  await dialog.getByRole("combobox", { name: "Project", exact: true }).selectOption({ label: "Visual fixtures" });
  await dialog.getByRole("combobox", { name: "Visible to" }).selectOption("project");
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Release board" })).toBeVisible();
  await page.getByRole("button", { name: "Add status columns" }).click();
  // Spread the cards: VIS-2 to To do, VIS-3 to In progress.
  for (const [key, target] of [["VIS-2", "To do"], ["VIS-3", "To do"], ["VIS-3", "In progress"]] as const) {
    await page.getByRole("button", { name: `Move ${key}` }).click();
    await page.getByLabel("Column").selectOption({ label: target });
    await page.getByRole("button", { name: "Move card" }).click();
    await expect(column(page, target).getByRole("link", { name: new RegExp(`^${key} `, "u") })).toBeVisible();
  }
  await expect(column(page, "In progress")).toHaveAccessibleName("In progress 1 cards");
  const boardUrl = page.url();

  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(boardUrl);
    await expect(column(page, "Backlog")).toHaveAccessibleName("Backlog 2 cards");
    await expect(page.getByRole("region", { name: "Release board" })).toHaveScreenshot(`board-${theme}.png`);
    await page.getByRole("link", { name: /^VIS-2 /u }).click();
    const detail = page.getByRole("region", { name: /VIS-2/u });
    await expect(detail.getByRole("button", { name: "Add a description…" })).toBeVisible();
    await expect(detail.getByText("No one has approved this status yet.")).toBeVisible();
    await expect(detail).toHaveScreenshot(`issue-view-${theme}.png`, { mask: [detail.locator(":has(> time)")] });
  }

  // The same board with every card field off, through the view's stored display (ADR 0074).
  const viewPath = `/api/v2/workspaces/${workspace}/views/${new URL(boardUrl).searchParams.get("view") ?? ""}`;
  const stored = await page.request.get(viewPath);
  const view = await stored.json() as { name: string; scope: string; scopeId: string; query: object; display: object };
  expect((await page.request.put(viewPath, {
    headers: { Origin: base, "If-Match": stored.headers().etag ?? "" },
    data: { name: view.name, scope: view.scope, scopeId: view.scopeId, query: view.query, display: { ...view.display, cardFields: [] } },
  })).status()).toBe(200);
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(boardUrl);
    await expect(column(page, "Backlog")).toHaveAccessibleName("Backlog 2 cards");
    await expect(page.locator(".card .lozenge")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Release board" })).toHaveScreenshot(`board-fields-off-${theme}.png`);
  }

  // Issue rows grouped by status (ADR 0084) with every property and the blocker mark, then with only key and title.
  const list = `/?workspace=${workspace}&project=${project}&tab=issues`;
  // Backlog starts collapsed in All mode (V21-5); the baselines show its rows.
  await openBacklogGroups(page, [project]);
  for (const [name, query] of [["on", "&columns=key,title,type,status,priority,assignees,labels,start-date,due-date"], ["off", "&columns=key,title&blocked=hide"]] as const) {
    for (const theme of themes) {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(list + query);
      await expect(page.locator(".issue-row")).toHaveCount(4);
      await expect(page.locator(".issue-list")).toHaveScreenshot(`list-fields-${name}-${theme}.png`);
    }
  }

  // The sidebar's icons expanded and collapsed, the project's pages under it, and the project tabs (V12-10).
  // Only this fixture's parts are captured: other suites add projects and boards to the sidebar.
  const nav = page.getByRole("complementary", { name: "Workspace navigation" });
  const personal = nav.getByRole("navigation", { name: "Personal" });
  const entry = nav.locator(".project-entry").filter({ has: page.getByRole("link", { name: "VIS Visual fixtures" }) });
  const toggle = page.getByRole("button", { name: "Sidebar", exact: true });
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(list);
    await expect(entry.getByRole("link", { name: "Milestones of Visual fixtures" })).toBeVisible();
    await expect(personal).toHaveScreenshot(`nav-personal-${theme}.png`, { mask: [nav.locator(".badge")] });
    await expect(entry).toHaveScreenshot(`nav-project-${theme}.png`);
    await expect(page.getByRole("navigation", { name: "Project pages" })).toHaveScreenshot(`project-tabs-${theme}.png`);
    // The whole shell (ADR 0084): grey page, top bar, sidebar and the one white content panel. The project and board
    // lists are masked, since other suites add to them.
    await expect(page).toHaveScreenshot(`shell-${theme}.png`, {
      mask: [nav.locator(".badge, [aria-labelledby='nav-projects'], [aria-labelledby='nav-boards']")],
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(personal).toHaveScreenshot(`nav-personal-collapsed-${theme}.png`, { mask: [nav.locator(".badge")] });
    await toggle.click();
  }
});
