import { useState } from "react";

type Loading = { isLoading: boolean; failureCount: number };

/** Whether one of the queries still has its first answer to come. One that failed once does not count: its part says so while it is asked again. */
export const stillLoading = (queries: Loading[]) => queries.some((query) => query.isLoading && query.failureCount === 0);

/**
 * True until all the queries have answered for the first time: a page drawn from several requests stays behind one loader and
 * then stands at once (ADR 0185). Never true again after that, so a part that asks anew cannot take away what someone types.
 */
export function useFirstLoad(...queries: Loading[]): boolean {
  const [opened, setOpened] = useState(false);
  const waits = !opened && stillLoading(queries);
  if (!opened && !waits) setOpened(true);
  return waits;
}
