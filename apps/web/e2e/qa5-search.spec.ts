import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent search: the top bar's suggestions (P03-001, P03-002, P03-003, P03-006), the
// results page (P03-004, P03-005, P03-007), the command palette (P03-008 to P03-012, P03-014, P03-015, P03-023), the
// single-key shortcuts (P03-016, P03-017, P03-018) and paging through dates (P03-022).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const word = `kestrel${run}`;

type Item = { id: string; key: string };
let page: Page;
let workspace = "";
let project = "";
let me: { id: string; displayName: string };

async function call<T>(method: "GET" | "POST", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }) }, ...(body && { data: body }),
  });
  const text = await response.text();
  expect(response.status(), `${method} ${path}: ${text}`).toBe(status);
  return JSON.parse(text) as T;
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>("GET", "/workspaces")).items;
  workspace = list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? "";
  me = await call("GET", "/me");
  const made = ["a", "b"].map((suffix) => call<Item>("POST", `/workspaces/${workspace}/projects`,
    { slug: `f5${suffix}-${run}`, key: `F${suffix.toUpperCase()}${run.toUpperCase()}`.slice(0, 10), name: `Finder ${suffix} ${run}`, visibility: "private" }, 201));
  const [first, second] = await Promise.all(made);
  project = first?.id ?? "";
  for (const at of [first, second]) await call("POST", `/workspaces/${workspace}/labels`, { projectId: at?.id, name: `${word}-label` }, 201);
  await call("POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `First ${word}`, assigneeIds: [me.id], description: { schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "Reported by " }, { type: "mention", attrs: { id: me.id, label: me.displayName } }, { type: "text", text: `, about ${word}.` }] }] } }, 201);
  await call("POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Second ${word}` }, 201);
});
test.afterAll(async () => { await page.context().close(); });

const home = async () => { await page.goto(`/?workspace=${workspace}&page=home`); await expect(page.getByRole("heading", { level: 1, name: "My work" })).toBeVisible(); };
const field = () => page.getByRole("combobox", { name: "Search" });
const suggestions = () => page.getByRole("listbox", { name: "Suggestions" });
const palette = () => page.getByRole("combobox", { name: "Type a command or search" });
const active = (box: ReturnType<typeof field>) => box.evaluate((element) => document.getElementById(element.getAttribute("aria-activedescendant") ?? "")?.textContent ?? "");
/** A key as another keyboard layout or an input method sends it. */
const key = (init: { key: string; code?: string; ctrlKey?: boolean; shiftKey?: boolean; isComposing?: boolean }) => page.evaluate((value) => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...value }));
}, init);

test("P03-001, P03-002: suggestions come back after a pick and are driven by the keyboard", async () => {
  await home();
  await field().fill(`Finder a ${run}`);
  await suggestions().getByRole("option", { name: /^Project/u }).first().click();
  await expect(page).toHaveURL(new RegExp(`project=${project}`, "u"));
  // Focus never left the field; typing lists again.
  await field().press("ControlOrMeta+a");
  await page.keyboard.type(`First ${word}`);
  await expect(suggestions().getByRole("option", { name: new RegExp(`First ${word}`, "u") })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  expect(await active(field())).toContain(`First ${word}`);
  expect((await new AxeBuilder({ page }).include(".search").analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(suggestions()).toHaveCount(0);
  await expect(field()).toHaveValue(`First ${word}`);
  await page.keyboard.press("ArrowDown");
  await expect(suggestions()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: new RegExp(`First ${word}$`, "u") })).toBeVisible();
});

test("P03-003, P03-006: a label and a person lead to their issues, labels name their project, a failed search says so", async () => {
  await home();
  await field().fill(`${word}-label`);
  await expect(suggestions().getByRole("option", { name: new RegExp(`Finder b ${run}`, "u") })).toBeVisible();
  await suggestions().getByRole("option", { name: new RegExp(`Finder a ${run}`, "u") }).click();
  await expect(page.getByRole("button", { name: `Label: ${word}-label`, exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`project=${project}`, "u"));
  await field().fill(me.displayName);
  await suggestions().getByRole("option", { name: new RegExp(`^Person ${me.displayName}`, "u") }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "All issues" })).toBeVisible();
  // Searching for oneself is "Me", and so is a filter that names the reader.
  expect(new URL(page.url()).searchParams.get("filter")).toBe('{"kind":"assigned-to-me"}');
  await expect(page.getByRole("button", { name: "Assignee: Me", exact: true })).toBeVisible();
  await page.goto(`${page.url().replace(/&filter=.*$/u, "")}&filter=${encodeURIComponent(JSON.stringify({ kind: "assignee", id: me.id }))}`);
  await expect(page.getByRole("button", { name: "Assignee: Me", exact: true })).toBeVisible();

  await page.route("**/search?**", (route) => route.fulfill({ status: 500, contentType: "application/problem+json", body: '{"title":"Internal error","status":500}' }));
  await field().fill("broken");
  await expect(page.getByRole("search").getByText(/^Search failed: /u)).toBeVisible();
  await page.unroute("**/search?**");
});

