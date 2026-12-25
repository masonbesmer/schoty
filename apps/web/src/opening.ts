import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { closeIssue } from "./IssueDetail.tsx";
import { agentProfilesRead, assistProvidersRead, warmIssue } from "./issueReads.ts";
import { useScope } from "./issues.ts";
import { useKept } from "./keep.tsx";
import { currentRoute, useRoute, type Route } from "./route.ts";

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

/** The card, row or link of the held page that leads to the issue being opened: the one used, else the first one. */
function pressedOn(issue: string): Element | undefined {
  const active = document.activeElement;
  const page = document.getElementById("main-content");
  const links = [...page?.querySelectorAll<HTMLElement>("a[href*='issue='], [data-opens]") ?? []].filter((link) => issueOf(link) === issue);
  const box = (link: Element) => link.closest("[data-issue]") ?? link;
  const link = links.find((item) => item === active || box(item).matches(":hover")) ?? links[0];
  return link && box(link);
}

/** `useKept` for the page: where it stands while an issue is being opened. The address is the issue's from the press on. */
export function useHeldRoute(): { route: Route; opening: string | undefined; show: () => void } {
  const live = useRoute();
  const { shown, opening, show } = useKept(live, live.issue, { hold: live.issue !== undefined, pressed: pressedOn, callOff: () => { closeIssue(live); } });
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
    const read = (issue: string) => { last = performance.now(); void warmIssue(client, place, issue); };
    const rest = (event: Event) => {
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
      document.removeEventListener("focusin", rest);
      document.removeEventListener("pointerdown", press);
    };
  }, [client, user, workspace, role]);
}
