/**
 * Notifications grouped for the inbox (A17-13): a run of `least` or more in a row by the same person, of the same kind,
 * each within `within` milliseconds of the run's first (an import or a bulk edit), is one group; the rest stay alone.
 * The order is kept (newest first, as listed).
 */
export function groupNotifications<T extends { actorId: string; kind: string; createdAt: string }>(items: T[], within = 5 * 60_000, least = 3): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    const first = run?.[0];
    if (run && first && first.actorId === item.actorId && first.kind === item.kind
      && Math.abs(Date.parse(first.createdAt) - Date.parse(item.createdAt)) <= within) run.push(item);
    else runs.push([item]);
  }
  return runs.flatMap((run) => run.length >= least ? [run] : run.map((item) => [item]));
}

/** A run's issues in order, each once: its unread notification stands for it when it has one, else its newest. */
export function distinctIssues<T extends { issueId: string; readAt?: string | undefined }>(group: T[]): T[] {
  const issues = new Map<string, T>();
  for (const item of group) {
    const kept = issues.get(item.issueId);
    if (!kept || (kept.readAt && !item.readAt)) issues.set(item.issueId, item);
  }
  return [...issues.values()];
}

/**
 * Notifications marked read or unread at once, before the server answers (Doherty threshold, Flow): `ids` take the new state;
 * in a list of unread ones only (`unreadOnly`), those marked read leave it. The first page's counts follow, so the summary agrees.
 */
export function markInPages<P extends { items: { id: string; readAt?: string | undefined }[]; unreadCount: number; kindUnreadCount?: number | undefined }>(
  pages: P[], ids: ReadonlySet<string>, read: boolean, unreadOnly: boolean, now: string,
): P[] {
  type Item = P["items"][number];
  const changed = pages.flatMap((page) => page.items).filter((item) => ids.has(item.id) && Boolean(item.readAt) !== read).length;
  const delta = read ? -changed : changed;
  return pages.map((page, at) => {
    const items = page.items.flatMap((item): Item[] => {
      if (!ids.has(item.id)) return [item];
      if (read && unreadOnly) return [];
      const rest = { ...item };
      delete rest.readAt;
      return [read ? { ...rest, readAt: now } : rest];
    });
    if (at !== 0) return { ...page, items };
    return { ...page, items, unreadCount: Math.max(0, page.unreadCount + delta),
      ...(page.kindUnreadCount !== undefined && { kindUnreadCount: Math.max(0, page.kindUnreadCount + delta) }) };
  });
}

/**
 * My work's assigned issues, each once and most urgent first (Pareto, serial position): overdue, then those in progress
 * (`active`), then the rest by due date. An overdue issue in progress stays overdue: that is what needs the person.
 */
export function workBuckets<T>(d: { overdue: T[]; dueToday: T[]; upcoming: T[]; later: T[] }, active: (issue: T) => boolean) {
  const rest = (list: T[]) => list.filter((issue) => !active(issue));
  return { overdue: d.overdue, active: [...d.dueToday, ...d.upcoming, ...d.later].filter(active), today: rest(d.dueToday), week: rest(d.upcoming), later: rest(d.later) };
}

/** What is in `items` and was not among `before`: what arrived since the list was last drawn, to cue (selective attention). */
export const arrived = <T extends { id: string }>(before: ReadonlySet<string> | undefined, items: readonly T[]): T[] =>
  before === undefined ? [] : items.filter((item) => !before.has(item.id));
