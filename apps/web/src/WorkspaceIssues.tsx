import { useInfiniteQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, data } from "./api.ts";
import { FilterBar, useURLFilter } from "./FilterBar.tsx";
import { combine, paramFromChips, type IssueFilter } from "./filters.ts";
import { fieldError, Form, FormError, useAction } from "./forms.tsx";
import { ModeSwitch, modeFilter, type Mode } from "./IssueList.tsx";
import { IssueRows } from "./IssueRows.tsx";
import { useNamesSettled } from "./IssueTable.tsx";
import { EmptyState, focusFilter } from "./EmptyState.tsx";
import { LoadFailed, NamesMissing } from "./LoadFailed.tsx";
import { may } from "./may.ts";
import { NoProjects } from "./NoProjects.tsx";
import { isWorkspaceAdmin, useKey, useScope, type Issue } from "./issues.ts";
import { ViewHead, ViewOptions } from "./ProjectHeader.tsx";
import { follow, href, navigate, useRoute } from "./route.ts";
import { useLookups, useStands } from "./settled.ts";
import { Stays, useStill } from "./keep.tsx";
import { tip } from "./tooltip.ts";
import { parseSort, sortLabel, sorts } from "./display.ts";
import "./css/board.css";
import { issueCount } from "./naming.ts";
import { Loading, PageLoading, SkeletonRows } from "./loading.tsx";
import { announce } from "./announce.tsx";
import { focusAfter } from "./focus.ts";
import { LoadMore } from "./LoadMore.tsx";
import { labelTone } from "./Badges.tsx";
import { Dot } from "./PropertyChip.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";

type IssuePage = { items: Issue[]; nextCursor?: string | undefined; total?: number | undefined };

/**
 * My issues and All issues (ADR 0091): every readable project's issues, or only those assigned to the
 * user, under the project header with the filter chips, the sort and All · Active · Backlog, grouped by status category.
 */
