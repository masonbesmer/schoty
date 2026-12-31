import { expect, test, type Page } from "@playwright/test";
import { allPages, base, login, moveCard, viewAction, viewOptions } from "./helpers.ts";

// QA run f275947 (2026-12-22): the board (P06-001, 002, 005, 006, 010, 011, 012, 013, 017, 019), the issue list and bulk edit
// (P07-001 to P07-006, 010, 018, 021, P15-002) and the schedule and epic pages (P09-004, 005, 009, 016, P10-001, 006). The tests
// named "Review" are findings of the review of its fixes.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const project = `Lanes ${run}`;
type Issue = { id: string; key: string; version: number; title: string; status: string };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH" | "PUT", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

let ws = "";
let id = "";
let board = "";
const cards: Issue[] = [];
const at = (version: number) => ({ "If-Match": `"${String(version)}"` });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
async function make(page: Page, title: string, extra: object = {}, status?: string) {
  const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: id, title, ...extra });
  return status ? call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: status }, at(made.version)) : made;
}
const go = (page: Page, query: string) => page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&project=${id}&${query}`);
const card = (page: Page, issue: Issue | undefined) => page.locator(`.board [data-issue="${issue?.id ?? ""}"]`);
const row = (page: Page, issue: Issue | undefined) => page.locator(`.issue-list [data-issue="${issue?.id ?? ""}"]`);
const lane = (page: Page, name: string) => page.locator(".board .column").filter({ has: page.getByRole("heading", { name: new RegExp(`^${name}`, "u") }) });
const inLane = (page: Page, name: string) => lane(page, name).locator("li[data-issue]").evaluateAll((all) => all.map((item) => (item as HTMLElement).dataset.issue));
/** The board's stored order of a column, whatever sort the page shows. */
async function stored(page: Page, name: string) {
  const { columns } = await call<{ columns: { id: string; name: string }[] }>(page, "GET", `${ws}/views/${board}/columns`);
  const column = columns.find((item) => item.name === name)?.id ?? "";
  return (await call<{ items: Issue[] }>(page, "GET", `${ws}/views/${board}/cards?column=${column}`)).items.map((item) => item.id);
}
const said = (page: Page, words: string | RegExp) => expect(page.locator("[aria-live]").filter({ hasText: words }).first()).toBeAttached();
const box = async (locator: ReturnType<Page["locator"]>) => {
  const value = await locator.boundingBox();
  if (!value) throw new Error("not drawn");
  return value;
};

/**
 * Drags with a real pointer: press, move in steps, and `drop` at a point given as a share of the target's height, or as near
 * to it as the window shows: every lane is as tall as the tallest one (ADR 0190), so most of a lane can be below the fold.
 */
async function drag(page: Page, from: ReturnType<Page["locator"]>, to: ReturnType<Page["locator"]>, share: number, before?: () => Promise<void>) {
  const a = await box(from);
  const b = await box(to);
  const y = Math.min(b.y + b.height * share, (page.viewportSize()?.height ?? 900) - 40);
  await page.mouse.move(a.x + a.width / 2, a.y + 40);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + 48, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, y, { steps: 8 });
  if (before) {
    await before();
    // A held pointer is never quite still, and the browser asks where it is before it lets a card drop.
    await page.mouse.move(b.x + b.width / 2 + 4, y, { steps: 4 });
  }
  // One move at a time: the board says so while the last one is being saved.
  await expect(page.locator(".board")).toHaveAttribute("aria-busy", "false");
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (id) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? ""}`;
  id = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `lanes-${run}`, key: `L${run.toUpperCase()}`, name: project, visibility: "private" })).id;
  board = (await allPages<{ id: string; scopeId?: string; projectDefault?: boolean }>(page, `${ws}/views`))
    .find((item) => item.scopeId === id && item.projectDefault)?.id ?? "";
  for (const [title, priority] of [["Alpha", "low"], ["Bravo", "high"], ["Charlie", "medium"], ["Delta", "high"]] as const) {
    cards.push(await make(page, `${title} ${run}`, { priority }, "todo"));
  }
});

