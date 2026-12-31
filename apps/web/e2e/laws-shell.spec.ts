import { expect, test, type Page } from "@playwright/test";
import { accountMenu, base, login } from "./helpers.ts";

// Laws of UX, the shell: the navigator in labelled groups with the rare pages under More and whole targets (Miller's law,
// chunking, Hick's law, Fitts's law), the palette's recent commands, best match and forgiven slips (Hick's law, Postel's law),
// the search box's issue keys and recent searches (Postel's law, working memory), results that never end in a dead end (Flow,
// peak-end rule), shortcuts in context (paradox of the active user), the shell's New issue drawn tinted, never filled, which
// keeps a draft (Von Restorff, Fitts, Zeigarnik), and a first run with its steps (goal-gradient effect).
test.describe.configure({ mode: "serial", timeout: 90_000 });

const run = Date.now().toString(36).slice(-6);
type Item = { id: string; key: string };
let page: Page;
let workspace = "";
let project: Item;
let issue: Item;

async function call<T>(method: "GET" | "POST", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }) }, ...(body && { data: body }),
  });
  const text = await response.text();
  expect(response.status(), `${method} ${path}: ${text}`).toBe(status);
  return JSON.parse(text) as T;
}

const nav = () => page.getByRole("complementary", { name: "Workspace navigation" });
const open = async (query = "") => { await page.goto(`/?workspace=${workspace}${query}`); };
const palette = () => page.getByRole("combobox", { name: "Type a command or search" });
const options = () => page.getByRole("listbox", { name: "Commands" }).getByRole("option");
const field = () => page.getByRole("combobox", { name: "Search" });
const suggestions = () => page.getByRole("listbox", { name: "Suggestions" });
/** The text of the row a combobox has chosen (aria-activedescendant). */
const chosen = (box: ReturnType<typeof field>) => box.evaluate((element) => document.getElementById(element.getAttribute("aria-activedescendant") ?? "")?.textContent ?? "");

test.beforeAll(async ({ browser }) => {
  // A context of its own: what this device remembers (the More fold, recent commands and searches, a draft) starts empty.
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u }).first()).toBeAttached();
  const list = (await call<{ items: { id: string; slug: string }[] }>("GET", "/workspaces")).items;
  workspace = list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? "";
  project = await call<Item>("POST", `/workspaces/${workspace}/projects`,
    { slug: `laws-${run}`, key: `LW${run.toUpperCase()}`.slice(0, 10), name: `Laws ${run}`, visibility: "workspace" }, 201);
  issue = await call<Item>("POST", `/workspaces/${workspace}/issues`, { projectId: project.id, title: `Lawful issue ${run}` }, 201);
});
test.afterAll(async () => { await page.context().close(); });

