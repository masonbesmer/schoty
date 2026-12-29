import { createContext, use, useSyncExternalStore, type MouseEvent } from "react";

/** Workspace location lives in the query string of "/" so sign-in redirects keep it. */
export type Route = {
  workspace?: string | undefined; project?: string | undefined; view?: string | undefined; issue?: string | undefined;
  q?: string | undefined; trash?: boolean | undefined; csv?: boolean | undefined; settings?: string | undefined; item?: string | undefined;
  page?: "home" | "inbox" | "approvals" | "agents" | "dashboards" | "my-issues" | "issues" | "labels" | undefined;
  as?: "calendar" | "timeline" | undefined;
  /** Extra filter chips on a board, list view or project list: a JSON IssueFilter (docs/26, V12-2). */
  filter?: string | undefined;
  /** Project list grouping (`status`, … or `field:<id>`), visible columns and sort; `sort` also on boards (docs/26, V12-3). */
  group?: string | undefined; columns?: string | undefined; sort?: string | undefined;
  /** `hide` turns off the blocker mark on project list rows (docs/26, V12-4). */
  blocked?: "hide" | undefined;
  /** A project's page; without it the project shows its Board (ADR 0083). With `epics`, `item` opens one epic. */
  tab?: ProjectTab | undefined;
  /** The Epic chip of a project's Board and Issues page: an epic's id (ADR 0083, ADR 0084). */
  epic?: string | undefined;
  /** The Issues page's mode (ADR 0084); without it, All. */
  mode?: "active" | "backlog" | undefined;
  /** The Agents page's filters: a run state, a project's id and an agent profile's id. */
  state?: string | undefined; in?: string | undefined; agent?: string | undefined;
};

export const projectTabs = ["board", "issues", "epics", "milestones"] as const;
export type ProjectTab = typeof projectTabs[number];

const pages = ["home", "inbox", "approvals", "agents", "dashboards", "my-issues", "issues", "labels"] as const;
const pageIn = (value: string | undefined) => pages.find((page) => page === value);

function read(search = location.search): Route {
  const params = new URLSearchParams(search);
  const value = (key: string) => params.get(key) ?? undefined;
  const tab = value("tab");
  // Links from Schoty 1 (bookmarks, sent emails) say org.
  return { workspace: value("workspace") ?? value("org"), project: value("project"), view: value("view"), issue: value("issue"), q: value("q"), trash: params.get("trash") === "1", csv: params.get("csv") === "1",
    settings: value("settings"), item: value("item"), page: pageIn(value("page")), filter: value("filter"),
    group: value("group"), columns: value("columns"), sort: value("sort"), blocked: value("blocked") === "hide" ? "hide" : undefined,
    as: (["calendar", "timeline"] as const).find((mode) => mode === value("as")),
    // Schoty 1 links say tab=boards for the page that is now the Board; 2.0 links say tab=backlog for Issues in Backlog mode.
    tab: tab === "boards" ? "board" : tab === "backlog" ? "issues" : projectTabs.find((item) => item === tab), epic: value("epic"),
    mode: tab === "backlog" ? "backlog" : (["active", "backlog"] as const).find((mode) => mode === value("mode")),
    state: value("state"), in: value("in"), agent: value("agent") };
}

export function href(route: Route): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(route)) {
    if (value === true) params.set(key, "1");
    else if (typeof value === "string" && value) params.set(key, value);
  }
  const query = params.toString();
  return query ? "/?" + query : "/";
}

/**
 * Which page a route shows, without the issue open over it: two routes with one name differ only in what the page is asked for (its
 * filter, sort, mode…), which the page itself takes in place, with what is typed, chosen or open on it. So does an item of
 * Settings, which opens under its list.
 */
export function pageOf({ workspace, project, view, q, trash, csv, settings, item, page, as, tab }: Route): string {
  if (settings) return href({ workspace, settings });
  return href({ workspace, project, view, q, trash, csv, item, page, as, tab: tab === "board" ? undefined : tab });
}

/**
 * The pages a visit starts on: My work and the workspace's landing page (Projects, or the first run). A notice about the workspace
 * stands on these, not over every page (selective attention: a strip on every page is learnt to skip).
 */
export const startsDay = (route: Route) => route.page === "home" || (!route.page && !route.project && !route.view && !route.settings && !route.q);

/**
 * With `replace`, the change takes no history entry (filter edits). A new entry remembers the page it was
 * opened from, so closing an issue can go back to that entry instead of adding another.
 */
export function navigate(route: Route, replace = false) {
  if (held(route, () => { go(route, replace); })) return;
  go(route, replace);
}

/**
 * The address of a view that was asked for and is not on screen yet (ADR 0188 §6): the one that was open stays until it is ready (`useKept`). Going elsewhere from it meanwhile takes the place of that entry, so Back never leads to a page nobody has seen.
 */
let unseen: string | undefined;
/** The address of the entry the last navigation added, if it added one: one that was replaced had been seen. */
let added: string | undefined;
/** Whether the address is ahead of the page, for what goes by the page on screen: where focus goes, the menu that led there. */
let ahead = false;
/** Which `useKept` holds the view: only it can say that it is over. A page that gets ready may have one of its own (Settings). */
let holder: object | undefined;
/** Whether the address was gone to by the browser's Back or Forward. */
let traversed = false;
const waiters = new Set<() => void>();
const setAhead = (value: boolean) => { if (ahead !== value) { ahead = value; for (const changed of [...waiters]) changed(); } };
export const isAhead = () => ahead;
export const useAhead = () => useSyncExternalStore((changed) => { waiters.add(changed); return () => { waiters.delete(changed); }; }, isAhead, isAhead);
/** The view of this address is not on screen yet. */
export const unseenYet = (by: object) => { holder = by; unseen = added === location.href ? added : undefined; setAhead(true); };
/** The view asked for is on screen, or no longer wanted. */
export const seen = (by: object) => {
  if (holder !== by) return;
  holder = unseen = undefined;
  setAhead(false);
};
/** Runs `then` once the page on screen is that of the address: at once if it is. */
export function whenHere(then: () => void) {
  if (!ahead) { then(); return; }
  const look = () => { if (!ahead) { waiters.delete(look); then(); } };
  waiters.add(look);
}
/**
 * Leaves a view that was asked for and is not on screen yet, for `shown`, the one that is: back over its own entry, or in the
 * entry it took over (a step to a sibling). False where the browser's Back or Forward led to it: that entry is not the app's to change.
 */