test("P06-012: a drag shows where the card will land, and it lands there", async ({ page }) => {
  await go(page, "tab=board");
  const [a, b, , d] = cards;
  await expect(card(page, d)).toBeVisible();
  const first = await inLane(page, "To do");
  expect(first).toHaveLength(4);
  const last = page.locator(`.board [data-issue="${first[3] ?? ""}"]`);
  const top = page.locator(`.board [data-issue="${first[0] ?? ""}"]`);
  await drag(page, last, top, .25, async () => {
    await expect(last).toHaveClass(/dragging/u);
    await expect(top).toHaveClass(/drop-before/u);
  });
  await expect.poll(() => inLane(page, "To do")).toEqual([first[3], first[0], first[1], first[2]]);
  await expect(page.locator(".board .dragging, .board .drop")).toHaveCount(0);
  // Below the middle of a card it goes after it; into another lane it takes the status.
  await drag(page, card(page, a), lane(page, "In progress"), .5);
  await expect.poll(() => inLane(page, "In progress")).toEqual([a?.id]);
  await said(page, `Moved ${a?.key ?? ""} to In progress.`);
  await drag(page, card(page, b), card(page, a), .9);
  await expect.poll(() => inLane(page, "In progress")).toEqual([a?.id, b?.id]);
  await drag(page, card(page, a), lane(page, "To do"), .9);
  // The other card moves up once this one has left: it is picked up where it is then.
  await expect.poll(() => inLane(page, "In progress")).toEqual([b?.id]);
  await expect(page.locator(".board")).toHaveAttribute("aria-busy", "false");
  await drag(page, card(page, b), lane(page, "To do"), .9);
  await expect.poll(async () => (await inLane(page, "To do")).length).toBe(4);
  // A move stands in its new place at once (Doherty threshold), before it is saved: the next tests start from the saved board.
  await expect(page.locator(".board")).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await call<Issue>(page, "GET", `${ws}/issues/${b?.id ?? ""}`)).status).toBe("todo");
});

test("P06-001: dragging within a column of a sorted or filtered board changes nothing", async ({ page }) => {
  const order = await stored(page, "To do");
  const sent: string[] = [];
  page.on("request", (request) => { if (/\/(?:reorder|move-card)$/u.test(request.url())) sent.push(request.url()); });
  for (const query of ["sort=priority", `filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`]) {
    await go(page, `tab=board&${query}`);
    await expect(page.getByText(/^(?:Sorted|Filtered): /u)).toBeVisible();
    const cardsIn = lane(page, "To do").locator("li[data-issue]");
    await expect(cardsIn.nth(1)).toBeVisible();
    await drag(page, cardsIn.nth(0), cardsIn.nth(1), .8, async () => { await expect(page.locator(".board .column.drop")).toHaveCount(0); });
    // The keyboard says why the order is fixed.
    await cardsIn.nth(0).locator(".card-link").press("Alt+ArrowDown");
    await said(page, "Cards can’t be reordered while the board is sorted or filtered.");
  }
  expect(sent).toEqual([]);
  expect(await stored(page, "To do")).toEqual(order);
});

test("P06-002, P06-019: Alt+arrow keeps focus on the card, sorted and filtered too, and an edge says so", async ({ page }) => {
  const [, b] = cards;
  const link = card(page, b).locator(".card-link");
  for (const query of ["", "&sort=title", `&filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`]) {
    await go(page, `tab=board${query}`);
    await link.press("Alt+ArrowRight");
    await expect.poll(() => inLane(page, "In progress")).toEqual([b?.id]);
    await said(page, `Moved ${b?.key ?? ""} to In progress.`);
    // Watched for longer than the refetch takes: the old copy took the focus with it when it went.
    for (let look = 0; look < 6; look++) { await page.waitForTimeout(250); await expect(link).toBeFocused(); }
    await link.press("Alt+ArrowLeft");
    await expect.poll(() => inLane(page, "In progress")).toEqual([]);
    await expect(link).toBeFocused();
    await expect(page.locator(".board")).toHaveAttribute("aria-busy", "false");
    await link.press("Alt+ArrowLeft");
    await said(page, `${b?.key ?? ""} is already in the first column.`);
  }
});

