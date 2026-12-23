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