export function callOff(shown: Route): boolean {
  if (unseen === location.href) { history.back(); return true; }
  if (traversed) return false;
  go(shown, true);
  return true;
}

/** Each entry of the history has a number, so that the page of an entry finds the scroll position it was left at (`entry`). */
type Entry = { from?: string; entry?: number } | null;
const entryNow = () => (history.state as Entry)?.entry ?? 0;
let entries = typeof window === "undefined" ? 0 : entryNow();
const places = new Map<number, number>();
/** The history entry of the page on screen, and what became of it: `leave` keeps the scroll position it has, `place` is where a page that Back or Forward leads to was left. */
export const entry = { now: entryNow, leave: (id: number, top: number) => { places.set(id, top); }, place: () => traversed ? places.get(entryNow()) ?? 0 : 0 };

function go(route: Route, replace: boolean) {
  const hidden = unseen === location.href;
  // Back to the page still on screen: over the entry of the one nobody saw, not once more in its place (Y3-C7).
  const from = (history.state as Entry)?.from;
  if (hidden && !replace && from !== undefined && samePlace(from, href(route))) { history.back(); return; }
  if (replace || hidden) history.replaceState(history.state, "", href(route));
  else history.pushState({ from: location.pathname + location.search, entry: ++entries } satisfies Entry, "", href(route));
  added = hidden || !replace ? location.href : undefined;
  traversed = false;
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/**
 * A check run before the app shows another place (A06-4): it returns true when leaving for `to` would lose something
 * held only on this page, such as staged bulk changes, and it has asked the user; it calls `leave` if they agree.
 */
export type LeaveGuard = (to: Route, leave: () => void) => boolean;
const guards = new Set<LeaveGuard>();

/** Registers a leave guard; returns its removal. */
export function guardLeave(guard: LeaveGuard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

/** Whether a guard kept the page (and will call `leave` itself). */
export const held = (to: Route, leave: () => void) => [...guards].some((guard) => guard(to, leave));

/** The address as a route: one object until the address changes, for `useRoute`. */
let now: Route | undefined;
const readers = new Set<() => void>();
const watch = (changed: () => void) => { readers.add(changed); return () => { readers.delete(changed); }; };

// The browser's Back and Forward change the address before the app hears of it: a guarded page puts its own address back
// and asks, and only an agreed leave goes on to the place chosen. This listener is added before any page's, so it can stop them.
if (typeof window !== "undefined") {
  let here = location.href;
  let hereState: unknown = history.state;
  window.addEventListener("popstate", (event) => {
    if (event.isTrusted) {
      const target = location.href;
      if (held(read(), () => { go(routeOf(target), false); })) {
        event.stopImmediatePropagation();
        history.pushState(hereState, "", here);
        return;
      }
    }
    if (event.isTrusted) { added = unseen = undefined; traversed = true; }
    here = location.href;
    hereState = history.state;
    now = read();
    for (const changed of [...readers]) changed();
  });
}

/** The route of an address of this app. */
export function routeOf(url: string): Route {
  return read(new URL(url).search);
}

/**
 * A press on an in-app link: a plain left click navigates in place; Ctrl, Cmd, Shift or Alt with it, or another
 * button, is left to the browser (new tab or window, A04-2). True when it navigated.
 */
export function follow(event: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean; preventDefault: () => void }, route: Route): boolean {
  if (!plainClick(event)) return false;
  event.preventDefault();
  navigate(route);
  return true;
}

/** A left click without a modifier key, one the app may take over. */
export const plainClick = (event: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }) =>
  !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

/**
 * A click on a list row outside its link and controls (a date or an avatar with a tooltip sits above the row's stretched
 * link) opens the row as the link does. A click that ends a text selection does not.
 */
export const rowClick = (open: () => void) => (event: MouseEvent<HTMLElement>) => {
  const target = event.target as Element;
  if (!plainClick(event) || !event.currentTarget.contains(target) || target.closest("a, button, input, select, textarea, label, summary, [popover], dialog")
    || getSelection()?.isCollapsed === false) return;
  open();
};

/** Whether two workspace addresses name the same place, whatever the order of their parameters. */
export function samePlace(a: string, b: string): boolean {
  const params = (url: string) => { const value = new URLSearchParams(url.split("?")[1] ?? ""); value.sort(); return value.toString(); };
  return params(a) === params(b);
}

/** The route of the address now, for work that ends after the page it began on may have gone. */
export const currentRoute = (): Route => read();

/**
 * The route a part of the page is drawn for when that is not the address (ADR 0188 §6): the page under an open issue, which goes on
 * as if no issue were open, and the page that stays while the issue asked for gets ready.
 */
export const PageRoute = createContext<Route | undefined>(undefined);

export function useRoute(): Route {
  const page = use(PageRoute);
  const get = () => page ?? (now ??= read());
  return useSyncExternalStore(watch, get, get);
}

/** What parts of the page do when the issue that covered it closes. */
export const uncovered = new Set<() => void>();
