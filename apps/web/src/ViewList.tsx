import type { components } from "@schoty/sdk";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ViewSharing } from "./BoardSettings.tsx";
import { api, data, message, requestKey } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, type SavedView } from "./issues.ts";
import { navigate } from "./route.ts";
import { IssueTable } from "./IssueTable.tsx";
import { cardFieldsOf, defaultColumns } from "./display.ts";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter } from "./filters.ts";

type Page = components["schemas"]["IssueQueryPage"];

/** Duplicates a view the caller can read into a personal view and opens it. */
export function DuplicateView({ view }: { view: SavedView }) {
  const { workspace } = useScope();
  const action = useAction();
  return <>
    <button type="button" className="secondary" disabled={action.busy || !view.query} title={view.query ? undefined : "This view refers to things you can’t see."}
      onClick={() => void action.run(async () => {
        const copy = data(await api.POST("/workspaces/{workspace}/views/{view}/duplicate", {
          params: { path: { workspace, view: view.id }, header: { "Idempotency-Key": requestKey() } },
        }));
        navigate({ workspace, view: copy.id });
      })}>Duplicate</button>
    <Alert>{action.error}</Alert>
  </>;
}

/** A saved view shown as a list, grouped and with the columns the view stores. */
export function ViewList({ view }: { view: SavedView }) {
  const { workspace } = useScope();
  const key = useKey();
  const [editing, setEditing] = useState(false);
  const { chips, filter, setChips } = useURLFilter();
  const projects = useViewProjects(view);
  // With URL chips the view's own query is sent with them added, so the list equals a direct issues/query call.
  const results = useInfiniteQuery({
    queryKey: key("issues", "view", view.id, view.version, filter),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: Page) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const query = { limit: 100, ...(pageParam && { cursor: pageParam }) };
      if (filter && view.query) {
        return data(await api.POST("/workspaces/{workspace}/issues/query", {
          params: { path: { workspace }, query }, signal, body: withFilter(view.query, combine(view.query.filter, filter)),
        }));
      }
      return data(await api.GET("/workspaces/{workspace}/views/{view}/results", { params: { path: { workspace, view: view.id }, query }, signal }));
    },
  });
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = view.display.columns.length > 0 ? view.display.columns : defaultColumns;
  return <section aria-labelledby="view-title">
    <div className="section-head">
      <h2 id="view-title">{view.name}</h2>
      <span className="actions">
        {view.canEdit && <button className="secondary" onClick={() => { setEditing(true); }}>View settings</button>}
        <DuplicateView view={view} />
      </span>
    </div>
    <FilterBar chips={chips} onChange={setChips} base={view.query?.filter} projects={projects}
      unavailable={view.query ? undefined : "This view refers to things you can’t see, so it can’t be filtered."}>
      <SaveToView view={view} chips={chips} />
    </FilterBar>
    {results.data && <p className="muted">{results.data.pages[0]?.total ?? 0} issues</p>}
    {results.error && <Alert>{message(results.error)}</Alert>}
    {results.isPending && <p role="status">Loading view…</p>}
    {results.data && items.length === 0 && <p>{filter ? "No issues match these filters." : "No issues match this view."}</p>}
    {items.length > 0 && <IssueTable issues={items} columns={columns} grouping={view.display.grouping} groupFieldId={view.display.groupFieldId} label={view.name}
      blocked={cardFieldsOf(view.display).includes("blocked")} />}
    {results.hasNextPage && <button className="secondary" disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>Load more</button>}
    {editing && <ViewSharing view={view} onClose={() => { setEditing(false); }} />}
  </section>;
}
