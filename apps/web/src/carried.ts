/**
 * A message carried across a full page load (Laws of UX: peak-end rule). Some flows end by loading another page
 * (`location.assign`): an owner deleting their workspace, an instance administrator joining one as owner, leaving the workspace
 * one is in. Their last moment is then a toast on the page they land on, saying what happened and what follows, not a bare
 * page load. As the sign-in page's `?notice=` does, the address carries only a known key and the name it is about; the page
 * that loads says it once and takes both out of its address.
 */
const said = {
  "workspace-deleted": (name: string) => `${name || "The workspace"} is deleted for everyone. Only an instance administrator can restore it.`,
  "workspace-joined": (name: string) => `You joined ${name || "the workspace"} as an owner. Its audit log records that you joined.`,
  "workspace-left": (name: string) => `You left ${name || "the workspace"}. Coming back needs a new invitation.`,
} as const;

export type Carried = keyof typeof said;

/** `path` (with any query of its own) with the message `notice` about `name` to show once it has loaded. */
export function carryTo(path: string, notice: Carried, name: string): string {
  const url = new URL(path, "https://schoty.invalid");
  url.searchParams.set("notice", notice);
  url.searchParams.set("about", name);
  return url.pathname + url.search + url.hash;
}

/** The message `href` carries, if its key is known, and the address without it (what the page shows in its address bar). */
export function readCarried(href: string): { text: string | undefined; rest: string } {
  const url = new URL(href, "https://schoty.invalid");
  const notice = url.searchParams.get("notice");
  if (notice === null || !Object.hasOwn(said, notice)) return { text: undefined, rest: url.pathname + url.search + url.hash };
  const name = url.searchParams.get("about")?.trim() ?? "";
  url.searchParams.delete("notice");
  url.searchParams.delete("about");
  return { text: said[notice as Carried](name), rest: url.pathname + url.search + url.hash };
}

let held: string | undefined;

/**
 * Takes the carried message out of the address as the app starts (main.tsx), before any page can rewrite the address; the
 * sign-in page's own `?notice=` keys are not these, so they are left alone.
 */
export function holdCarried() {
  if (location.pathname !== "/") return;
  const { text, rest } = readCarried(location.pathname + location.search + location.hash);
  if (text === undefined) return;
  held = text;
  history.replaceState(history.state, "", rest);
}

/** Holds the message for the next page drawn without a page load (a page with no toast of its own that is about to give way). */
export function carryNext(notice: Carried, name: string) { held = said[notice](name); }

/** The message held from the address, once: the announcer says it when it is first drawn. */
export function takeCarried(): string | undefined {
  const text = held;
  held = undefined;
  return text;
}