test("P03-004, P03-005, P03-007: the results page counts, places and marks what it found, and says why it cannot search", async () => {
  await home();
  await page.keyboard.press("ControlOrMeta+k");
  await palette().fill(word);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Search", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: `Results for “${word}”` })).toBeVisible();
  await expect(field()).toHaveValue(word);
  await expect(page.getByText("4 results", { exact: true })).toBeVisible();
  const row = page.getByRole("region", { name: "Issues" }).getByRole("listitem").filter({ hasText: `First ${word}` });
  await expect(row).toContainText("Backlog");
  await expect(row).toContainText(`Finder a ${run}`);
  await expect(row).toContainText(`Reported by @${me.displayName}, about ${word}.`);
  await expect(row.locator("mark").first()).toHaveText(word);
  expect((await new AxeBuilder({ page }).include("#main-content").analyze()).violations).toEqual([]);
  await page.goto(`/?workspace=${workspace}&q=%20%20`);
  await expect(page.getByText("Type what to look for in the search field.")).toBeVisible();
  await page.goto(`/?workspace=${workspace}&q=${"a".repeat(201)}`);
  await expect(page.getByText("This search is too long: use at most 200 characters.")).toBeVisible();
});

test("ADR 0196: a key typed in the palette opens that issue, and nothing is asked while typing", async () => {
  const [first] = (await call<{ items: Item[] }>("POST", `/workspaces/${workspace}/issues/query?limit=50`, { filter: { kind: "project", id: project } })).items;
  const number = first?.key.split("-").at(-1) ?? "";
  const options = () => page.getByRole("listbox", { name: "Commands" }).getByRole("option");
  await home();
  await page.keyboard.press("ControlOrMeta+k");
  // Live updates and the page's own requests settle first; then only typing could ask something.
  await page.waitForLoadState("networkidle");
  const asked: string[] = [];
  const listen = (request: { url: () => string }) => { if (request.url().includes("/api/")) asked.push(request.url()); };
  page.on("request", listen);
  await palette().pressSequentially(first?.key.toLowerCase() ?? "");
  // First, before any command the words find too; the search stays last.
  await expect(options().first()).toHaveText(`Open ${first?.key ?? ""}`);
  await expect(options().last()).toHaveText(`Search for “${first?.key.toLowerCase() ?? ""}”`);
  expect(await active(palette())).toBe(`Open ${first?.key ?? ""}`);
  page.off("request", listen);
  expect(asked).toEqual([]);
  // A project nobody here knows is only a search; a number says nothing while no project is open.
  for (const text of ["NOSUCHKEY-1", number]) {
    await palette().fill(text);
    await expect(options().filter({ hasText: /^Open /u })).toHaveCount(0);
    await expect(options().last()).toHaveText(`Search for “${text}”`);
  }
  await palette().fill(first?.key ?? "");
  await palette().press("Enter");
  await expect(palette()).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`[?&]issue=${first?.key ?? ""}(&|$)`, "u"));
  await expect(page.locator(".issue-view")).toContainText(word);

  // Inside a project its number is enough. An issue that does not exist says so where it would be.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await expect(page.locator(".view-head").getByRole("button", { name: "New issue" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await palette().fill(number);
  await expect(options().filter({ hasText: `Open ${first?.key ?? ""}` })).toHaveCount(1);
  await palette().fill(first?.key.replace(/\d+$/u, "99999") ?? "");
  await palette().press("Enter");
  await expect(page.getByRole("heading", { name: "Issue not available" })).toBeVisible();
});

