import { expect, test, type Page } from "@playwright/test";
import { base, login, viewAction, viewOptions } from "./helpers.ts";

// ADR 0188 §3 (2026-12-25): every page change is one step, or two over one loader: the page that was there, then all of the next
// one. What can be seen is written down after every painted frame, so a part that comes by itself is found however briefly.
test.describe.configure({ timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const name = `Pages ${run}`;
type Issue = { id: string; key: string; version: number; title: string };

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

let ws = "";
let id = "";
const issues: Issue[] = [];
const workspace = () => ws.split("/")[2] ?? "";
const go = (page: Page, query: string) => page.goto(`/?workspace=${workspace()}&${query}`);

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (id) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? ""}`;
  id = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `pages-${run}`, key: `P${run.toUpperCase()}`, name, visibility: "workspace" })).id;
  const label = await call<{ id: string }>(page, "POST", `${ws}/labels`, { name: `seen-${run}`, projectId: id });
  for (const [at, status] of ["todo", "todo", "active", "done"].entries()) {
    const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: id, title: `${status} ${String(at)} ${run}`, labelIds: [label.id] });
    issues.push(await call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: status }, { "If-Match": `"${String(made.version)}"` }));
  }
}

/** Every read takes `ms` times one to five, so that no two parts of a page arrive together; `ms` can change later. */
async function delay(page: Page) {
  const pace = { ms: 0 };
  await page.route(/\/api\/v4\/workspaces\//u, async (route) => {
    const url = route.request().url();
    if (pace.ms > 0) await new Promise((resolve) => { setTimeout(resolve, pace.ms * (1 + Array.from(url).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 5)); });
    await route.continue().catch(() => undefined);
  });
  return pace;
}

/** From now on: "whole" while each of `parts` can be seen, "only …" while some can, "before" while the former page can, else "loader". */
const watch = (page: Page, parts: Record<string, string>, before: string) => page.evaluate(({ parts, before }) => {
  const seen = (selector: string) => [...document.querySelectorAll(selector)].some((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getBoundingClientRect().height > 1);
  const stages: string[] = [];
  Object.assign(window, { stages });
  const paint = new MessageChannel();
  const next = () => { requestAnimationFrame(() => { paint.port2.postMessage(0); }); };
  paint.port1.onmessage = () => {
    const here = Object.keys(parts).filter((part) => seen(parts[part] ?? ""));
    const stage = here.length === Object.keys(parts).length ? "whole" : here.length > 0 ? `only ${here.join(", ")}` : seen(before) ? "before" : "loader";
    if (stage !== stages.at(-1)) stages.push(stage);
    next();
  };
  next();
}, { parts, before });
const stages = (page: Page) => page.evaluate(() => (window as unknown as { stages: string[] }).stages);

const wide = { width: 1440, height: 900 }, phone = { width: 390, height: 844 };
const changes = [
  { to: "the board", from: () => `project=${id}&tab=epics`, before: ".epics-page .empty-state", link: () => `project=${id}`, last: () => `.board [data-issue="${issues[0]?.id ?? ""}"]`,
    parts: () => ({ title: ".board-wrap .view-head-title", "lane heads": ".board .column-head .count, .column-strip button", cards: `.board [data-issue="${issues[0]?.id ?? ""}"]`, labels: ".board .card-label" }) },
  { to: "a list", from: () => `project=${id}&tab=epics`, before: ".epics-page .empty-state", link: () => `project=${id}&tab=issues`, last: () => `.issue-list [data-issue="${issues[0]?.id ?? ""}"]`,
    parts: () => ({ title: "[aria-labelledby=tab-issues] .view-head-title", count: ".view-count", rows: `.issue-list [data-issue="${issues[0]?.id ?? ""}"]`, groups: ".issue-list .group-head" }) },
  { to: "settings", from: () => "page=labels", before: ".labels-group", link: () => "settings=projects", last: () => ".settings nav.chips button",
    parts: () => ({ title: ".page-title h1", sections: ".settings-nav a", heading: "#projects-title", projects: ".settings nav.chips button", form: "input[name=slug]" }) },
  { to: "a section of settings", from: () => "settings=projects", before: "#projects-title", link: () => "settings=members", last: () => ".settings-content table td",
    parts: () => ({ heading: "#members-title", people: ".settings-content table td" }) },
];

for (const [device, viewport] of [["a wide window", wide], ["a phone", phone]] as const) {
  for (const change of changes) {
    test(`${change.to} appears in one step, or over one loader, on ${device}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await signIn(page);
      const pace = await delay(page);
      for (const ms of [0, 15, 200]) {
        pace.ms = 0;
        await go(page, change.from());
        await expect(page.locator(change.before).first()).toBeVisible();
        // The navigator's rows are links once it is filled in.
        await expect(page.locator("#workspace-nav a[href]").first()).toBeAttached();
        pace.ms = ms;
        await watch(page, change.parts(), change.before);
        // The link, wherever the page has it: on a phone the navigator is folded away, and its links are pressed all the same.
        await page.locator(`a[href="/?workspace=${workspace()}&${change.link()}"]`).first().evaluate((link) => { (link as HTMLElement).click(); }, undefined, { timeout: 5_000 });
        await expect(page.locator(change.last()).first()).toBeVisible();
        // Anything late would come now.
        await page.waitForTimeout(400 + 3 * ms);
        // Whether the loader came depends on the machine; a part by itself never may.
        expect((await stages(page)).filter((stage) => stage !== "loader"), `reads delayed by ${String(ms)} ms and more`).toEqual(["before", "whole"]);
      }
    });
  }
}