test("P06-005, P06-010: Move… opens on the card's own place, and open blockers are named", async ({ page }) => {
  await go(page, "tab=board");
  const order = await stored(page, "To do");
  const second = cards.find((item) => item.id === order[1]);
  await card(page, second).hover();
  await moveCard(page, second?.key ?? "");
  const dialog = page.getByRole("dialog", { name: `Move ${second?.key ?? ""}` });
  await expect(dialog.getByRole("combobox", { name: "Column" })).toBeFocused();
  // Its place is after the card above it, named by key and title (Laws of UX: working memory).
  const first = cards.find((item) => item.id === order[0]);
  await expect(dialog.getByRole("combobox", { name: "Position" })).toHaveText(`After ${first?.key ?? ""} ${first?.title ?? ""}`);
  await dialog.getByRole("button", { name: "Move card" }).click();
  await said(page, `${second?.key ?? ""} stays where it is.`);
  expect(await stored(page, "To do")).toEqual(order);

  const blocked = await make(page, `Blocked ${run}`, {}, "todo");
  const done = await make(page, `Done blocker ${run}`, {}, "done");
  for (const other of [cards[0], done]) {
    const now = await call<Issue>(page, "GET", `${ws}/issues/${blocked.id}`);
    await call(page, "POST", `${ws}/issues/${blocked.id}/relations`, { kind: "blocked-by", issueId: other?.id }, at(now.version));
  }
  await go(page, "tab=board");
  await card(page, blocked).locator(".card-link").press("Alt+ArrowRight");
  const warning = page.getByRole("dialog", { name: "Open blockers" });
  await expect(warning.getByRole("list", { name: "Open blockers" }).getByRole("listitem")).toHaveText([new RegExp(`${cards[0]?.key ?? ""} Alpha`, "u")]);
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(card(page, blocked).locator(".card-link")).toBeFocused();
});

test("P06-011, P06-013: card properties switch at once, two in a row, and can hide the milestone", async ({ page }) => {
  await call(page, "POST", `${ws}/projects/${id}/milestones`, { name: `Sprint ${run}` });
  await go(page, "tab=board");
  const [a] = cards;
  await card(page, a).hover();
  await expect(card(page, a).getByRole("button", { name: /^Milestone/u })).toBeVisible();
  let hold = () => { /* set below */ };
  const held = new Promise<void>((resolve) => { hold = resolve; });
  await page.route(`**/views/${board}`, async (route) => { if (route.request().method() === "PUT") await held; await route.continue(); });
  await page.getByRole("button", { name: "Card properties" }).click();
  const milestone = page.getByRole("switch", { name: "Milestone" });
  const labels = page.getByRole("switch", { name: "Labels" });
  await milestone.uncheck();
  await labels.uncheck();
  await expect(milestone).not.toBeChecked();
  hold();
  await expect.poll(async () => (await call<{ display: { cardFields?: string[] } }>(page, "GET", `${ws}/views/${board}`)).display.cardFields)
    .toEqual(["type", "status", "priority", "assignees", "dates", "children", "blocked"]);
  await expect(milestone).not.toBeChecked();
  await expect(card(page, a).getByRole("button", { name: /^Milestone/u })).toHaveCount(0);
  await page.getByRole("button", { name: "Restore defaults" }).click();
  await expect(milestone).toBeChecked();
});

