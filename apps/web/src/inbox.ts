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
