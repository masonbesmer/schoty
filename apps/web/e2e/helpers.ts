import { expect, test, type Locator, type Page } from "@playwright/test";

export function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Use task test-e2e to start the Schoty browser test instance.");
  return value;
}

export const base = requiredEnv("SCHOTY_E2E_URL");
export const ownerEmail = "owner@example.test";
export const ownerPassword = "owner keyboard fixture only";

export async function login(page: Page, email = ownerEmail, password = ownerPassword) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await submit.click();
  // Sign-ins are limited to 20 a minute per address, and the suite signs in from one address. When it runs
  // fast enough to meet the limit, wait it out rather than fail the journey.
  const limited = page.getByText("Too many attempts.");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await Promise.race([
      page.waitForURL((url) => url.pathname !== "/login", { timeout: 2_000 }),
      page.getByRole("alert").first().waitFor({ timeout: 2_000 }),
    ]).catch(() => undefined);
    if (!await limited.isVisible()) return;
    // The wait is the suite's own doing, so it does not count against the test's or the hook's time (a hook has 30 seconds).
    const { timeout } = test.info();
    if (attempt === 0 && timeout > 0) test.info().setTimeout(timeout + 90_000);
    await page.waitForTimeout(20_000);
    await submit.click();
  }
}

/** Opens the account menu on the person's initials, at the bottom of the navigator or in the top bar on narrow screens (ADR 0168). */
export async function accountMenu(page: Page) {
  await page.getByRole("button", { name: /^Account: /u }).click();
  return page.getByRole("menu", { name: /^Account: /u });
}

/** Waits until live updates are connected: the shell's status says so to screen readers and draws nothing (styles.css). */
export const expectLive = (page: Page) => expect(page.getByRole("status").filter({ hasText: /^Live$/u })).toBeAttached();

/** Confirms the password in the app's dialog when the change just asked for needs a recent sign-in, then waits for `done`. */
export async function confirmIfAsked(page: Page, done: Locator, password = ownerPassword) {
  const dialog = page.getByRole("dialog", { name: "Confirm your password" });
  await expect(dialog.or(done).first()).toBeVisible();
  if (await dialog.isVisible()) {
    await dialog.getByLabel("Password", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "Confirm and continue" }).click();
  }
  await expect(done).toBeVisible();
}

export async function signOut(page: Page) {
  await (await accountMenu(page)).getByRole("menuitem", { name: "Sign out" }).click();
}

/** Opens a board's or list view's "…" menu (ADR 0084) and picks an item. */
export async function viewAction(page: Page, item: string) {
  await page.getByRole("button", { name: /^(Board|View) actions$/u }).click();
  await page.getByRole("menu", { name: /^(Board|View) actions$/u }).getByRole("menuitem", { name: item, exact: true }).click();
}

/** Opens a board card's "…" menu and its Move… dialog (ADR 0091: Move… is a menu item, not a button on the card). */
export async function moveCard(page: Page, key: string) {
  await page.getByRole("button", { name: `Actions for ${key}`, exact: true }).click();
  await page.getByRole("menu", { name: `Actions for ${key}` }).getByRole("menuitem", { name: "Move…", exact: true }).click();
}

/** Opens the "…" menu next to the project's name in the page header (ADR 0084, 0091) and picks an item. */
export async function projectAction(page: Page, item: string) {
  await page.locator(".view-head").getByRole("button", { name: /^Actions for project /u }).click();
  await page.getByRole("menu", { name: /^Actions for project /u }).getByRole("menuitem", { name: item, exact: true }).click();
}