export function WorkspaceIssues({ mine }: { mine: boolean }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const route = useRoute();
  const mode: Mode = route.mode ?? "all";
  // Across projects the newest issues lead (P04-011); a project's list keeps its own order.
  const sortKey = parseSort(route.sort) ?? "newest";
  const { chips, filter, setChips } = useURLFilter(projects.map((item) => item.id));
  const base: IssueFilter | undefined = mine ? { kind: "assigned-to-me" } : undefined;
  const query = combine(combine(base, modeFilter[mode]), filter);
  // Without a project nothing can be listed, filtered or sorted: the page says so and offers the first step (R08b-3).
  const none = projects.length === 0;
  const issues = useInfiniteQuery({
    enabled: !none,
    queryKey: key("issues", "workspace", mine ? "mine" : "all", mode, sortKey, filter),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 50, childCounts: true, ...(pageParam && { cursor: pageParam }) } }, signal,
      body: { ...(query && { filter: query }), sort: sorts[sortKey] },
    })),
  });
  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
  const total = issues.data?.pages[0]?.total ?? items.length;
  const title = mine ? "My issues" : "All issues";
  // The rows are grouped by status category, which the issue types of their projects name: the skeleton stays until those
  // of the first page have answered, so rows are not drawn under one placeholder group and then regrouped (R02-5).
  const { settled, missing } = useNamesSettled(issues.data?.pages[0]?.items.map((issue) => issue.projectId), JSON.stringify([mine, mode, sortKey, filter]));
  const drawn = issues.data !== undefined && settled;
  const waiting = !none && !issues.error && !drawn;
  // The rows stay while another mode, sort or filter is read.
  const stands = useStands(drawn, issues.error !== null);
  const clearFilters = () => { setChips([]); focusFilter(); };
  // `data-list` puts the header and the list in the page column from the first frame, whatever is under the header (lists.css).
  return <section aria-labelledby="workspace-issues-title" data-list="table" {...useStill(waiting && stands)}>
    <ViewHead top title={<h1 id="workspace-issues-title" className="view-project">{title}</h1>}
      tools={!none && <ViewOptions>
        <label className="field"><span>Sort</span>
          <select value={sortKey} onChange={(event) => { navigate({ ...route, sort: event.target.value === "newest" ? undefined : event.target.value }, true); }}>
            {Object.entries(sortLabel).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
      </ViewOptions>}>
      {!none && <><FilterBar chips={chips} onChange={setChips} base={base} projects={projects.map((item) => item.id)}
        sort={route.sort && parseSort(route.sort) ? { label: sortLabel[sortKey], clear: () => { navigate({ ...route, sort: undefined }, true); } } : undefined} />
      <Stays ready={!waiting || !stands}>{drawn && <span className="muted view-count">{items.length < total ? `Showing ${String(items.length)} of ${String(total)} issues` : issueCount(total)}</span>}</Stays>
      <ModeSwitch mode={mode} /></>}
    </ViewHead>
    <h2 className="visually-hidden">Issue list</h2>
    {none && <NoProjects />}
    <Stays ready={!waiting || !stands}>{drawn && <NamesMissing missing={missing} />}</Stays>
    {issues.error && <LoadFailed what="The issues" error={issues.error} onRetry={() => issues.refetch()} busy={issues.isFetching} />}
    {waiting && (stands ? <Loading className="visually-hidden">Loading issues…</Loading> : <SkeletonRows label="Loading issues…" table />)}
    <Stays ready={!waiting || !stands}>
    {drawn && !issues.error && items.length === 0 && (filter
      ? <EmptyState icon="issues" title="No issues match these filters." action={<button type="button" className="secondary" onClick={clearFilters}>Clear filters</button>}>
        Change the filters, or clear them to see every issue.</EmptyState>
      : mode === "active" ? <EmptyState icon="issues" title="No active issues.">Issues in a To do or In progress status show here.</EmptyState>
      : mode === "backlog" ? <EmptyState icon="backlog" title="No issues in the backlog.">New issues wait in their project’s backlog until they are moved to its board.</EmptyState>
      : mine ? <EmptyState icon="my-issues" title="Nothing is assigned to you.">Issues assigned to you in any project show here.</EmptyState>
      : <EmptyState icon="all-issues" title="No issues yet.">The issues of every project you can open show here.</EmptyState>)}
    {drawn && items.length > 0 && <IssueRows layout="table" severalProjects={projects.length > 1} issues={items} grouping="status" categories label={title} partial={issues.hasNextPage} />}
    {drawn && <LoadMore query={issues} rows=".issue-rows .row-title > a" left={Math.min(50, Math.max(0, total - items.length))} />}
    </Stays>
  </section>;
}

type Label = { id: string; name: string; projectId?: string | undefined };