test("P07-001: titles keep their room with every date column shown, from 1101 to 626px", async ({ page }) => {
  await go(page, "tab=issues&columns=key,title,type,status,priority,labels,start-date,due-date,updated-at,assignees");
  await expect(row(page, cards[0])).toBeVisible();
  for (const width of [1101, 890, 721, 651, 626]) {
    await page.setViewportSize({ width, height: 890 });
    const main = await box(row(page, cards[0]).locator(".row-main"));
    expect(main.width, `${String(width)}px`).toBeGreaterThan(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});

test("P07-003, P07-004: a bulk result shows where the reader is, focus goes to a changed row, and the bar never outlives its issues", async ({ page }) => {
  const many: Issue[] = [];
  for (let n = 0; n < 24; n++) many.push(await make(page, `Row ${String(n).padStart(2, "0")} ${run}`, {}, "active"));
  await go(page, "tab=issues");
  const picked = many.slice(-2);
  for (const item of picked) await row(page, item).getByRole("checkbox").check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await expect(bar).toContainText("2 selected");
  await bar.getByLabel("Set priority").selectOption("high");
  await bar.getByRole("button", { name: "Apply to 2 issues" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator("#toast")).toBeInViewport();
  await expect(page.locator("#toast")).toHaveText("Updated 2 of 2. Applied: Priority: High.");
  await expect(page.locator(".issue-list [data-issue]:has(a:focus)")).toHaveCount(1);
  expect(picked.map((item) => item.id)).toContain(await page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-issue]")?.dataset.issue));
  await expect(page.locator(".issue-list a:focus")).toBeInViewport();
  // The Backlog mode does not have them: the bar goes with them.
  for (const item of picked) await row(page, item).getByRole("checkbox").check();
  await page.locator(".mode-switch").getByText("Backlog", { exact: true }).click();
  await expect(page).toHaveURL(/mode=backlog/u);
  await expect(bar).toHaveCount(0);
});

test("P07-006: Select all takes only the issues on the page, and a folded group opens when it is picked", async ({ page }) => {
  await go(page, "tab=issues");
  await row(page, cards[0]).getByRole("checkbox").check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await bar.getByRole("button", { name: "Select all shown issues" }).click();
  const rows = await page.locator(".issue-list .issue-row[data-issue]").count();
  await expect(bar).toContainText(`${String(rows)} selected`);
  await expect(bar).not.toContainText("collapsed");
  await bar.getByRole("button", { name: "Clear selection" }).click();
  const done = page.getByRole("region", { name: "Done", exact: true });
  await expect(done.getByRole("button", { name: /^Done/u })).toHaveAttribute("aria-expanded", "false");
  await done.getByRole("checkbox", { name: "Select all in Done" }).check();
  await expect(done.getByRole("button", { name: /^Done/u })).toHaveAttribute("aria-expanded", "true");
  await done.getByRole("button", { name: /^Done/u }).click();
  await expect(bar).toContainText("in collapsed groups");
});

test("P07-018, P07-021: overdue rows say so; the trash links to its issues with the day they went in", async ({ page }) => {
  const late = await make(page, `Late ${run}`, { dueDate: day(-3) }, "todo");
  const gone = await make(page, `Gone ${run}`);
  await call(page, "POST", `${ws}/issues/bulk`, { items: [{ id: gone.id, version: gone.version }], atomic: false, changes: { trash: true } });
  await go(page, "tab=issues");
  await expect(row(page, late).locator(".row-due.overdue").filter({ visible: true })).toContainText("Overdue, due:");
  await go(page, "trash=1");
  const item = page.locator(".trash-row").filter({ hasText: gone.key });
  await expect(item).toContainText("Trashed");
  await expect(page.getByRole("link", { name: `Issues of ${project}`, exact: true })).not.toHaveAttribute("aria-current", "page");
  await item.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`issue=${gone.key}`, "u"));
});

test("P10-006, P10-001: an epic's page reads like its row; milestone actions line up", async ({ page }) => {
  const epic = await make(page, `Epic ${run}`, { type: "epic", dueDate: day(-2) }, "active");
  await make(page, `Child ${run}`, { parentId: epic.id }, "done");
  await go(page, `tab=epics&item=${epic.id}`);
  const section = page.getByRole("region", { name: `${epic.key} Epic ${run}`, exact: true });
  await expect(section.locator(".epic-head")).toContainText("Overdue, due");
  await expect(section.locator(".epic-head .epic-percent")).toHaveText("100%");
  await section.getByRole("button", { name: "New sub-issue" }).click();
  await expect(page.getByRole("dialog", { name: `New sub-issue of ${epic.key}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await section.getByRole("link", { name: "All epics" }).click();
  await expect(page).not.toHaveURL(/item=/u);

  const closing = await call<{ id: string; version: number }>(page, "POST", `${ws}/projects/${id}/milestones`, { name: `Old ${run}` });
  await call(page, "PUT", `${ws}/projects/${id}/milestones/${closing.id}`, { name: `Old ${run}`, state: "closed" }, at(closing.version));
  await go(page, "tab=milestones");
  const notes = page.getByRole("button", { name: /^Release notes/u });
  await expect(notes).toHaveCount(2);
  for (const width of [1440, 1100, 820]) {
    await page.setViewportSize({ width, height: 900 });
    const [open, closed] = [await box(notes.nth(0)), await box(notes.nth(1))];
    expect(Math.abs(open.x - closed.x), `${String(width)}px`).toBeLessThan(1);
    // Edit and Delete are in the row's "…", at its end (Laws of UX: Hick's law).
    const remove = await box(page.getByRole("button", { name: `More actions for Sprint ${run}` }));
    expect(Math.abs(remove.y - open.y), `${String(width)}px`).toBeLessThan(2);
  }
});

test("P09-009, P09-016: a saved rule reads in words; an empty date chip says what is missing", async ({ page }) => {
  await go(page, "tab=board");
  await expect(page.getByRole("list", { name: "Saved in this view" })).toHaveText("Status is not Backlog");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("button", { name: "Due date", exact: true }).click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Choose a date." })).toBeVisible();
});

test("R05-11, R02b-4: the project's name stays put between its tabs; a new filter's popover stays open through its first value", async ({ page }) => {
  const at: number[] = [];
  for (const tab of ["board", "issues"]) {
    await go(page, `tab=${tab}`);
    at.push((await box(page.locator(".view-head .view-project"))).x);
  }
  expect(Math.abs((at[0] ?? 0) - (at[1] ?? 99))).toBeLessThan(1);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Priority", exact: true }).click();
  const popover = page.getByRole("dialog", { name: "Filter by Priority" });
  await popover.evaluate((element) => { element.dataset.first = ""; });
  await popover.getByRole("option", { name: "Low", exact: true }).click();
  await expect(page.locator(".filter-bar .chip-edit")).toHaveText("Priority: Low");
  await expect(popover).toHaveAttribute("data-first");
  await page.keyboard.press("Escape");
  await expect(page.locator(".filter-bar .chip-edit")).toBeFocused();
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test("R02b-1: filter chips do not widen the page on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const filter = JSON.stringify({ kind: "and", children: [{ kind: "priority", value: "low" }, { kind: "due-date", operator: "lte", value: "2099-06-30" }, { kind: "start-date", operator: "gte", value: "2000-01-01" }] });
    await go(page, `tab=issues&filter=${encodeURIComponent(filter)}`);
    await expect(page.locator(".filter-bar .chip")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });

  test("P15-002, P06-006, P06-016, P06-017: two header rows on a phone, one on its side, and 44px card buttons", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, "tab=issues");
    await expect(row(page, cards[0])).toBeVisible();
    expect((await box(page.locator(".view-head"))).height).toBeLessThan(125);
    await go(page, "tab=board");
    await expect(card(page, cards[0])).toBeVisible();
    // The strip names the column; its own heading is there for assistive tech only.
    expect((await box(lane(page, "To do").locator(".column-head"))).height).toBeLessThan(3);
    const priority = card(page, cards[0]).getByRole("button", { name: /^Priority: Low/u });
    const area = await box(priority);
    expect(area.height).toBeLessThan(28);
    // A tap 9px outside the drawn button still opens it.
    await page.touchscreen.tap(area.x + area.width / 2, area.y - 9);
    await expect(page.getByRole("option", { name: "Urgent" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 844, height: 390 });
    await go(page, "tab=board");
    await expect(card(page, cards[0])).toBeVisible();
    expect((await box(page.locator(".view-head"))).height).toBeLessThan(65);
    expect((await box(page.locator(".board"))).height).toBeGreaterThan(240);
  });

  test("P07-002, P07-010: the bulk bar docks inside the screen on a phone's side and on an unfolded phone", async ({ page }) => {
    for (const [width, height] of [[844, 390], [678, 466], [890, 626], [626, 890]] as const) {
      await page.setViewportSize({ width, height });
      await go(page, "tab=issues");
      await expect(row(page, cards[0])).toBeVisible();
      const check = row(page, cards[0]).getByRole("checkbox");
      // A list narrow enough to fold its rows has no checkboxes until a selection starts, from the row's menu (ADR 0183).
      if (await check.isVisible()) await check.check();
      else {
        await row(page, cards[0]).getByRole("button", { name: /^Actions for /u }).tap();
        await page.getByRole("menuitem", { name: "Select", exact: true }).tap();
      }
      await expect(check).toBeChecked();
      const bar = await box(page.getByRole("region", { name: "Bulk edit" }));
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width);
      expect(Math.round(bar.y + bar.height)).toBe(height);
      expect(bar.height).toBeGreaterThanOrEqual(56);
      expect(bar.height / height).toBeLessThan(.2);
    }
  });

  test("P09-004, P09-005: the calendar's toolbar is one row on a phone; an unfolded one in portrait gets the agenda", async ({ page }) => {
    await make(page, `Dated ${run}`, { dueDate: day(0) }, "todo");
    const view = await call<{ id: string }>(page, "POST", `${ws}/views`, { name: `Dates ${run}`, scope: "personal", query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "none", columns: [] } });
    for (const [width, height] of [[390, 844], [626, 890]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&view=${view.id}&as=calendar`);
      await expect(page.getByRole("list", { name: `Dates ${run} · Agenda` })).toBeVisible();
      expect((await box(page.locator(".schedule-bar"))).height).toBeLessThan(50);
      await expect(page.getByRole("combobox", { name: "Show" })).toBeVisible();
    }
  });
});