test("another sort, grouping or filter keeps the rows that are there until the new ones come", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  const pace = await delay(page);
  /** The rows or cards of each painted frame, in order, without repeats. */
  const orders = async (rows: string, act: () => Promise<unknown>, done: () => Promise<unknown>) => {
    await page.evaluate((selector) => {
      const seen: string[] = [];
      Object.assign(window, { stages: seen });
      const paint = new MessageChannel();
      const next = () => { requestAnimationFrame(() => { paint.port2.postMessage(0); }); };
      paint.port1.onmessage = () => {
        const now = [...document.querySelectorAll(selector)].map((row) => row.textContent).join(" | ");
        if (now !== seen.at(-1)) seen.push(now);
        next();
      };
      next();
    }, rows);
    await act();
    await done();
    await page.waitForTimeout(500);
    return stages(page);
  };
  const titles = (...at: number[]) => at.map((index) => issues[index]?.title ?? "").join(" | ");
  await go(page, `project=${id}&tab=issues&group=none`);
  const first = page.locator(".issue-list .row-title > a").first();
  await expect(first).toBeVisible();
  let options = await viewOptions(page);
  pace.ms = 60;
  const before = await page.locator(".issue-list .row-title > a").allTextContents();
  const sorted = await orders(".issue-list .row-title > a", () => options.getByLabel("Sort").selectOption("title"), () => expect(first).toHaveText(issues[2]?.title ?? ""));
  expect(sorted).toEqual([before.join(" | "), titles(2, 3, 0, 1)]);
  // The same on a board, whose cards come from other reads once it is sorted.
  pace.ms = 0;
  await go(page, `project=${id}`);
  const cards = page.locator(".board .card-title");
  await expect(cards.first()).toBeVisible();
  const shown = (await cards.allTextContents()).join(" | ");
  options = await viewOptions(page);
  pace.ms = 60;
  const board = await orders(".board .card-title", () => options.getByLabel("Sort").selectOption("newest"), () => expect(page.locator(".board-foot")).toBeVisible());
  expect(board[0]).toBe(shown);
  expect(board.filter((frame) => frame.split(" | ").length < shown.split(" | ").length)).toEqual([]);
  expect(board.length).toBeLessThanOrEqual(2);
});