test("P03-008 to P03-012, P03-014: the palette ranks, scrolls, ignores composition and stays out of dialogs", async () => {
  await home();
  const toggle = page.getByRole("button", { name: "Sidebar" });
  await toggle.focus();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette()).toBeFocused();
  for (let at = 0; at < 14; at++) await page.keyboard.press("ArrowDown");
  const clipped = () => page.getByRole("listbox", { name: "Commands" }).evaluate((list) => {
    const box = list.getBoundingClientRect();
    const option = list.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    return !option || option.top < box.top - 1 || option.bottom > box.bottom + 1;
  });
  expect(await clipped()).toBe(false);
  await palette().fill("sign");
  expect(await active(palette())).toBe("Sign out");
  await palette().fill("go to settings");
  expect(await active(palette())).toContain("Go to Settings");
  await palette().fill("inbox");
  await key({ key: "Enter", isComposing: true });
  await expect(palette()).toBeVisible();
  // Pressed again it stays one palette, and closing goes back to what opened it.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();

  // Over New issue the key does nothing, except in the editor, where it links the selected text (P03-011, P03-023).
  await page.getByRole("button", { name: /^New issue/u }).first().click();
  const create = page.getByRole("dialog", { name: /^New issue/u });
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  const text = create.getByRole("textbox", { name: "Description" });
  await text.click();
  await page.keyboard.type("linked");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(create.getByRole("textbox", { name: "Link address" })).toBeFocused();
  await page.keyboard.type("example.test");
  // The formatting bar comes back without ever moving what is under the text; it used to push it down until it had its place.
  await create.evaluate((dialog) => {
    const chips = dialog.querySelector(".prop-value");
    const tops = new Set<number>();
    const step = () => { tops.add(Math.round(chips?.getBoundingClientRect().top ?? 0)); (dialog as HTMLElement).dataset["tops"] = String(tops.size); requestAnimationFrame(step); };
    step();
  });
  await page.keyboard.press("Enter");
  await expect(text.getByRole("link", { name: "linked" })).toHaveAttribute("href", "https://example.test");

  await expect(page.locator(".format-menu")).toHaveCSS("position", "absolute");
  await expect(create).toHaveAttribute("data-tops", "1");

  // Page Down passes through February without losing the 30th (P03-022).
  await create.getByRole("button", { name: /^Due date/u }).click();
  await page.locator(".due-input").fill("2027-01-30");
  const day = (value: string) => page.locator(`[data-day="${value}"]:not(.other-month)`);
  await day("2027-01-30").focus();
  await page.keyboard.press("PageDown");
  await expect(day("2027-02-28")).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(day("2027-03-30")).toBeFocused();
});

test("P03-016, P03-017, P03-018: capitals and non-Latin layouts work, and the list covers boards, issues and the editor", async () => {
  await home();
  await page.keyboard.press("Shift+G");
  await page.keyboard.press("Shift+I");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await key({ key: "л", code: "KeyK", ctrlKey: true });
  await expect(palette()).toBeVisible();
  await page.keyboard.press("Escape");
  await key({ key: "?", code: "Slash", shiftKey: true });
  const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  for (const name of ["Anywhere", "On a board or list", "In an issue", "In the text editor"]) await expect(list.getByRole("rowheader", { name, exact: true })).toBeAttached();
  await page.keyboard.press("Escape");
  // Only the list scrolls on a phone held sideways, in the palette and the shortcut list (P03-015).
  await page.setViewportSize({ width: 844, height: 390 });
  const fits = () => page.locator("dialog[open]").evaluate((dialog) => dialog.scrollHeight <= dialog.clientHeight);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette()).toBeVisible();
  expect(await fits()).toBe(true);
  await page.keyboard.press("Escape");
  await key({ key: "?", code: "Slash", shiftKey: true });
  await expect(list).toBeVisible();
  expect(await fits()).toBe(true);
});
