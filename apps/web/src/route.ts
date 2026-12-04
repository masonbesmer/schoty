import { useEffect, useState } from "react";

/** Workspace location lives in the query string of "/" so sign-in redirects keep it. */
export type Route = {
  org?: string | undefined; project?: string | undefined; view?: string | undefined; issue?: string | undefined;
  q?: string | undefined; trash?: boolean | undefined; csv?: boolean | undefined; settings?: string | undefined; item?: string | undefined;
  page?: "home" | "inbox" | "approvals" | "agents" | "dashboards" | undefined;
  as?: "calendar" | "timeline" | undefined;
};

const pages = ["home", "inbox", "approvals", "agents", "dashboards"] as const;
const pageOf = (value: string | undefined) => pages.find((page) => page === value);

function read(): Route {
  const params = new URLSearchParams(location.search);
  const value = (key: string) => params.get(key) ?? undefined;
  return { org: value("org"), project: value("project"), view: value("view"), issue: value("issue"), q: value("q"), trash: params.get("trash") === "1", csv: params.get("csv") === "1",
    settings: value("settings"), item: value("item"), page: pageOf(value("page")),
    as: (["calendar", "timeline"] as const).find((mode) => mode === value("as")) };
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

export function navigate(route: Route) {
  history.pushState(null, "", href(route));
  window.dispatchEvent(new PopStateEvent("popstate"));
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