/** Labels (ADR 0091): the workspace's labels and each project's, with a form to add one. */
export function Labels() {
  const { workspace, projects, role } = useScope();
  const key = useKey();
  const client = useQueryClient();
  // Workspace owners and administrators add workspace labels, offered in every project, and that is their default (QA A17-3);
  // others may add labels only to projects they manage.
  const admin = isWorkspaceAdmin(role);
  const scopes = [...(admin ? [{ id: "", name: "Workspace (every project)" }] : []), ...projects.filter((item) => may(item).configure).map((item) => ({ id: item.id, name: item.name }))];
  const lists = useQueries({ queries: projects.map((project) => ({
    queryKey: key("labels", project.id),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const all: Label[] = [];
      let cursor: string | undefined;
      do {
        const page = data(await api.GET("/workspaces/{workspace}/labels", { params: { path: { workspace }, query: { projectId: project.id, ...(cursor && { cursor }) } }, signal }));
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    },
    staleTime: 60_000,
  })) });
  // The page is drawn once every project has answered, so no group arrives above another (R11-6). Once: a project created
  // later adds a list that waits, which must not take the page and a half-typed name away.
  const { settled } = useLookups(lists);
  const failed = lists.filter((list) => list.isError);
  /** Labels that were never read: the page may then not say there are none, nor offer to add one that may exist (R10-10). */
  const missing = failed.some((list) => !list.data);
  const loaded = lists.flatMap((list) => list.data ?? []);
  const shared = [...new Map(loaded.filter((label) => !label.projectId).map((label) => [label.id, label])).values()];
  const groups = [{ id: "", name: "Workspace", labels: shared },
    ...projects.map((project, at) => ({ id: project.id, name: project.name, labels: (lists[at]?.data ?? []).filter((label) => label.projectId === project.id) }))];
  const [name, setName] = useState("");
  const [scope, setScope] = useState(scopes[0]?.id ?? "");
  const action = useAction();
  return <section aria-labelledby="labels-title">
    <ViewHead top title={<h1 id="labels-title" className="view-project">Labels</h1>} />
    {!settled ? <PageLoading shape="list" rows={6}>Loading labels…</PageLoading> : <>
    {failed.length > 0 && <LoadFailed what="The labels" error={failed[0]?.error} onRetry={() => Promise.all(failed.map((list) => list.refetch()))} busy={failed.some((list) => list.isFetching)} />}
    {missing ? null : scopes.length === 0 ? <p className="notice">Managers add labels to their projects, and workspace owners and admins add labels for every project. You don’t manage a project here.</p> : <>
    <Form className="labels-new" action={action} fieldset={false} submit={() => {
      void action.run(async () => {
        if (!name.trim()) throw fieldError("Enter a name for the label.", "name");
        data(await api.POST("/workspaces/{workspace}/labels", { params: { path: { workspace } },
          body: { name: name.trim(), ...(scope && { projectId: scope }) } }));
        setName("");
        await client.invalidateQueries({ queryKey: key("labels") });
        announce(`Added label ${name.trim()} to ${scopes.find((item) => item.id === scope)?.name ?? "the workspace"}.`);
        // The field takes focus, ready for the next label.
        focusAfter("new-label");
      });
    }}>
      <label className="field"><span>New label</span><input id="new-label" name="name" value={name} required maxLength={100} onChange={(event) => { setName(event.target.value); }} /></label>
      {/* The workspace and every project the reader manages: searchable, the last ones used first (choice overload). */}
      <SearchSelect label="In" value={scope} onChange={setScope} recentKey={`recent:label-scope:${workspace}`}
        options={scopes.map((item) => ({ value: item.id, label: item.name, ...item.id === "" ? {} : { group: "Projects" } }))} />
      <FormError />
      {/* The page's one filled button: creating a label is what this page is for (Von Restorff). */}
      <button type="submit" className="primary" disabled={action.busy}>Create label</button>
    </Form>
    <p className="muted">{scope ? "A project’s label is offered only in that project." : "A workspace label is offered in every project, also to CSV imports."}</p>
    </>}
    {groups.filter((group) => group.labels.length > 0).map((group) => <section key={group.id || "workspace"} className="labels-group" aria-label={group.name}>
      <h2>{group.name} <span className="count">{group.labels.length}</span></h2>
      <ul className="labels-list">{group.labels.map((label) => {
        const to = { workspace, page: "issues" as const, filter: paramFromChips([{ field: "label", values: [label.id] }]) };
        return <li key={label.id}><a className="card-label control" data-tone={labelTone(label.name)} href={href(to)} {...tip("Show its issues")} onClick={(event) => { follow(event, to); }}><Dot name={label.name} />{label.name}</a></li>;
      })}</ul>
    </section>)}
    {!missing && groups.every((group) => group.labels.length === 0) && <EmptyState icon="labels" title="No labels yet.">Labels mark issues that belong together across types and statuses.</EmptyState>}
    </>}
  </section>;
}
