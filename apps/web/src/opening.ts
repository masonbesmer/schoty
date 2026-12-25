import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { agentProfilesRead, assistProvidersRead, warmIssue } from "./issueReads.ts";
import { useScope } from "./issues.ts";
import { useKept } from "./keep.tsx";
import { callOff, currentRoute, pageOf, routeOf, useRoute, type Route } from "./route.ts";

/** How long a pointer or the focus rests on a link to an issue before its page is read ahead, and how far apart two such reads are at least. */
const REST_MS = 100;
const APART_MS = 400;

/** The issue an in-app link or a control with `data-opens` leads to. */
function issueOf(element: Element): string | undefined {
  const link = element.closest<HTMLElement>("a[href], [data-opens]") ?? element.closest("[data-issue]")?.querySelector<HTMLElement>("a[href*='issue=']");
  if (!(link instanceof HTMLAnchorElement)) return link?.dataset.opens;
  if (link.origin !== location.origin || link.pathname !== "/") return undefined;
  const to = new URLSearchParams(link.search);
  return to.get("workspace") === currentRoute().workspace || !currentRoute().workspace ? to.get("issue") ?? undefined : undefined;
}

/** Which view a route shows: the issue open over the page, else the page. */
const viewOf = (route: Route) => route.issue === undefined ? pageOf(route) : `issue ${route.issue}`;
/** Whether an in-app link leads to that view. */
const leadsTo = (link: HTMLElement, view: string) => {
  if (!view.startsWith("issue ")) return link instanceof HTMLAnchorElement && link.origin === location.origin && link.pathname === "/" && viewOf(routeOf(link.href)) === view;
  return issueOf(link) === view.slice("issue ".length);
};

/** The card, row or link of the held page that leads to the view being opened: the one used, else the first one to an issue. */
function pressedOn(view: string): Element | undefined {
  const active = document.activeElement;
  const page = document.getElementById("main-content");
  const links = [...page?.querySelectorAll<HTMLElement>("a[href], [data-opens]") ?? []].filter((link) => leadsTo(link, view));
  const box = (link: Element) => link.closest("[data-issue]") ?? link;
  const link = links.find((item) => item === active || box(item).matches(":hover")) ?? (view.startsWith("issue ") ? links[0] : undefined);
  return link && box(link);
}

/**
 * `useKept` for the workspace's pages and the issues over them: `route` is what is on screen, `opening` the view the address
 * already names and that gets ready. An issue is held back whatever it is opened from; a page unless it is there already, under
 * the issue that closes. What a page is asked for in place (its filter, its sort) passes at once (`pageOf`).
 */
export function useHeldRoute(): { route: Route; opening: string | undefined; show: () => void } {
  const live = useRoute();
  const { shown, opening, show } = useKept(live, viewOf(live), { hold: (from) => live.issue !== undefined || pageOf(from) !== pageOf(live), pressed: pressedOn, callOff });
  return { route: shown, opening, show };
}

/**
 * Reads issues ahead (`warmIssue`): at a press on a link to one, and before that once the pointer or the focus rests on it. A
 * pointer that crosses a board asks for nothing. A finger that touches a card mostly scrolls, so touch waits for the tap.
 * What every issue's page needs of the workspace is read once, a moment after the workspace has loaded.
 */
export function useWarmIssues() {
  const { user, workspace, role } = useScope();
  const client = useQueryClient();
  useEffect(() => {
    const place = { user, workspace };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resting: string | undefined;
    let last = -Infinity;
    // Focus counts when the person moves it: not when the app puts it back, on the card of an issue that closes (REV Y1-C9).
    let moved = -Infinity;
    const keys = (event: KeyboardEvent) => { if (event.key === "Tab" || event.key.startsWith("Arrow")) moved = performance.now(); };
    const read = (issue: string) => { last = performance.now(); void warmIssue(client, place, issue); };
    const rest = (event: Event) => {
      if (event.type === "focusin" && performance.now() - moved > REST_MS) return;
      const issue = event.target instanceof Element && !(event instanceof PointerEvent && event.pointerType === "touch") ? issueOf(event.target) : undefined;
      if (issue === resting) return;
      resting = issue;
      clearTimeout(timer);
      if (issue) timer = setTimeout(() => { read(issue); }, Math.max(REST_MS, last + APART_MS - performance.now()));
    };
    const press = (event: PointerEvent) => {
      const issue = event.button === 0 && event.pointerType !== "touch" && event.target instanceof Element ? issueOf(event.target) : undefined;
      if (!issue) return;
      clearTimeout(timer);
      read(issue);
    };
    document.addEventListener("pointerover", rest, { passive: true });
    document.addEventListener("keydown", keys, true);
    document.addEventListener("focusin", rest);
    document.addEventListener("pointerdown", press, { passive: true });
    const soon = setTimeout(() => {
      void client.query(assistProvidersRead(place)).catch(() => undefined);
      if (role !== "guest") void client.query(agentProfilesRead(place)).catch(() => undefined);
    }, 1_000);
    return () => {
      clearTimeout(timer);
      clearTimeout(soon);
      document.removeEventListener("pointerover", rest);
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("focusin", rest);
      document.removeEventListener("pointerdown", press);
    };
  }, [client, user, workspace, role]);
}