test("a new page starts at its top, Back returns to the place it was left at, and focus stays on the link in a menu both pages have", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await signIn(page);
  const pace = await delay(page);
  await go(page, "settings=projects");
  const members = page.locator(".settings-nav a", { hasText: "Members" });
  await expect(members).toBeVisible();
  await page.evaluate(() => { scrollTo(0, 120); });
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(120);
  pace.ms = 20;
  await members.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#members-title")).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(members).toBeFocused();
  await expect(page).toHaveTitle(/^Members · Settings/u);
  await page.goBack();
  await expect(page.locator("#projects-title")).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(120);
  await expect(page).toHaveTitle(/^Projects · Settings/u);
});

test("Y1-C1: a dialog opened from the page that stays calls the opening off, and never freezes the app", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  const pace = await delay(page);
  await go(page, `project=${id}`);
  const card = page.locator(`.board [data-issue="${issues[0]?.id ?? ""}"] .card-title`);
  await expect(card).toBeVisible();
  pace.ms = 400;
  await card.click();
  await page.locator(".view-head .head-primary").click();
  const dialog = page.getByRole("dialog", { name: "New issue" });
  await expect(dialog).toBeVisible();
  // Longer than the page is ever held.
  await page.waitForTimeout(1500);
  await expect(dialog).toBeVisible();
  await expect(page.locator(".issue-view")).toHaveCount(0);
  expect(page.url()).not.toContain("issue=");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  pace.ms = 0;
  await card.click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue(issues[0]?.title ?? "");
});

test("Y1-C2: what could not be read stays said, without a loader or a move of focus, while it is asked again", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  await go(page, `project=${id}`);
  const item = issues[1];
  await expect(page.locator(`.board [data-issue="${item?.id ?? ""}"]`)).toBeVisible();
  await page.route(new RegExp(`/issues/(?:by-key/)?(?:${item?.key ?? ""}|${item?.id ?? ""})(?:\\?|$)`, "u"), async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    await route.fulfill({ status: 404, contentType: "application/problem+json", body: JSON.stringify({ title: "Not found", status: 404, code: "not_found" }) });
  });
  await page.locator(`.board [data-issue="${item?.id ?? ""}"] .card-title`).click();
  await expect(page.locator(".issue-gone")).toBeVisible();
  const search = page.getByRole("combobox", { name: /Search/u }).or(page.getByRole("searchbox")).first();
  await search.click();
  await watch(page, { gone: ".issue-gone" }, ".board .card");
  for (const letter of "abcdefgh") {
    await page.evaluate(() => { window.dispatchEvent(new Event("visibilitychange")); });
    await page.keyboard.type(letter);
    await page.waitForTimeout(60);
  }
  await expect(search).toHaveValue("abcdefgh");
  expect(await stages(page)).toEqual(["whole"]);
});

test("Y1-C3: the inbox does not move under the pointer between the press and the issue it opens", async ({ page, browser }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  const me = (await call<{ id: string }>(page, "GET", "/me")).id;
  // Each from another person: those of one person in a row share a row.
  for (const at of [1, 2, 3]) {
    const invite = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email: `pages-${run}-${String(at)}@example.test`, role: "admin" });
    const mate = await browser.newPage({ baseURL: base });
    await call(mate, "POST", `${ws}/invites/redeem`, { token: invite.token, displayName: `Mate ${String(at)} ${run}`, password: "a second person, for the inbox" });
    await call(mate, "POST", `${ws}/issues`, { projectId: id, title: `For you ${String(at)} ${run}`, assigneeIds: [me] });
    await mate.close();
  }
  await go(page, "page=inbox");
  const rows = page.locator(".inbox .feed-title", { hasText: run });
  await expect(rows).toHaveCount(3);
  const title = await rows.first().locator(".issue-title").textContent() ?? "";
  const order = (await page.locator(".inbox .feed-title .issue-title").allTextContents()).join(" | ");
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { stages: seen });
    const look = () => {
      if (!document.querySelector(".issue-view")) seen.push([...document.querySelectorAll(".inbox .feed-title .issue-title")].map((item) => item.textContent).join(" | "));
      requestAnimationFrame(look);
    };
    look();
  });
  // The marking is quick and the issue is not, as on a busy server.
  await page.route(/\/issues\//u, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 280); });
    await route.continue().catch(() => undefined);
  });
  await rows.first().click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue(title);
  expect([...new Set(await stages(page))]).toEqual([order]);
  await page.goBack();
  await expect(rows).toHaveCount(2);
});

