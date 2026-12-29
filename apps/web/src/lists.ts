/** Reads the pages of a list one after another, each from the cursor the one before it gave, until `wanted()` are read or there are no more. */
export async function readPages<Page extends { nextCursor?: string | undefined }>(wanted: () => number, read: (cursor: string | undefined) => Promise<Page>): Promise<Page[]> {
  const pages = [await read(undefined)];
  for (let cursor = pages[0]?.nextCursor; cursor && pages.length < wanted(); cursor = pages.at(-1)?.nextCursor) pages.push(await read(cursor));
  return pages;
}

/** The issues with every sub-issue before its parent, else in their order. */
export function childrenFirst<I extends { id: string; parentId?: string | undefined }>(issues: I[]): I[] {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const depth = (issue: I): number => {
    const parent = issue.parentId === undefined ? undefined : byId.get(issue.parentId);
    return parent ? depth(parent) + 1 : 0;
  };
  return issues.map((issue) => ({ issue, depth: depth(issue) })).sort((a, b) => b.depth - a.depth).map(({ issue }) => issue);
}

/** The issues with every parent before its sub-issues (restoring from the trash: a sub-issue waits for its parent, ADR 0016). */
export const parentsFirst = <I extends { id: string; parentId?: string | undefined }>(issues: I[]): I[] => childrenFirst(issues).reverse();

/**
 * The issues of one list with each sub-issue right under its parent, when the parent is in the same list (Laws of UX: uniform
 * connectedness): `depth` counts the parents above it in the list, at most `max`. Issues whose parent is elsewhere keep their
 * place and depth 0; the order of the top-level issues, and of the sub-issues of one parent, is the list's own.
 */
export function nested<I extends { id: string; parentId?: string | undefined }>(issues: readonly I[], max = 3): { issue: I; depth: number }[] {
  const ids = new Set(issues.map((issue) => issue.id));
  const top = (issue: I) => issue.parentId === undefined || issue.parentId === issue.id || !ids.has(issue.parentId);
  const children = new Map<string, I[]>();
  for (const issue of issues) if (!top(issue) && issue.parentId !== undefined) children.set(issue.parentId, [...children.get(issue.parentId) ?? [], issue]);
  const out: { issue: I; depth: number }[] = [];
  const placed = new Set<string>();
  const place = (issue: I, depth: number) => {
    if (placed.has(issue.id)) return;
    placed.add(issue.id);
    out.push({ issue, depth: Math.min(depth, max) });
    for (const child of children.get(issue.id) ?? []) place(child, depth + 1);
  };
  for (const issue of issues) if (top(issue)) place(issue, 0);
  // A cycle (the server never sends one) still lists every issue once.
  for (const issue of issues) place(issue, 0);
  return out;
}