/** The "View options" popover of a view's toolbar (ADR 0084), opened if it is closed. */
export async function viewOptions(page: Page) {
  const dialog = page.getByRole("dialog", { name: "View options" });
  if (!await dialog.isVisible()) await page.getByRole("button", { name: "View options" }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Adds an issue through the "+" on a status group of a project's Issues page (ADR 0084); Enter creates it and empties the
 * composer, which stays open for the next one (ADR 0206); Escape then closes it.
 */
export async function quickAdd(page: Page, title: string, group = "Backlog") {
  await page.getByRole("button", { name: `New issue in ${group}`, exact: true }).click();
  const field = page.getByRole("textbox", { name: `New issue in ${group}`, exact: true });
  await field.fill(title);
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect(field).toBeEnabled();
  await field.press("Escape");
  await expect(field).toHaveCount(0);
}

/**
 * Waits for an open issue to be drawn: until everything it shows has been read, it is one loader in its frame (ADR 0188 §6). An
 * audit before that finds the empty panel. Until then the page it is opened from may still be there. Passes at once where the
 * address names no issue.
 */
export async function issueSettled(page: Page) {
  if (new URL(page.url()).searchParams.has("issue")) await expect(page.locator(".issue-view")).toHaveCount(1);
  await expect(page.locator(".issue-body[data-settling]")).toHaveCount(0);
}

/** The key an issue row shows: a table row holds it twice, in its column and in the folded line that replaces the columns on a narrow list (ADR 0183). */
export const rowKey = (row: Locator) => row.locator("code").filter({ visible: true });

/**
 * Starts the Backlog groups of these projects' Issues pages expanded in this browser context (ADR 0084 collapses them in
 * All mode), unless the person already toggled them; for journeys that look at backlog rows.
 */
export async function openBacklogGroups(page: Page, projects: string[]) {
  await page.context().addInitScript((ids) => {
    try {
      const stored = JSON.parse(localStorage.getItem("schoty:issue-groups") ?? "{}") as Record<string, boolean>;
      for (const id of ids) stored[`status:${id}:backlog`] ??= false;
      localStorage.setItem("schoty:issue-groups", JSON.stringify(stored));
    } catch { /* about:blank has no storage */ }
  }, projects);
}

export async function post(page: Page, path: string, body: object, status = 201) {
  const response = await page.request.post("/api/v4" + path, { headers: { Origin: base }, data: body });
  expect(response.status(), path).toBe(status);
  return response;
}

/**
 * Creates a saved board over one project with no columns yet (shared with the project for `shared`) and opens it, for
 * journeys that add status columns themselves. The web client makes views with View options → Save as view (V21-9).
 */
export async function emptyBoard(page: Page, workspace: string, project: string, name: string, shared = false) {
  const response = await page.request.post(`/api/v4/workspaces/${workspace}/views`, {
    headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
    data: { name, scope: shared ? "project" : "personal", ...(shared && { scopeId: project }), query: { filter: { kind: "project", id: project } } },
  });
  expect(response.status(), await response.text()).toBe(201);
  const view = await response.json() as { id: string };
  await page.goto(`/?workspace=${workspace}&view=${view.id}`);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  return view.id;
}

/** Unfolds the navigator's "Your projects" group, which starts folded in the phone menu (P02-022). */
async function showProjects(page: Page) {
  const group = page.getByRole("button", { name: "Your projects", exact: true });
  await group.waitFor();
  if (await group.getAttribute("aria-expanded") === "false") await group.click();
}

/** Opens a project's saved view from the sidebar, where it is listed under the project's pages (V21-9). */
export async function sidebarView(page: Page, project: string, name: string) {
  await showProjects(page);
  const pages = page.getByRole("button", { name: `Pages of ${project}`, exact: true });
  if (await pages.getAttribute("aria-expanded") === "false") await pages.click();
  await page.getByRole("link", { name: `${name} in ${project}`, exact: true }).click();
}

/** Opens a project page from the navigator (ADR 0086: the project row expands its pages, it is not a link). */
export async function openProject(page: Page, project: string, tab: "Board" | "Issues" | "Epics" | "Milestones" = "Board") {
  await showProjects(page);
  const pages = page.getByRole("button", { name: `Pages of ${project}`, exact: true });
  if (await pages.getAttribute("aria-expanded") === "false") await pages.click();
  await page.getByRole("link", { name: `${tab} of ${project}`, exact: true }).click();
}

/** The project header's view switcher (ADR 0091): Issues and Board as named icon links, `current` marked as the page. */
export async function expectSwitcher(page: Page, current: "Issues" | "Board") {
  const links = page.getByRole("navigation", { name: "Project pages" }).getByRole("link");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAccessibleName("Issues");
  await expect(links.nth(1)).toHaveAccessibleName("Board");
  await expect(links.nth(current === "Issues" ? 0 : 1)).toHaveAttribute("aria-current", "page");
}

/** Moves the caret to the end of the focused editor. Cmd+End does nothing on macOS; Cmd+Down is its key. */
export const toDocumentEnd = (page: Page) => page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");

/** Every item of the list at `path` ("/workspaces/…/views"), over all pages: the suite's journeys leave more than one page of views and projects. */
export async function allPages<T>(page: Page, path: string): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const response = await page.request.get(`/api/v4${path}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    expect(response.status(), path).toBe(200);
    const found = await response.json() as { items: T[]; nextCursor?: string };
    items.push(...found.items);
    cursor = found.nextCursor;
  } while (cursor);
  return items;
}

/**
 * Picks `option` in the searchable select named `label` inside `scope` (ux/SearchSelect: a combobox button that opens a listbox
 * of the same name). It stands in for `selectOption` on what used to be a native select.
 */
export async function choose(scope: Locator | Page, label: string, option: string | RegExp) {
  const box = scope.getByRole("combobox", { name: label, exact: true });
  await box.click();
  // The popup the button controls (aria-controls), wherever the list in it is drawn.
  const popup = (("keyboard" in scope) ? scope : scope.page()).locator(`[id="${await box.getAttribute("aria-controls") ?? ""}"]`);
  await popup.getByRole("option", { name: option, exact: typeof option === "string" }).click();
}

/** The closed searchable select named `label` inside `scope`; its `data-value` is the value a native select would have. */
export const searchSelect = (scope: Locator | Page, label: string) => scope.getByRole("combobox", { name: label, exact: true });

/**
 * Runs `item` from a settings row's "…" menu (ux/Menu MoreMenu, named "More actions for <name>"): a row shows one action in view
 * and keeps the rest there, the destructive ones last (Laws of UX: Hick's law, serial position).
 */
export async function rowAction(scope: Locator | Page, name: string, item: string | RegExp) {
  const label = `More actions for ${name}`;
  await scope.getByRole("button", { name: label, exact: true }).click();
  const page = ("keyboard" in scope) ? scope : scope.page();
  await page.getByRole("menu", { name: label, exact: true }).getByRole("menuitem", { name: item, exact: typeof item === "string" }).click();
}