test("the navigator is in labelled groups, keeps the rare pages under More, marks the page and has whole targets", async () => {
  await open("&page=home");
  const personal = nav().getByRole("group", { name: "Personal", exact: true });
  await expect(personal.getByRole("link")).toHaveText([/^My work/u, /^Inbox/u, /^Approvals/u, /^My issues/u]);
  await expect(personal.getByRole("link", { name: "My work" })).toHaveAttribute("aria-current", "page");
  const shared = nav().getByRole("group", { name: "Workspace", exact: true });
  await expect(shared.getByRole("link", { name: "Projects", exact: true })).toBeVisible();
  await expect(shared.getByRole("link", { name: "Agents", exact: true })).toBeVisible();

  // Dashboards and Labels wait under More, which remembers being opened.
  const more = () => nav().getByRole("button", { name: "More pages" });
  await expect(more()).toHaveAttribute("aria-expanded", "false");
  await expect(nav().getByRole("link", { name: "Dashboards", exact: true })).toHaveCount(0);
  await more().click();
  await expect(nav().getByRole("link", { name: "Dashboards", exact: true })).toBeVisible();
  await page.reload();
  await expect(more()).toHaveAttribute("aria-expanded", "true");
  await more().click();
  await expect(more()).toHaveAttribute("aria-expanded", "false");
  // On one of its pages it opens by itself, so the current page is always marked.
  await open("&page=labels");
  await expect(nav().getByRole("link", { name: "Labels", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(more()).toHaveAttribute("aria-expanded", "true");

  // The suite has made many projects by now: their list has a filter at its top, which takes any case.
  const filter = nav().getByRole("searchbox", { name: "Filter your projects" });
  await filter.fill(`  LAWS ${run} `);
  await expect(nav().getByRole("button", { name: /^Pages of /u })).toHaveCount(1);
  await expect(nav().getByRole("button", { name: `Pages of Laws ${run}`, exact: true })).toBeVisible();
  await filter.press("Escape");
  await expect(filter).toHaveValue("");
  await expect(nav().getByRole("button", { name: /^Pages of /u }).nth(1)).toBeVisible();

  // "+" and a project's "…" are 32px targets, not 24px drawings, at least 8px from the toggle beside them. New project is that "+"
  // alone: New issue has no caret with a menu of one item (Occam's razor).
  const plus = nav().getByRole("link", { name: "New project" });
  for (const target of [plus, nav().getByRole("button", { name: `Actions for project Laws ${run}` })]) {
    const box = await target.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(32);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(32);
  }
  const toggle = await nav().getByRole("button", { name: "Your projects" }).boundingBox();
  expect(((await plus.boundingBox())?.x ?? 0) - ((toggle?.x ?? 0) + (toggle?.width ?? 0))).toBeGreaterThanOrEqual(7.5);
  await expect(nav().getByRole("button", { name: "More create actions" })).toHaveCount(0);
});

test("the palette sets the best match apart, forgives a slip and an issue key's form, and lists recent commands first", async () => {
  await open("&page=home");
  // The shell listens for the key once it is drawn: a key pressed while the page still loads went nowhere, and the palette never came.
  await expect(page.getByRole("heading", { level: 1, name: "My work" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await palette().fill("inbx");
  const best = page.getByRole("listbox", { name: "Commands" }).getByRole("group", { name: "Best match" }).getByRole("option");
  await expect(best).toHaveText(["Inbox"]);
  expect(await chosen(palette())).toBe("Inbox");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();

  // Opened again with nothing typed, what was run last comes first.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("listbox", { name: "Commands" }).getByRole("group", { name: "Recent" }).getByRole("option").first()).toHaveText("Inbox");
  // A key in lower case with a space for its dash names the issue.
  await palette().fill(issue.key.toLowerCase().replace("-", " "));
  await expect(options().first()).toHaveText(`Open ${issue.key}`);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]issue=${issue.key}(&|$)`, "u"));
  await expect(page.locator(".issue-view")).toContainText(`Lawful issue ${run}`);
});

test("the search box opens an issue key typed any way, and offers the last searches again", async () => {
  await open("&page=home");
  await field().fill(`#${issue.key.toLowerCase()}`);
  const first = suggestions().getByRole("option").first();
  await expect(first).toContainText(`Open ${issue.key}`);
  // It is the recommended row: chosen before any arrow key, so Enter opens it.
  expect(await chosen(field())).toContain(issue.key);
  await field().press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]issue=${issue.key}(&|$)`, "u"));

  await open("&page=home");
  await field().fill(`Lawful ${run}`);
  await field().press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: `Results for “Lawful ${run}”` })).toBeVisible();
  await field().fill("");
  const recent = suggestions().getByRole("group", { name: "Recent searches" });
  await expect(recent.getByRole("option").first()).toHaveText(`Lawful ${run}`);
  await recent.getByRole("option", { name: "Clear recent searches" }).click();
  await expect(suggestions().getByRole("option")).toHaveCount(0);
});

test("a search that finds nothing, or is too long, still has a way on", async () => {
  await open(`&q=${encodeURIComponent(`nothing at all ${run}`)}`);
  await expect(page.getByText(/^Nothing matches\. Search looks at issue keys and numbers/u)).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Browse all issues" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "All issues" })).toBeVisible();

  await open(`&q=${"a".repeat(205)}`);
  await expect(page.getByText("This search is too long: use at most 200 characters.")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Search the first 200 characters" }).click();
  await expect(page.getByRole("heading", { level: 2, name: /^Results for “a{200}”$/u })).toBeVisible();
});

test("Fitts: the search field's clear button is a whole target, and Escape clears the field too", async () => {
  await open("&page=home");
  await field().fill(`clear me ${run}`);
  const clear = page.getByRole("search").getByRole("button", { name: "Clear search", exact: true });
  const box = await clear.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(32);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(32);
  await clear.click();
  await expect(field()).toHaveValue("");
  await expect(field()).toBeFocused();
  await expect(clear).toHaveCount(0);
  await page.keyboard.type(`again ${run}`);
  // The first Escape closes the suggestions, the next one clears the field.
  await page.keyboard.press("Escape");
  await expect(field()).toHaveValue(`again ${run}`);
  await page.keyboard.press("Escape");
  await expect(field()).toHaveValue("");
});

test("shortcuts are learnt in context: / goes to search, and the account menu lists every key", async () => {
  await open("&page=home");
  await page.getByRole("heading", { level: 1, name: "My work" }).click();
  await page.keyboard.press("/");
  await expect(field()).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { level: 1, name: "My work" }).click();
  await (await accountMenu(page)).getByRole("menuitem", { name: /^Keyboard shortcuts/u }).click();
  const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(list.getByRole("row", { name: /^Search \//u })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeFocused();
});

test("New issue is the shell's tinted create button, not a fill: in the top bar while the navigator is hidden, and it marks a kept draft", async () => {
  await open(`&project=${project.id}&tab=milestones`);
  const toggle = page.getByRole("button", { name: "Sidebar", exact: true });
  const topBar = page.getByRole("banner");
  await expect(topBar.getByRole("button", { name: "New issue", exact: true })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const button = topBar.getByRole("button", { name: "New issue", exact: true });
  await expect(button).toBeVisible();
  await expect(button).toHaveClass(/\btinted\b/u);
  await button.click();
  const create = page.getByRole("dialog", { name: /^New issue/u });
  await create.getByLabel("Title").fill(`Kept draft ${run}`);
  await create.getByRole("button", { name: "Close" }).click();
  await expect(create).toHaveCount(0);
  await expect(button).toHaveAccessibleDescription(/draft is kept/u);
  await expect(button).toBeFocused();

  // Back in the navigator, the same mark is on its New issue; the top bar has none.
  await toggle.click();
  await expect(topBar.getByRole("button", { name: "New issue", exact: true })).toHaveCount(0);
  await expect(nav().getByRole("button", { name: "New issue", exact: true })).toHaveAccessibleDescription(/draft is kept/u);
  // The draft is not left behind for later journeys in this context.
  await nav().getByRole("button", { name: "New issue", exact: true }).click();
  await create.getByLabel("Title").fill("");
  await create.getByRole("button", { name: "Close" }).click();
  await expect(nav().getByRole("button", { name: "New issue", exact: true })).not.toHaveAttribute("data-draft");
});

/**
 * The filled buttons a person sees on the page now, outside open dialogs and popups: buttons (and links drawn as buttons) whose
 * background is the accent fill of a `.primary` button. A pressed toggle (a chosen day, a picked choice) is a state, not an
 * action, so it does not count; neither does the toast.
 */
const filledButtons = () => page.evaluate(() => {
  const probe = Object.assign(document.createElement("button"), { className: "primary", textContent: "probe" });
  probe.style.position = "fixed"; probe.style.insetInlineStart = "-9999px";
  document.body.append(probe);
  const fill = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return [...document.querySelectorAll<HTMLElement>("button, a.button, [role='button']")].filter((element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && !element.closest("dialog[open], :popover-open, #toast, [aria-hidden='true']")
    && !element.matches("[aria-pressed='true'], [aria-checked='true'], [role='switch']")
    && getComputedStyle(element).backgroundColor === fill).map((element) => element.textContent.trim() || element.getAttribute("aria-label") || element.className);
});

test("Von Restorff: every main page shows at most one filled button outside its dialogs", async () => {
  const pages: [string, string][] = [
    ["board", `/?workspace=${workspace}&project=${project.id}`],
    ["issues", `/?workspace=${workspace}&project=${project.id}&tab=issues`],
    ["issue view", `/?workspace=${workspace}&project=${project.id}&issue=${issue.key}`],
    ["My work", `/?workspace=${workspace}&page=home`],
    ["Inbox", `/?workspace=${workspace}&page=inbox`],
    ["Approvals", `/?workspace=${workspace}&page=approvals`],
    ["Agents", `/?workspace=${workspace}&page=agents`],
    ["Dashboards", `/?workspace=${workspace}&page=dashboards`],
    ["Settings › Members", `/?workspace=${workspace}&settings=members`],
    ["Settings › a project", `/?workspace=${workspace}&settings=projects&item=${project.id}`],
    ["Account", "/account"],
  ];
  for (const [name, address] of pages) {
    await page.goto(address);
    await expect(page.locator("#main-content").first(), name).toBeVisible();
    if (name !== "issue view") await expect(page.locator("#main-content :is(h1, h2)").first(), name).toBeVisible();
    // Drawn, not waiting: no outline of what comes is left on the page.
    await expect(page.locator(".skeleton-line:visible, .load-outline:visible"), name).toHaveCount(0);
    if (name === "issue view") await expect(page.locator(".issue-view .title-input")).toBeVisible();
    const found = await filledButtons();
    expect.soft(found.length, `${name} has at most one filled button, found: ${found.join(", ")}`).toBeLessThanOrEqual(1);
  }
});

test("an empty workspace shows the way to a first issue, the step done counted", async () => {
  const empty = await call<{ id: string }>("POST", "/workspaces", { name: `Laws empty ${run}`, slug: `laws-empty-${run}` }, 201);
  await page.goto(`/?workspace=${empty.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
  const steps = page.getByRole("main").getByRole("group", { name: "Getting started" });
  await expect(steps).toContainText("Step 2 of 3");
  await expect(steps.locator('[aria-current="step"]')).toContainText("Create a project");
  await page.getByRole("main").getByRole("link", { name: "Create a project" }).click();
  await expect(page.getByRole("button", { name: "Create project" })).toBeVisible();
});
