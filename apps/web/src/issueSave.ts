import type { IssuePatch } from "@schoty/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { api, data, keepaliveFits, versionTag } from "./api.ts";
import { newer, untouched } from "./conflict.ts";
import { trackSave } from "./IssueLinks.tsx";
import { useKey, useRefresh, useScope, type Issue } from "./issues.ts";
import { flashChanged } from "./ux/changed.ts";

/** The result of one save: done, or a 412 with the version the server holds now. */
type Outcome = { saved: Issue } | { conflict: number };
/** `patch` may be made from the issue as it is when the save's turn comes, for a change relative to it (one more assignee). */
export type Save = (patch: IssuePatch | ((latest: Issue) => IssuePatch), from?: Issue | number, keepalive?: boolean) => Promise<Outcome>;

/** Each issue's saves in this tab: the last one queued, and the versions they made. An issue closed and opened again goes on with them. */
const saves = new Map<string, { queue: Promise<unknown>; own: Map<number, Issue>; fields: Map<number, ReadonlySet<string>> }>();

/**
 * Whether `field` ("priority", "labelIds"…) changed in `version` of the issue by a save from this tab (a property's popup, a
 * row, the menu): the issue view does not cue such a change as someone else's (Laws of UX: selective attention), the action's
 * own feedback says it. Another field that changed in that version (someone else's, taken in) is still theirs.
 */
export const savedHere = (issue: string, version: number, field: string) => saves.get(issue)?.fields.get(version)?.has(field) ?? false;

/**
 * Cues a change someone else made where it shows (`flashChanged`), and says it to screen readers unless an action's own message
 * is on screen at that moment: that message (a save that met this very change, an Undo) says more, and two at once compete
 * (Laws of UX: selective attention, change blindness). It waits a moment so that such a message, sent in the same turn, is there.
 */
export function cueChange(element: Element | null | undefined, text: string) {
  flashChanged(element);
  setTimeout(() => { if (!document.querySelector("#toast:popover-open")) flashChanged(null, text); }, 120);
}

/**
 * Saves one field at a time with If-Match (docs/26, V12-6). Saves run one after another, and each uses the latest version
 * this tab holds, unless `from` says otherwise: the issue the edit started from, or the version number the user agreed to
 * save over. A version made since then by someone else is a conflict only if it changed the same field (`untouched`), and
 * newer versions this tab saved itself do not count, so editing one field while another changes never conflicts. The
 * saved issue goes straight into the cache.
 */
export function useSave(issue: Issue | undefined, reference: string): Save {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const refresh = useRefresh();
  // `keepalive` lets a save started as the page goes away finish after it (the description's flush on hide).
  return (change, from, keepalive = false) => {
    if (!issue) return Promise.reject(new Error("The issue is still loading."));
    const line = saves.get(issue.id) ?? { queue: Promise.resolve(), own: new Map<number, Issue>(), fields: new Map<number, ReadonlySet<string>>() };
    saves.set(issue.id, line);
    const run = line.queue.catch(() => undefined).then(async (): Promise<Outcome> => {
      const known = () => client.getQueryData<Issue>(key("issue", reference));
      const latest = newer(known(), issue) ?? issue;
      let patch = typeof change === "function" ? change(latest) : change;
      let base = typeof from === "object" ? from : latest;
      let sent = typeof from === "number" ? from : base.version;
      // What this tab saved since is what the edit goes on from, not a change by someone else.
      for (let next = line.own.get(sent + 1); next && sent < latest.version; next = line.own.get(sent + 1)) { sent += 1; base = next; }
      if (typeof from === "object" && untouched(patch, base, latest)) sent = latest.version;
      // Each round meets a version made since the last one; someone saving that fast is a conflict to be told about.
      for (let round = 0; ; round += 1) {
        const result = await api.PATCH("/workspaces/{workspace}/issues/{issue}", {
          params: { path: { workspace, issue: latest.id }, header: { "If-Match": versionTag(sent) } }, body: patch, ...(keepalive && keepaliveFits(patch) && { keepalive }),
        });
        if (result.response.status !== 412) {
          const saved = data(result);
          // A save that changed nothing keeps the version, which may be someone else's: not ours to save over later.
          if (saved.version !== sent) { line.own.set(saved.version, saved); line.fields.set(saved.version, new Set(Object.keys(patch))); }
          client.setQueryData(key("issue", reference), saved);
          // Lists, boards and the rest of the view catch up in the background.
          void refresh();
          return { saved };
        }
        // Read by hand: refetching does nothing for the issue of a card, whose view is closed (P14-001).
        const fresh = (await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: latest.id } } })).data;
        if (fresh) client.setQueryData(key("issue", reference), newer(known(), fresh));
        const current = fresh?.version ?? result.error?.currentVersion ?? latest.version;
        if (round === 2 || !fresh || typeof from === "number") return { conflict: current };
        if (typeof change === "function") patch = change(fresh); else if (!untouched(patch, base, fresh)) return { conflict: current };
        sent = current;
      }
    });
    line.queue = run;
    trackSave(issue.id, run);
    return run;
  };
}