/** The address a filter by priority gives. */
const high = () => `filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`;

test("Y3-C1: a board whose lane reads were dropped by a move asks for them again when its filter is cleared", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: id, title: `Moved ${run}`, priority: "high" });
  const card = await call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: "todo" }, { "If-Match": `"${String(made.version)}"` });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await go(page, `project=${id}&${high()}`);
  const link = page.locator(`.board [data-issue="${card.id}"] .card-link`);
  await expect(link).toBeVisible();
  // The lanes were never read. Their first reads are under way when the move's answer drops them.
  await page.route("**/api/v4/**", async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, route.request().url().includes("/cards") ? 640 : 400); });
    await route.continue().catch(() => undefined);
  });
  await link.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await page.getByRole("button", { name: "Clear filters" }).click();
  // Before the rows are given up for good (3 seconds): the lanes were asked for again.
  await expect(page.locator("[data-waits-new]")).toHaveCount(0, { timeout: 2_800 });
  await expect(page.locator(`.board .column:nth-of-type(2) [data-issue="${card.id}"]`)).toBeVisible();
  await expect(page.locator(".board .card")).toHaveCount(5);
  expect(errors).toEqual([]);
});

test("Y3-C1: a board drawn without a slow lane is not held by it after a sort and back", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  let slow = true, lanes = 0;
  await page.route(/\/cards\?/u, async (route) => {
    if (slow && lanes++ === 1) await new Promise((resolve) => { setTimeout(resolve, 15_000); });
    await route.continue().catch(() => undefined);
  });
  await go(page, `project=${id}`);
  await expect(page.locator(".board .card").first()).toBeVisible({ timeout: 10_000 });
  const options = await viewOptions(page);
  await options.getByLabel("Sort").selectOption("newest");
  await expect(page.locator(".board-foot")).toBeVisible();
  slow = false;
  await options.getByLabel("Sort").selectOption("");
  await expect(page.locator(".board-foot")).toHaveCount(0, { timeout: 2_500 });
  await expect(page.locator("[data-waits-new], .board .skeleton-card")).toHaveCount(0);
});

