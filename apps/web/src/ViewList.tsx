import type { components } from "@schoty/sdk";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ViewSharing } from "./BoardSettings.tsx";
import { api, data, message, requestKey } from "./api.ts";
import { usePageCommands } from "./CommandPalette.tsx";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, type SavedView } from "./issues.ts";
import { href, navigate, useRoute } from "./route.ts";
import { ViewOptions } from "./Popover.tsx";
import { IssueRows } from "./IssueRows.tsx";
import { Menu, copy, useMenuButton } from "./IssueMenu.tsx";
import { IssueTable } from "./IssueTable.tsx";
import { cardFieldsOf, defaultColumns, rowColumns } from "./display.ts";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter } from "./filters.ts";

type Page = components["schemas"]["IssueQueryPage"];

/**
 * A board's or list view's "…" menu (ADR 0084): Edit columns and View settings for its editors, Duplicate (into a
 * personal view, then opened), Copy link and, on a project's Board page, New project board.
 */
export function ViewMenu({ view, editColumns = false, onEdit, onNewBoard }: {
  view: SavedView; editColumns?: boolean | undefined; onEdit: (what: "columns" | "view") => void; onNewBoard?: (() => void) | undefined;
}) {
  const { workspace } = useScope();
  const menu = useMenuButton();
  const action = useAction();
  const board = view.display.layout !== "list";
  const name = board ? "Board actions" : "View actions";
  const items: { label: string; run: () => void; unavailable?: string | undefined }[] = [
    ...(editColumns ? [{ label: "Edit columns", run: () => { onEdit("columns"); } }] : []),
    ...(view.canEdit ? [{ label: "View settings", run: () => { onEdit("view"); } }] : []),
    { label: "Duplicate", unavailable: view.query ? undefined : "This view refers to things you can’t see.", run: () => void action.run(async () => {
      const copied = data(await api.POST("/workspaces/{workspace}/views/{view}/duplicate", {
        params: { path: { workspace, view: view.id }, header: { "Idempotency-Key": requestKey() } },
      }));
      navigate({ workspace, view: copied.id });
    }) },
    { label: board ? "Copy link to this board" : "Copy link to this view",
      run: () => { copy(new URL(href({ workspace, view: view.id }), location.origin).href, `Copied the link to ${view.name}.`); } },
    ...(onNewBoard ? [{ label: "New project board", run: onNewBoard }] : []),
  ];
  usePageCommands(items.filter((item) => !item.unavailable).map((item) => ({ id: `page:${item.label}`, group: board ? "This board" : "This view", label: item.label, run: item.run })));
  return <>
    <button {...menu.props} className="quiet menu-button" aria-label={name} disabled={action.busy}>…</button>
    {menu.at && <Menu label={name} at={menu.at} trigger={menu.button} onClose={menu.close}>
      {items.map((item) => <button key={item.label} type="button" role="menuitem" tabIndex={-1} aria-disabled={item.unavailable ? true : undefined} title={item.unavailable}
        onClick={() => { if (item.unavailable) return; menu.close(true); item.run(); }}>{item.label}</button>)}
    </Menu>}
    <Alert>{action.error}</Alert>
  </>;
}

/** A saved view shown as a list, grouped and with the columns the view stores. */
export function ViewList({ view }: { view: SavedView }) {
  const { workspace } = useScope();
  const key = useKey();
  const [editing, setEditing] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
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
  const blocked = cardFieldsOf(view.display).includes("blocked");
  // Rows by default; `display=table` keeps the 2.0 table (ADR 0084). It is a URL choice, since the view's stored display has no such field.
  const route = useRoute();
  return <section aria-labelledby="view-title">
    <h2 id="view-title">{view.name}</h2>
    <div className="view-toolbar">
      <FilterBar chips={chips} onChange={setChips} base={view.query?.filter} projects={projects}
        unavailable={view.query ? undefined : "This view refers to things you can’t see, so it can’t be filtered."}>
        <SaveToView view={view} chips={chips} />
      </FilterBar>
      {results.data && <span className="muted">{results.data.pages[0]?.total ?? 0} issues</span>}
      <ViewOptions>
        <fieldset className="choices"><legend>Display</legend>
          {([[undefined, "List"], ["table", "Table"]] as const).map(([value, label]) => <label key={label}>
            <input type="radio" name={`display-${view.id}`} checked={route.display === value} onChange={() => { navigate({ ...route, display: value }, true); }} /> {label}
          </label>)}
        </fieldset>
      </ViewOptions>
      <ViewMenu view={view} onEdit={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setEditing(true); }} />
    </div>
    {results.error && <Alert>{message(results.error)}</Alert>}
    {results.isPending && <p role="status">Loading view…</p>}
    {results.data && items.length === 0 && <p>{filter ? "No issues match these filters." : "No issues match this view."}</p>}
    {items.length > 0 && (route.display === "table"
      ? <IssueTable issues={items} columns={columns} grouping={view.display.grouping} groupFieldId={view.display.groupFieldId} label={view.name} blocked={blocked} />
      : <IssueRows issues={items} properties={view.display.columns.length > 0 ? view.display.columns : rowColumns} grouping={view.display.grouping}
        groupFieldId={view.display.groupFieldId} label={view.name} blocked={blocked} />)}
    {results.hasNextPage && <button className="secondary" disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>Load more</button>}
    {editing && <ViewSharing view={view} onClose={() => { flushSync(() => { setEditing(false); }); opener.current?.focus(); }} />}
  </section>;
}
