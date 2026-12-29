/**
 * A pull request number or commit SHA from what was typed or pasted: "#123", " 123 ", "a1b2 c3d", or the address of a pull
 * request (…/pull/123, …/merge_requests/123) or a commit (…/commit/a1b2c3d); "" when it is neither.
 */
export function gitRef(text: string): string {
  const typed = text.trim();
  const address = /\/(?:pull|pulls|merge_requests)\/(\d{1,10})(?:[/?#]|$)/u.exec(typed) ?? /\/commits?\/([0-9a-f]{7,40})(?:[/?#]|$)/iu.exec(typed);
  const ref = address?.[1] ?? typed.replace(/^#/u, "").replace(/[\s-]+/gu, "");
  return /^\d{1,10}$/u.test(ref) || /^[0-9a-f]{7,40}$/iu.test(ref) ? ref : "";
}

/** A branch name a Git host takes, from what was typed: spaces become hyphens, other characters it refuses are dropped. */
export const branchName = (text: string) => text.trim().replace(/\s+/gu, "-").replace(/[^A-Za-z0-9._/-]/gu, "").slice(0, 100);