test("P06-014: a board of several projects offers New issue, and asks for the project", async ({ page }) => {
  const view = await call<{ id: string }>(page, "POST", `${ws}/views`, { name: `Everything ${run}`, scope: "personal", query: {}, display: { layout: "board", grouping: "none", columns: [] } });
  await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&view=${view.id}`);
  await page.locator(".view-head").getByRole("button", { name: "New issue" }).click();
  await expect(page.getByRole("dialog", { name: /^New issue/u }).getByRole("button", { name: /^Project/u })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect((await viewOptions(page))).toBeVisible();
});

test("Review: an issue that comes into a group leaves none out between its loaded pages", async ({ page }) => {
  const own = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `pages-${run}`, key: `P${run.toUpperCase()}`, name: `Pages ${run}`, visibility: "private" })).id;
  const early = await make(page, `Early ${run}`, { projectId: own });
  for (let n = 0; n < 53; n++) await make(page, `Page ${String(n)} ${run}`, { projectId: own }, "todo");
  await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&project=${own}&tab=issues`);
  const group = page.getByRole("region", { name: "To do", exact: true });
  const rows = group.locator(".issue-row[data-issue]");
  await expect(rows).toHaveCount(50);
  await group.getByRole("button", { name: "Show 3 more in To do" }).click();
  await expect(rows).toHaveCount(53);
  await call(page, "POST", `${ws}/issues/${early.id}/transition`, { toStatus: "todo" }, at(early.version));
  await expect(rows.first()).toContainText(early.title);
  await expect(rows).toHaveCount(54);
  await expect(group.getByRole("button", { name: /^Show /u })).toHaveCount(0);
});

