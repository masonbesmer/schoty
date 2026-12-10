import { useEffect, useState } from "react";

/** Workspace location lives in the query string of "/" so sign-in redirects keep it. */
export type Route = {
  workspace?: string | undefined; project?: string | undefined; view?: string | undefined; issue?: string | undefined;
  q?: string | undefined; trash?: boolean | undefined; csv?: boolean | undefined; settings?: string | undefined; item?: string | undefined;
  page?: "home" | "inbox" | "approvals" | "agents" | "dashboards" | undefined;
  as?: "calendar" | "timeline" | undefined;
  /** Extra filter chips on a board, list view or project list: a JSON IssueFilter (docs/26, V12-2). */
  filter?: string | undefined;
  /** Project list grouping (`status`, … or `field:<id>`), visible columns and sort; `sort` also on boards (docs/26, V12-3). */
  group?: string | undefined; columns?: string | undefined; sort?: string | undefined;
  /** `hide` turns off the blocker mark on project list rows (docs/26, V12-4). */
  blocked?: "hide" | undefined;
  /** A project's Boards or Milestones page; without it the project shows its issues (docs/26, V12-10). */
  tab?: "boards" | "milestones" | undefined;
};

const pages = ["home", "inbox", "approvals", "agents", "dashboards"] as const;
const pageOf = (value: string | undefined) => pages.find((page) => page === value);

function read(): Route {
  const params = new URLSearchParams(location.search);
  const value = (key: string) => params.get(key) ?? undefined;
  // Links from Schoty 1 (bookmarks, sent emails) say org.
  return { workspace: value("workspace") ?? value("org"), project: value("project"), view: value("view"), issue: value("issue"), q: value("q"), trash: params.get("trash") === "1", csv: params.get("csv") === "1",
    settings: value("settings"), item: value("item"), page: pageOf(value("page")), filter: value("filter"),
    group: value("group"), columns: value("columns"), sort: value("sort"), blocked: value("blocked") === "hide" ? "hide" : undefined,
    as: (["calendar", "timeline"] as const).find((mode) => mode === value("as")),
    tab: (["boards", "milestones"] as const).find((tab) => tab === value("tab")) };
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
 * With `replace`, the change takes no history entry (filter edits). A new entry remembers the page it was
 * opened from, so closing an issue can go back to that entry instead of adding another.
 */
export function navigate(route: Route, replace = false) {
  if (replace) history.replaceState(history.state, "", href(route));
  else history.pushState({ from: location.pathname + location.search }, "", href(route));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** Whether two workspace addresses name the same place, whatever the order of their parameters. */
export function samePlace(a: string, b: string): boolean {
  const params = (url: string) => { const value = new URLSearchParams(url.split("?")[1] ?? ""); value.sort(); return value.toString(); };
  return params(a) === params(b);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const update = () => { setRoute(read()); };
    window.addEventListener("popstate", update);
    return () => { window.removeEventListener("popstate", update); };
  }, []);
  return route;
}
