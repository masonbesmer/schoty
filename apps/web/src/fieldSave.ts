import type { IssuePatch } from "@schoty/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, use } from "react";
import { announce } from "./announce.tsx";
import { message } from "./api.ts";
import { focusAfter } from "./focus.ts";
import { useSave } from "./issueSave.ts";
import { useKey, useRefresh, type Issue } from "./issues.ts";

/** A group a list shows an issue in: its name ("" in a list without groups), and whether it is folded, so that the row is not drawn. */
export type Place = { group: string; folded: boolean };
/** Where the list around a row shows an issue now (IssueRows provides it): nowhere once it is filtered out or not loaded. */
export const ListPlaces = createContext<((id: string) => Place[]) | undefined>(undefined);

const same = (a: Place[], b: Place[]) => a.length === b.length && a.every((place, at) => place.group === b[at]?.group);

/**
 * What to add when a change made in a row took the row away from where it was: out of the list (a filter, or past what is
 * loaded), or into another group; "" when it is still there.
 */
export function wentTo(before: Place[], after: Place[]): string {
  if (before.length === 0 || same(before, after)) return "";
  const [to] = after.filter((place) => !before.some((item) => item.group === place.group));
  if (after.length === 0) return "It is no longer shown in this list.";
  return to ? `It is now in the group ${to.group}${to.folded ? ", which is folded" : ""}.` : "";
}

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((item) => item.checkVisibility());

/** The title links of the rows that stand after this one in its group, then of those before it, nearest first; then the group's own button. */
function beside(row: Element): HTMLElement[] {
  const rows = [...row.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-issue]") ?? []];
  const at = rows.indexOf(row as HTMLElement);
  const head = row.closest(".issue-group")?.querySelector<HTMLElement>(".group-toggle");
  return [...[...rows.slice(at + 1), ...rows.slice(0, at).reverse()].flatMap((item) => item.querySelector<HTMLElement>(".row-title > a") ?? []), ...head ? [head] : []];
}

/**
 * Follows an issue through a change made on its card or in its row: call it before the change is sent, and what it returns
 * once the change is saved, with what to say. The words get a sentence more when the issue is then somewhere else or gone, and
 * keyboard focus does not go with a row that leaves: it stays at the place, on the row that is there now, since the next
 * thing to do in a list is the next row. A card on a board keeps the focus where it goes, as after a move (P06-008).
 */
export function useSaid(issue: Issue) {
  const refresh = useRefresh();
  const places = use(ListPlaces);
  return () => {
    const card = shown(`.board [data-issue="${issue.id}"]`);
    const heading = card?.closest(".column")?.querySelector("h2, h3");
    const row = card ? undefined : shown(`.issue-list [data-issue="${issue.id}"]`);
    const next = row ? beside(row) : [];
    const before = places?.(issue.id) ?? [];
    return async (done: string) => {
      announce(done);
      if (card) {
        focusAfter(() => document.querySelector(`.board [data-issue="${issue.id}"] .card-link`), () => {
          if (heading?.isConnected) announce(`${done} It is no longer shown on this board.`);
          return heading;
        });
        await refresh();
        return;
      }
      if (next.length > 0) focusAfter(() => next.find((item) => item.isConnected));
      await refresh();
      // The rows are drawn from what was just read a moment after it.
      await new Promise((resolve) => { requestAnimationFrame(() => { setTimeout(resolve, 0); }); });
      const moved = wentTo(before, places?.(issue.id) ?? before);
      if (moved) announce(`${done} ${moved}`);
    };
  };
}

/** A value just chosen, shown until the list has the version that holds it: `version` is known once the change is saved. */
type Values = { [Field in keyof Issue]?: Issue[Field] | undefined };
export type Held = { patch: Values; version?: number };
export const withHeldValue = (issue: Issue, held: Held | undefined): Issue => held && !(held.version !== undefined && issue.version >= held.version) ? { ...issue, ...held.patch } as Issue : issue;

/**
 * Saves one field of an issue from its card, its row or its menu, with If-Match. `from` is the issue as it was when the
 * choice was offered: someone's change to another field meanwhile is kept, and to the same field is not overwritten, but said
 * with the value it has now (`now`), so choosing again replaces it (P12-006). `hold` gets the value to show until the list has it.
 */
export function useFieldSave(issue: Issue, hold?: (held: Held | undefined) => void) {
  const save = useSave(issue, issue.key);
  const refresh = useRefresh();
  const client = useQueryClient();
  const key = useKey();
  const follow = useSaid(issue);
  return (patch: IssuePatch | ((latest: Issue) => IssuePatch), { what, done, now, from, shows }: {
    what: string; done: string; now?: ((issue: Issue) => string) | undefined; from?: Issue | undefined; shows?: Values | undefined;
  }) => {
    const said = follow();
    if (shows) hold?.({ patch: shows });
    save(patch, from).then((outcome) => {
      if ("saved" in outcome) {
        if (shows) hold?.({ patch: shows, version: outcome.saved.version });
        void said(done);
        return;
      }
      hold?.(undefined);
      const latest = client.getQueryData<Issue>(key("issue", issue.key));
      announce(now && latest ? `Someone changed the ${what} of ${issue.key} meanwhile. It is now: ${now(latest)}. Choose again to replace it.`
        : `Someone else changed ${issue.key}, so its ${what} was not saved. What is shown has been refreshed.`, { failure: true });
      void refresh();
    }, (error: unknown) => {
      hold?.(undefined);
      announce(`Could not save the ${what} of ${issue.key}: ${message(error)}`, { failure: true });
    });
  };
}