test("Review: changes collected for several issues are asked about, kept for one, and never dropped", async ({ page }) => {
  const [one, two] = [await make(page, `Staged one ${run}`, {}, "active"), await make(page, `Staged two ${run}`, {}, "active")];
  await go(page, "tab=issues");
  const bar = page.getByRole("region", { name: "Bulk edit" });
  for (const item of [one, two]) await row(page, item).getByRole("checkbox").check();
  await bar.getByLabel("Set priority").selectOption("high");
  await page.locator(".mode-switch").getByText("Backlog", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Change the list without applying?" });
  await expect(dialog).toContainText("Not applied yet: Priority: High.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toContainText("2 selected");
  // One of them left: a second pick joins the first instead of being sent without it.
  await row(page, two).getByRole("checkbox").uncheck();
  await bar.getByRole("combobox", { name: "Move to status" }).click();
  await page.getByRole("listbox", { name: "Move to status" }).getByRole("option", { name: "Done", exact: true }).click();
  await expect(bar).toContainText("Not applied yet: Priority: High; Status: Done.");
  await bar.getByRole("button", { name: "Apply to 1 issue" }).click();
  await expect(bar).toHaveCount(0);
  expect(await call<object>(page, "GET", `${ws}/issues/${one.id}`)).toMatchObject({ priority: "high", status: "done" });
  // Discarded on purpose: the list changes, and what is still selected starts afresh.
  await row(page, two).getByRole("checkbox").check();
  await row(page, cards[0]).getByRole("checkbox").check();
  await bar.getByLabel("Set priority").selectOption("urgent");
  await page.locator(".mode-switch").getByText("Active", { exact: true }).click();
  await dialog.getByRole("button", { name: "Discard and go on" }).click();
  await expect(page).toHaveURL(/mode=active/u);
  await expect(bar).toContainText("2 selected");
  await expect(bar).not.toContainText("Not applied yet");
});

test("Review: a parent and its sub-issue go to the trash together", async ({ page }) => {
  const parent = await make(page, `Parent ${run}`, {}, "active");
  const child = await make(page, `Child ${run}`, { parentId: parent.id }, "active");
  await go(page, "tab=issues");
  const bar = page.getByRole("region", { name: "Bulk edit" });
  for (const item of [parent, child]) await row(page, item).getByRole("checkbox").check();
  // No confirmation (Laws of UX: Tesler's law): the toast offers Undo instead.
  await bar.getByRole("button", { name: "Move to trash" }).click();
  await expect(page.locator("#toast-text")).toHaveText("Moved 2 issues to the trash.");
  await expect(page.locator("#toast-action")).toHaveText("Undo");
});

test("Review: renaming a list view keeps the columns it draws", async ({ page }) => {
  const label = await call<{ id: string }>(page, "POST", `${ws}/labels`, { name: `Seen ${run}`, projectId: id });
  const item = await make(page, `Labelled ${run}`, { labelIds: [label.id] });
  const view = await call<{ id: string }>(page, "POST", `${ws}/views`, { name: `Plain ${run}`, scope: "personal",
    query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "none", columns: [] } });
  await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&view=${view.id}`);
  await expect(row(page, item)).toContainText(`Seen ${run}`);
  await viewAction(page, "View settings");
  const dialog = page.getByRole("dialog", { name: "View settings" });
  await expect(dialog.getByRole("checkbox", { name: "Labels", exact: true })).toBeChecked();
  await dialog.getByLabel("View name").fill(`Renamed ${run}`);
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("heading", { name: `Renamed ${run}` })).toBeVisible();
  await expect(row(page, item)).toContainText(`Seen ${run}`);
  expect((await call<{ display: { columns: string[] } }>(page, "GET", `${ws}/views/${view.id}`)).display.columns).toEqual([]);
});

test("Review: a card someone else moves or trashes in the middle of a drag", async ({ page }) => {
  const moved = await make(page, `Pulled ${run}`, {}, "todo");
  const trashed = await make(page, `Trashed ${run}`, {}, "todo");
  await go(page, "tab=board");
  await card(page, moved).scrollIntoViewIfNeeded();
  await drag(page, card(page, moved), lane(page, "Done"), .8, async () => {
    await call(page, "POST", `${ws}/issues/${moved.id}/transition`, { toStatus: "active" }, at(moved.version));
    await expect.poll(() => inLane(page, "In progress")).toContain(moved.id);
  });
  await expect.poll(() => inLane(page, "Done")).toContain(moved.id);
  await expect(card(page, moved)).not.toHaveClass(/dragging/u);
  await card(page, trashed).scrollIntoViewIfNeeded();
  await drag(page, card(page, trashed), lane(page, "Done"), .8, async () => {
    await call(page, "POST", `${ws}/issues/bulk`, { items: [{ id: trashed.id, version: trashed.version }], atomic: false, changes: { trash: true } });
    await expect(card(page, trashed)).toHaveCount(0);
  });
  await said(page, "The card was not moved: it is no longer on this board.");
});