test("Y3-C2: a form cannot be sent twice while the page it opens gets ready", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  await go(page, `project=${id}&tab=issues`);
  await expect(page.locator(".issue-list [data-issue]").first()).toBeVisible();
  // Presses the button again as soon as it can be pressed.
  const again = (button: string) => page.evaluate((selector) => {
    let off = false;
    const look = () => {
      const now = document.querySelector<HTMLButtonElement>(selector);
      if (!now) return;
      if (now.matches(":disabled")) off = true;
      else if (off) { now.click(); return; }
      setTimeout(look, 4);
    };
    look();
  }, button);
  await page.route(/\/(?:results|query|data)(?:\?|$)/u, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 250); });
    await route.continue().catch(() => undefined);
  });
  await viewOptions(page);
  await page.getByRole("button", { name: "Save as view…" }).click();
  await page.getByLabel("View name").fill(`Once ${run}`);
  await again("dialog[open] button[type=submit]");
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("heading", { name: `Once ${run}` })).toBeVisible();
  await go(page, "page=dashboards");
  await page.getByLabel("Dashboard name").fill(`Once ${run}`);
  await again("[aria-labelledby=new-dashboard] button[type=submit]");
  await page.getByRole("button", { name: "Create dashboard" }).click();
  await expect(page.locator("#dashboard-title")).toHaveText(`Once ${run}`);
  await page.waitForTimeout(800);
  for (const kind of ["views", "dashboards"]) {
    // Oldest first: after the specs before this one the new view is not on the first page.
    let found = 0, cursor: string | undefined;
    do {
      const part = await call<{ items: { name: string }[]; nextCursor?: string | null }>(page, "GET", `${ws}/${kind}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      found += part.items.filter((item) => item.name === `Once ${run}`).length;
      cursor = part.nextCursor ?? undefined;
    } while (cursor);
    expect(found, kind).toBe(1);
  }
});

test("Y3-C3: a deleted view or dashboard does not say that it is not available while its page is left", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  const view = await call<{ id: string }>(page, "POST", `${ws}/views`, { name: `Gone ${run}`, scope: "personal", query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "none", columns: [] } });
  const dashboard = await call<{ id: string }>(page, "POST", `${ws}/dashboards`, { name: `Gone ${run}`, scope: "personal", widgets: [] });
  const complaints = () => page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { stages: said });
    const look = () => {
      const now = /not available|could not be loaded/u.exec(document.querySelector("#main-content")?.textContent ?? "")?.[0];
      if (now && said.at(-1) !== now) said.push(now);
      requestAnimationFrame(look);
    };
    look();
  });
  // The next page takes a moment, the news that it is gone does not.
  await page.route(/\/issues\/query|\/dashboards(?:\?|$)/u, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    await route.continue().catch(() => undefined);
  });
  await go(page, `view=${view.id}`);
  await expect(page.locator(".issue-list [data-issue]").first()).toBeVisible();
  await complaints();
  await viewAction(page, "Delete view");
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.locator("#tab-issues")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await stages(page)).toEqual([]);
  await go(page, `page=dashboards&item=${dashboard.id}`);
  await page.getByRole("button", { name: "Edit dashboard" }).first().click();
  await complaints();
  await page.getByRole("button", { name: /^Delete/u }).first().click();
  await page.getByRole("dialog", { name: "Delete dashboard" }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New dashboard" })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await stages(page)).toEqual([]);
});

test("Y3-C4: a moment without a connection after loading does not break the pages whose code was fetched ahead", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  let offline = false;
  await page.route(/\/assets\/(?:Settings|Dashboards|AgentDashboard|Schedule|Editor)-[^/]*\.js/u, (route) => offline ? route.abort("internetdisconnected") : route.continue());
  offline = true;
  await go(page, "page=labels");
  await expect(page.locator(".labels-group").first()).toBeVisible();
  await page.waitForTimeout(2_500);
  offline = false;
  const nav = page.locator("#workspace-nav");
  for (const [link, heading] of [["Settings", "Projects you manage"], ["Dashboards", "New dashboard"], ["Agents", "Agents"]] as const) {
    await nav.getByRole("link", { name: link, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
    await expect(page.getByText("Schoty was updated")).toHaveCount(0);
  }
});

test("Y3-C5: rows that wait for others take no key, so the choice just made stays", async ({ page }) => {
  await page.setViewportSize(wide);
  await signIn(page);
  await go(page, `project=${id}&tab=issues`);
  const rows = page.locator(".issue-list .row-title > a");
  await expect(rows.first()).toBeVisible();
  await page.route(/\/issues\/query/u, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 1_500); });
    await route.continue().catch(() => undefined);
  });
  await page.locator(".mode-switch label", { hasText: "Active" }).click();
  await expect(page.locator("[data-waits-new]")).toHaveCount(1);
  await rows.first().evaluate((row) => { (row as HTMLElement).focus(); });
  await expect(rows.first()).not.toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-waits-new]")).toHaveCount(0);
  expect(page.url()).toContain("mode=active");
  expect(page.url()).not.toContain("issue=");
});
