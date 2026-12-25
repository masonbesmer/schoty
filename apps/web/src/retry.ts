import type { Query, QueryClient } from "@tanstack/react-query";
import { isAhead, whenHere } from "./route.ts";

/**
 * Asks again for data that did not arrive, and keeps saying so meanwhile. A query without data forgets its error as soon as it
 * is asked again, so the page would take away the message and its button (and the keyboard's focus with it) for a loader, and
 * bring them back if it fails again. Here the queries that `ask` starts keep their error until the answer is there; `isFetching`
 * says that they are at it.
 */
export function retryInPlace(client: QueryClient | undefined, ask: () => unknown) {
  const failed = (client?.getQueryCache().getAll() ?? []).filter((query) => query.state.status === "error" && query.state.data === undefined)
    .map((query) => ({ query, error: query.state.error }));
  ask();
  for (const { query, error } of failed) {
    if (query.state.status === "pending" && query.state.fetchStatus !== "idle") query.setState({ ...query.state, status: "error", error });
  }
}

/**
 * The same for a read that is asked again by itself (a live event, the window comes back): what could not be read says so until
 * the answer is there, and does not go for a loader and come back, with the focus, each time (REV Y1-C2). For every read of the
 * client that a page is showing. A page that is opened anew asks as if for the first time.
 */
export function keepFailures(client: QueryClient) {
  const failures = new WeakMap<Query, Error>();
  client.getQueryCache().subscribe((event) => {
    const query = event.query as Query;
    if (event.type === "observerAdded" && query.getObserversCount() === 1) failures.delete(query);
    if (event.type !== "updated") return;
    if (event.action.type === "error" && query.state.data === undefined && query.state.error) failures.set(query, query.state.error);
    else if (event.action.type === "success") failures.delete(query);
    const error = failures.get(query);
    if (event.action.type === "fetch" && error && query.state.status === "pending") query.setState({ ...query.state, status: "error", error });
  });
}

/**
 * A page that is being left stays as it was: what it shows may be gone, that may be why it is left (a view that was deleted), and it
 * would say so for the moment it is still there (Y3-C3). A read that fails while the address is ahead of the page keeps what it
 * had, and is asked again if something still shows it once the next page stands or the opening was called off.
 */
export function keepLeaving(client: QueryClient) {
  const again = new Set<Query>();
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "error" || !isAhead()) return;
    const query = event.query as Query;
    // After the others that hear of it: what the reader may no longer see is dropped at once (realtime.tsx), and stays dropped.
    queueMicrotask(() => {
      if (query.state.status !== "error" || query.state.data === undefined) return;
      query.setState({ ...query.state, status: "success", error: null });
      if (again.size === 0) whenHere(() => {
        const late = [...again];
        again.clear();
        for (const item of late) if (item.isActive()) void client.invalidateQueries({ queryKey: item.queryKey, exact: true });
      });
      again.add(query);
    });
  });
}
