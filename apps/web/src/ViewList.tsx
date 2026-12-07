import type { components } from "@schoty/sdk";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ViewSharing } from "./BoardSettings.tsx";
import { api, data, message, requestKey } from "./api.ts";
import { Alert, Checklist, useAction } from "./forms.tsx";
import { statusName, useKey, useLabelsOf, usePeople, useScope, useTypesOf, type Issue, type ProjectIssueType, type SavedView } from "./issues.ts";
import { IssueStatus, PriorityLabel, TypeLabel } from "./Badges.tsx";
import { groupIssues, groupableFields, type Names } from "./grouping.ts";
import { href, navigate } from "./route.ts";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter } from "./filters.ts";

type Column = components["schemas"]["ViewDisplay"]["columns"][number];
type Page = components["schemas"]["IssueQueryPage"];
export const defaultColumns: Column[] = ["key", "title", "type", "status", "priority", "due-date"];
export const columnLabel: Record<Column, string> = {
  key: "Key", title: "Title", type: "Type", status: "Status", priority: "Priority", assignees: "Assignees",
  labels: "Labels", "start-date": "Start", "due-date": "Due", "updated-at": "Updated",
};

/** Duplicates a view the caller can read into a personal view and opens it. */
export function DuplicateView({ view }: { view: SavedView }) {
  const { org } = useScope();
  const action = useAction();
  return <>
    <button type="button" className="secondary" disabled={action.busy || !view.query} title={view.query ? undefined : "This view refers to things you can’t see."}
      onClick={() => void action.run(async () => {
        const copy = data(await api.POST("/orgs/{org}/views/{view}/duplicate", {
          params: { path: { org, view: view.id }, header: { "Idempotency-Key": requestKey() } },
        }));
        navigate({ org, view: copy.id });
      })}>Duplicate</button>
    <Alert>{action.error}</Alert>
  </>;
}

function useNames(issues: Issue[]) {
  const { user, projects } = useScope();
  const ids = [...new Set(issues.map((issue) => issue.projectId))];
  const types = useTypesOf(ids);
  const labels = useLabelsOf(ids);
  const people = usePeople(ids);
  const typesOf = (project: string): ProjectIssueType[] | undefined => types[ids.indexOf(project)]?.data;
  const labelName = new Map(labels.flatMap((q) => q.data ?? []).map((l) => [l.id, l.name]));
  const names: Names = {
    status: (issue) => statusName(typesOf(issue.projectId), issue),
    project: (id) => projects.find((p) => p.id === id)?.name ?? "Project",
    person: (id) => id === user ? "You" : people.get(id) ?? `Person ${id.slice(-4)}`,
    label: (id) => labelName.get(id) ?? "Label",
  };
  return { ...names, typesOf, fields: groupableFields(types.map((q) => q.data)) };
}

function Cell({ column, issue, names }: { column: Column; issue: Issue; names: ReturnType<typeof useNames> }) {
  const { org, projects } = useScope();
  switch (column) {
    case "key": return <td><code>{issue.key}</code></td>;
    case "title": return <td><a href={href({ org, issue: issue.key })} onClick={(event) => {
      event.preventDefault();
      navigate({ org, project: projects.find((p) => p.id === issue.projectId)?.id, issue: issue.key });
    }}>{issue.title}</a> <Checklist checklist={issue.checklist} /></td>;
    case "type": return <td><TypeLabel types={names.typesOf(issue.projectId)} type={issue.type} /></td>;
    case "status": return <td><IssueStatus types={names.typesOf(issue.projectId)} issue={issue} /></td>;
    case "priority": return <td><PriorityLabel priority={issue.priority} /></td>;
    case "assignees": return <td>{issue.assigneeIds.map(names.person).join(", ") || "—"}</td>;
    case "labels": return <td>{issue.labelIds.map(names.label).join(", ") || "—"}</td>;
    case "start-date": return <td>{issue.startDate ?? "—"}</td>;
    case "due-date": return <td>{issue.dueDate ?? "—"}</td>;
    case "updated-at": return <td><time dateTime={issue.updatedAt}>{new Date(issue.updatedAt).toLocaleDateString()}</time></td>;
  }
}

/** A saved view shown as a list, grouped and with the columns the view stores. */
export function ViewList({ view }: { view: SavedView }) {
  const { org } = useScope();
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
        return data(await api.POST("/orgs/{org}/issues/query", {
          params: { path: { org }, query }, signal, body: withFilter(view.query, combine(view.query.filter, filter)),
        }));
      }
      return data(await api.GET("/orgs/{org}/views/{view}/results", { params: { path: { org, view: view.id }, query }, signal }));
    },
  });
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const names = useNames(items);
  const columns = view.display.columns.length > 0 ? view.display.columns : defaultColumns;
  const groups = groupIssues(items, view.display.grouping, names, names.fields.find((field) => field.id === view.display.groupFieldId));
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
    {groups.map((group) => <section key={group.key} className="view-group" aria-label={group.label || view.name}>
      {group.label && <h3>{group.label} <span className="muted">{group.issues.length}</span></h3>}
      <table className="issues">
        <thead><tr>{columns.map((c) => <th key={c} scope="col">{columnLabel[c]}</th>)}</tr></thead>
        <tbody>{group.issues.map((issue) => <tr key={issue.id}>{columns.map((c) => <Cell key={c} column={c} issue={issue} names={names} />)}</tr>)}</tbody>
      </table>
    </section>)}
    {results.hasNextPage && <button className="secondary" disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>Load more</button>}
    {editing && <ViewSharing view={view} onClose={() => { setEditing(false); }} />}
  </section>;
}
