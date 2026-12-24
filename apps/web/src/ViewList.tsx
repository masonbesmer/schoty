import type { components } from "@schoty/sdk";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ViewSharing } from "./BoardSettings.tsx";
import { api, check, data, message, requestKey, versionTag } from "./api.ts";
import { ask } from "./confirm.tsx";
import { usePageCommands } from "./CommandPalette.tsx";
import { Alert, useAction } from "./forms.tsx";
import { fieldGone } from "./grouping.ts";
import { projectOfView, useKey, useRefresh, useScope, useTypesOf, type SavedView } from "./issues.ts";
import { issueCount } from "./naming.ts";
import { copyColumns } from "./SaveView.tsx";
import { href, navigate, useRoute } from "./route.ts";
import { ViewHead, ViewOptions, type ViewChrome } from "./ProjectHeader.tsx";
import { IssueRows } from "./IssueRows.tsx";
import { Menu, copy, useMenuButton } from "./IssueMenu.tsx";
import { IssueTable } from "./IssueTable.tsx";
import { cardFieldsOf, defaultColumns, rowColumns } from "./display.ts";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter } from "./filters.ts";
import { SkeletonRows } from "./loading.tsx";
import { focusAfter, pageHeading } from "./focus.ts";
import { LoadMore } from "./LoadMore.tsx";

type Page = components["schemas"]["IssueQueryPage"];

/**
 * A board's or list view's "…" menu (ADR 0084): Edit columns and View settings for its editors, Duplicate (into a
 * personal view with the board's columns, then opened), Copy link, and Delete for those who may edit the view (not a
 * project's default board, which its project's Board page shows). New views come from View options → Save as view… (V21-9).
 */
export function ViewMenu({ view, editColumns = false, onEdit }: {
  view: SavedView; editColumns?: boolean | undefined; onEdit: (what: "columns" | "view") => void;
}) {
  const { workspace } = useScope();
  const menu = useMenuButton();
  const action = useAction();
  const refresh = useRefresh();
  const board = view.display.layout !== "list";
  const what = board ? "board" : "view";
  const name = board ? "Board actions" : "View actions";
  const items: { label: string; run: () => void; unavailable?: string | undefined }[] = [
    ...(editColumns ? [{ label: "Edit columns", run: () => { onEdit("columns"); } }] : []),
    ...(view.canEdit ? [{ label: "View settings", run: () => { onEdit("view"); } }] : []),
    { label: "Duplicate", unavailable: view.query ? undefined : "This view refers to things you can’t see.", run: () => void action.run(async () => {
      const copied = data(await api.POST("/workspaces/{workspace}/views/{view}/duplicate", {
        params: { path: { workspace, view: view.id }, header: { "Idempotency-Key": requestKey() } },
      }));
      // The duplicate endpoint does not copy a board's columns; copy them as Save as view… does (A06-5).
      if (board) {
        const source = data(await api.GET("/workspaces/{workspace}/views/{view}/columns", { params: { path: { workspace, view: view.id } } }));
        await copyColumns(workspace, source.columns, copied);
      }
      await refresh();
      navigate({ workspace, view: copied.id });
    }) },
    { label: board ? "Copy link to this board" : "Copy link to this view",
      run: () => { copy(new URL(href({ workspace, view: view.id }), location.origin).href, `Copied the link to ${view.name}.`); } },
    ...(view.canEdit && !view.projectDefault ? [{ label: board ? "Delete board" : "Delete view", run: () => {
      ask({ title: `Delete ${view.name}?`, detail: `The issues stay as they are; only this ${what} is removed. It can’t be restored from the app.`, action: "Delete" },
        () => void action.run(async () => {
          check(await api.DELETE("/workspaces/{workspace}/views/{view}", { params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(view.version) } } }));
          const project = projectOfView(view);
          navigate(project ? { workspace, project } : { workspace });
          await refresh();
          // The menu that asked is gone with the view: focus goes to the heading of the page shown next (A06-3).
          focusAfter(pageHeading);
        }));
    } }] : []),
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
export function ViewList({ view, chrome }: { view: SavedView; chrome?: ViewChrome | undefined }) {
  const { workspace } = useScope();
  const key = useKey();
  const [editing, setEditing] = useState(false);
  const projects = useViewProjects(view);
  const { chips, usable, filter, setChips } = useURLFilter(projects);
  const groupField = view.display.grouping === "field" ? view.display.groupFieldId : undefined;
  const groupTypes = useTypesOf(groupField ? projects : []).map((query) => query.data);
  const groupGone = groupField && fieldGone(groupTypes, groupField);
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
  const total = results.data?.pages[0]?.total ?? 0;
  const columns = view.display.columns.length > 0 ? view.display.columns : defaultColumns;
  const blocked = cardFieldsOf(view.display).includes("blocked");
  // Rows by default; `display=table` keeps the 2.0 table (ADR 0084). It is a URL choice, since the view's stored display has no such field.
  const route = useRoute();
  // ADR 0091's header (A06-7): View options beside the name, the view's actions on the right, the filter bar and count below.
  return <section aria-labelledby="view-title">
    <ViewHead top nav={chrome?.modes} title={<h1 id="view-title" className="view-page-name">{view.name}</h1>}
      tools={<ViewOptions>
        <fieldset className="choices"><legend>Display</legend>
          {([[undefined, "List"], ["table", "Table"]] as const).map(([value, label]) => <label key={label}>
            <input type="radio" name={`display-${view.id}`} checked={route.display === value} onChange={() => { navigate({ ...route, display: value }, true); }} /> {label}
          </label>)}
        </fieldset>
      </ViewOptions>}
      actions={<>{chrome?.extra}<ViewMenu view={view} onEdit={() => { setEditing(true); }} /></>}>
      <FilterBar chips={chips} onChange={setChips} base={view.query?.filter} saved={view.query?.filter} projects={projects}
        unavailable={view.query ? undefined : "This view’s filter uses something you can’t see or a custom field that was turned off, so it can’t be filtered here."}>
        <SaveToView view={view} chips={usable} />
      </FilterBar>
      {results.data && <span className="muted view-count">{items.length < total ? `Showing ${String(items.length)} of ${String(total)} issues` : issueCount(total)}</span>}
    </ViewHead>
    {groupGone && <p className="muted view-note">Not grouped: this view groups by {groupGone}.</p>}
    {results.error && <Alert>{message(results.error)}</Alert>}
    {results.isPending && <SkeletonRows label="Loading view…" />}
    {results.data && items.length === 0 && <p>{filter ? "No issues match these filters." : "No issues match this view."}</p>}
    {items.length > 0 && (route.display === "table"
      ? <IssueTable issues={items} columns={columns} fieldColumns={view.display.fieldColumns} grouping={view.display.grouping} groupFieldId={view.display.groupFieldId} label={view.name} blocked={blocked} partial={results.hasNextPage} />
      : <IssueRows issues={items} properties={view.display.columns.length > 0 ? view.display.columns : rowColumns} fieldColumns={view.display.fieldColumns} grouping={view.display.grouping}
        groupFieldId={view.display.groupFieldId} label={view.name} blocked={blocked} partial={results.hasNextPage} />)}
    <LoadMore query={results} rows=".issue-rows .row-title > a, .issues .title-cell a" />
    {editing && <ViewSharing view={view} onClose={() => { setEditing(false); }} />}
  </section>;
}
