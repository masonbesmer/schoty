import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ViewSharing } from "./BoardSettings.tsx";
import { api, data, message, pages, requestKey } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { isOrgAdmin, priorityLabel, statusName, typeName, useKey, useScope, type Issue, type ProjectIssueType, type SavedView } from "./issues.ts";
import { href, navigate } from "./route.ts";

type Column = components["schemas"]["ViewDisplay"]["columns"][number];
type Page = components["schemas"]["IssueQueryPage"];
export const defaultColumns: Column[] = ["key", "title", "type", "status", "priority", "due-date"];
export const columnLabel: Record<Column, string> = {
  key: "Key", title: "Title", type: "Type", status: "Status", priority: "Priority", assignees: "Assignees",
  labels: "Labels", "start-date": "Start", "due-date": "Due", "updated-at": "Updated",
};
const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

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
  const { org, role, user, projects } = useScope();
  const key = useKey();
  const ids = [...new Set(issues.map((issue) => issue.projectId))];
  const types = useQueries({
    queries: ids.map((project) => ({
      queryKey: key("project-types", project), staleTime: 60_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/orgs/{org}/projects/{project}/issue-types", { params: { path: { org, project } }, signal })).items,
    })),
  });
  const labels = useQueries({
    queries: ids.map((project) => ({
      queryKey: key("labels", project),
      queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/labels", {
        params: { path: { org }, query: { projectId: project, ...(cursor && { cursor }) } }, signal,
      }))),
    })),
  });
  // Member names are only listed to admins; others see "You" and a short reference.
  const members = useQuery({
    queryKey: key("admin", "members"), enabled: isOrgAdmin(role),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/members", { params: { path: { org }, query: cursor ? { cursor } : {} }, signal }))),
  });
  const typesOf = (project: string): ProjectIssueType[] | undefined => types[ids.indexOf(project)]?.data;
  const labelName = new Map(labels.flatMap((q) => q.data ?? []).map((l) => [l.id, l.name]));
  const person = (id: string) => id === user ? "You" : members.data?.find((m) => m.userId === id)?.displayName ?? `Person ${id.slice(-4)}`;
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? "Project";
  return { typesOf, labelName, person, projectName };
}

type Group = { key: string; label: string; order: string; issues: Issue[] };

function groupIssues(issues: Issue[], grouping: SavedView["display"]["grouping"], names: ReturnType<typeof useNames>): Group[] {
  const groups = new Map<string, Group>();
  const add = (key: string, label: string, order: string, issue: Issue) => {
    const group = groups.get(key) ?? { key, label, order, issues: [] };
    group.issues.push(issue);
    groups.set(key, group);
  };
  for (const issue of issues) {
    switch (grouping) {
      case "status": add(`${issue.projectId}:${issue.status}`, statusName(names.typesOf(issue.projectId), issue), statusName(names.typesOf(issue.projectId), issue), issue); break;
      case "priority": add(issue.priority, priorityLabel[issue.priority] ?? issue.priority, String(priorityRank[issue.priority] ?? 9), issue); break;
      case "project": add(issue.projectId, names.projectName(issue.projectId), names.projectName(issue.projectId), issue); break;
      case "assignee":
        if (issue.assigneeIds.length === 0) add("none", "No assignee", "￿", issue);
        for (const id of issue.assigneeIds) add(id, names.person(id), names.person(id), issue);
        break;
      case "label":
        if (issue.labelIds.length === 0) add("none", "No label", "￿", issue);
        for (const id of issue.labelIds) add(id, names.labelName.get(id) ?? "Label", names.labelName.get(id) ?? "Label", issue);
        break;
      default: add("all", "", "", issue);
    }
  }
  return [...groups.values()].sort((a, b) => a.order.localeCompare(b.order));
}

function Cell({ column, issue, names }: { column: Column; issue: Issue; names: ReturnType<typeof useNames> }) {
  const { org, projects } = useScope();
  switch (column) {
    case "key": return <td><code>{issue.key}</code></td>;
    case "title": return <td><a href={href({ org, issue: issue.key })} onClick={(event) => {
      event.preventDefault();
      navigate({ org, project: projects.find((p) => p.id === issue.projectId)?.id, issue: issue.key });
    }}>{issue.title}</a></td>;
    case "type": return <td>{typeName(names.typesOf(issue.projectId), issue.type)}</td>;
    case "status": return <td>{statusName(names.typesOf(issue.projectId), issue)}</td>;
    case "priority": return <td>{priorityLabel[issue.priority]}</td>;
    case "assignees": return <td>{issue.assigneeIds.map(names.person).join(", ") || "—"}</td>;
    case "labels": return <td>{issue.labelIds.map((id) => names.labelName.get(id) ?? "Label").join(", ") || "—"}</td>;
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
  const results = useInfiniteQuery({
    queryKey: key("issues", "view", view.id, view.version),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: Page) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<Page> => data(await api.GET("/orgs/{org}/views/{view}/results", {
      params: { path: { org, view: view.id }, query: { limit: 100, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const names = useNames(items);
  const columns = view.display.columns.length > 0 ? view.display.columns : defaultColumns;
  const groups = groupIssues(items, view.display.grouping, names);
  return <section aria-labelledby="view-title">
    <div className="section-head">
      <h2 id="view-title">{view.name}</h2>
      <span className="actions">
        {view.canEdit && <button className="secondary" onClick={() => { setEditing(true); }}>View settings</button>}
        <DuplicateView view={view} />
      </span>
    </div>
    {results.data && <p className="muted">{results.data.pages[0]?.total ?? 0} issues</p>}
    {results.error && <Alert>{message(results.error)}</Alert>}
    {results.isPending && <p role="status">Loading view…</p>}
    {results.data && items.length === 0 && <p>No issues match this view.</p>}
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
