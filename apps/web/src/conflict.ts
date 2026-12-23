import type { IssuePatch } from "@schoty/sdk";
import type { Issue } from "./issues.ts";
import { sameText } from "./richtext.ts";

const members = (ids: string[]) => [...ids].sort();

/** What an issue holds in the fields a patch sets, in the patch's own terms. */
function fields(patch: IssuePatch, issue: Issue): Record<string, unknown> {
  const own = new Map((issue.customFields ?? []).map((item) => [item.fieldId, item.value]));
  return Object.fromEntries(Object.entries(patch).map(([name]) => {
    if (name === "customFields") return [name, (patch.customFields ?? []).map((item) => own.get(item.fieldId) ?? null)];
    const value = (issue as unknown as Record<string, unknown>)[name];
    return [name, Array.isArray(value) ? members(value as string[]) : value ?? null];
  }));
}

/**
 * True when nothing that `patch` sets differs between two versions of an issue: someone changed another field, and an edit
 * begun on `before` can be saved over `after` without undoing anything of theirs (P14-003, P12-006).
 */
export const untouched = (patch: IssuePatch, before: Issue, after: Issue) => sameText(fields(patch, before), fields(patch, after));

/** The later of two copies of an issue: a cache left by a closed view may be older than what a board shows, or newer (P14-001). */
export const newer = (a: Issue | undefined, b: Issue | undefined) => !a ? b : !b ? a : b.version > a.version ? b : a;
