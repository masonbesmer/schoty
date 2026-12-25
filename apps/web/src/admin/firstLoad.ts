import { useState } from "react";
import { useOverdue } from "../settled.ts";

type Loading = { isLoading: boolean; failureCount: number };

/** Whether one of the queries still has its first answer to come. One that failed once does not count: its part says so while it is asked again. */
export const stillLoading = (queries: Loading[]) => queries.some((query) => query.isLoading && query.failureCount === 0);

/**
 * True until all the queries have answered for the first time: a page drawn from several requests stays behind one loader and
 * then stands at once (ADR 0185). Never true again after that, so a part that asks anew cannot take away what someone types.
 * A request that does not answer at all holds the page no longer than names do (`LOOKUP_LIMIT_MS`): its part has a loader of its own.
 */
export function useFirstLoad(...queries: Loading[]): boolean {
  const [opened, setOpened] = useState(false);
  const loading = !opened && stillLoading(queries);
  const overdue = useOverdue(loading ? ["page"] : []);
  const waits = loading && !overdue;
  if (!opened && !waits) setOpened(true);
  return waits;
}
