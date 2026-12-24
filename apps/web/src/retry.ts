import type { QueryClient } from "@tanstack/react-query";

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
