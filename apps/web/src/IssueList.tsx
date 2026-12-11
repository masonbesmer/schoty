import { useMilestones } from "./Milestones.tsx";
import { FilterBar, useURLFilter } from "./FilterBar.tsx";
import { ViewOptions } from "./Popover.tsx";
import { combine } from "./filters.ts";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ask } from "./confirm.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { CsvImport } from "./CsvImport.tsx";
import { blockedText } from "./rules.ts";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { priorities, priorityLabel, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, type Issue, type Project } from "./issues.ts";
import { href, navigate, useRoute, type ProjectTab, type Route } from "./route.ts";
import { ColumnChoices, GroupBy } from "./IssueTable.tsx";
import { IssueRows } from "./IssueRows.tsx";
import { groupableFields } from "./grouping.ts";
import { columnsParam, groupParam, parseColumns, parseGroup, parseSort, rowColumns, sortLabel, sorts } from "./display.ts";

type IssuePage = components["schemas"]["IssueQueryPage"];

type BulkChanges = components["schemas"]["IssueBulkChanges"];
type BulkResult = components["schemas"]["IssueBulkResult"];

/** Applies one change to the selected issues and reports each issue's result. */
function BulkBar({ project, issues, onAll, onDone }: { project: Project; issues: Issue[]; onAll?: (() => void) | undefined; onDone: (result?: BulkResult) => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const types = useProjectTypes(project.id).data;
  const labels = useProjectLabels(project.id).data;
  const milestones = useMilestones(project.id).data?.filter((m) => m.state === "open") ?? [];
  const statuses = [...new Map((types ?? []).filter((t) => t.active).flatMap((t) => t.statuses ?? []).map((s) => [s.id, s.name])).entries()];
  function apply(changes: BulkChanges) {
    void action.run(async () => {
      const outcome = data(await api.POST("/workspaces/{workspace}/issues/bulk", {
        params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
        body: { items: issues.map((issue) => ({ id: issue.id, version: issue.version })), atomic: false, changes },
      }));
      await refresh();
      onDone(outcome);
    });
  }
  return <section className="bulk-bar" aria-label="Bulk edit">
    <p><strong>{issues.length} selected</strong>{onAll && <> <button type="button" className="link" onClick={onAll}>Select all loaded issues</button></>}</p>
    <fieldset disabled={action.busy || issues.length === 0} className="row">
      <label className="field"><span>Set priority</span><select value="" onChange={(e) => { apply({ priority: e.target.value as Issue["priority"] }); }}>
        <option value="" disabled>Choose…</option>{priorities.map((p) => <option key={p} value={p}>{priorityLabel[p]}</option>)}
      </select></label>
      <label className="field"><span>Move to status</span><select value="" onChange={(e) => { apply({ status: e.target.value }); }}>
        <option value="" disabled>Choose…</option>{statuses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="field"><span>Add label</span><select value="" onChange={(e) => { apply({ addLabelIds: [e.target.value] }); }}>
        <option value="" disabled>Choose…</option>{(labels ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select></label>
      <label className="field"><span>Remove label</span><select value="" onChange={(e) => { apply({ removeLabelIds: [e.target.value] }); }}>
        <option value="" disabled>Choose…</option>{(labels ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select></label>
      {milestones.length > 0 && <label className="field"><span>Set milestone</span><select value="" onChange={(e) => {
        apply({ milestoneId: { value: e.target.value === "none" ? null : e.target.value } });
      }}>
        <option value="" disabled>Choose…</option><option value="none">No milestone</option>
        {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>}
      <label className="field"><span>Set due date</span><input type="date" onChange={(e) => { if (e.target.value) apply({ dueDate: { value: e.target.value } }); }} /></label>
      <button type="button" className="secondary" onClick={() => { apply({ dueDate: { value: null } }); }}>Clear due date</button>
      <button type="button" className="secondary danger" onClick={() => {
        ask({ title: `Move ${String(issues.length)} issues to the trash?`, action: "Move to trash" }, () => { apply({ trash: true }); });
      }}>Move to trash</button>
      <button type="button" className="secondary" onClick={() => { onDone(); }}>Clear selection</button>
    </fieldset>
    <Alert>{action.error}</Alert>
  </section>;
}

/** Outcome of the last bulk edit; failed issues stay selected for another try. */
function BulkSummary({ result, keys }: { result: BulkResult; keys: Map<string, string> }) {
  const failed = result.results.filter((r) => r.outcome === "failed");
  return <div role="status" className="notice">
    <p>Updated {result.results.filter((r) => r.outcome === "updated").length} of {result.results.length}.</p>
    {failed.length > 0 && <ul>{failed.map((r) => <li key={r.id}><code>{keys.get(r.id) ?? r.id}</code>: {blockedText(r.problem) ?? r.problem?.title ?? "Not updated"}</li>)}</ul>}
  </div>;
}

export function QuickCreate({ project }: { project: Project }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [title, setTitle] = useState("");
  const [full, setFull] = useState(false);
  return <>
    <form className="quick-create" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/issues", {
          params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
          body: { projectId: project.id, title: title.trim() },
        }));
        setTitle("");
        await refresh();
      });
    }}>
      <label className="field"><span>Quick add to {project.key}</span>
        <input value={title} onChange={(event) => { setTitle(event.target.value); }} required maxLength={500} placeholder="Issue title" disabled={action.busy} />
      </label>
      <button type="submit" disabled={action.busy}>Add</button>
      <button type="button" className="secondary" onClick={() => { setFull(true); }}>New issue…</button>
    </form>
    <Alert>{action.error}</Alert>
    {full && <CreateIssue project={project} onClose={() => { setFull(false); }} />}
  </>;
}

function Trash({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const action = useAction();
  const trash = useQuery({
    queryKey: key("trash", project.id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues", {
      params: { path: { workspace }, query: { projectId: project.id, trashed: true, limit: 100 } }, signal,
    })).items,
  });
  if (trash.error) return <Alert>{message(trash.error)}</Alert>;
  if (!trash.data) return <p role="status">Loading trash…</p>;
  if (trash.data.length === 0) return <p>Trash is empty.</p>;
  return <>
    <Alert>{action.error}</Alert>
    <ul className="records">{trash.data.map((issue) => <li key={issue.id} className="trash-row">
      <span><code>{issue.key}</code> {issue.title}</span>
      <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/issues/{issue}/restore", {
          params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
        }));
        await refresh();
      })}>Restore {issue.key}</button>
    </li>)}</ul>
  </>;
}

/**
 * The pages of a project (V12-10, ADR 0083, ADR 0084): Board first, then Backlog, Epics, Issues and Milestones. Trash and
 * Import CSV are in the project's "…" menu. Each page's region is labelled by its tab (`tab-<id>`), so no heading repeats it.
 */
export function ProjectTabs({ project, current }: { project: Project; current: ProjectTab | "trash" | "csv" }) {
  const { workspace } = useScope();
  const base = { workspace, project: project.id };
  const tabs: { id: ProjectTab; label: string; to: Route }[] = [
    { id: "board", label: "Board", to: base },
    { id: "backlog", label: "Backlog", to: { ...base, tab: "backlog" } },
    { id: "epics", label: "Epics", to: { ...base, tab: "epics" } },
    { id: "issues", label: "Issues", to: { ...base, tab: "issues" } },
    { id: "milestones", label: "Milestones", to: { ...base, tab: "milestones" } },
  ];
  return <nav className="tabs" aria-label="Project pages">{tabs.map((tab) => <a key={tab.id} id={`tab-${tab.id}`} href={href(tab.to)}
    aria-current={tab.id === current ? "page" : undefined} onClick={(event) => { event.preventDefault(); navigate(tab.to); }}>{tab.label}</a>)}</nav>;
}

export function ProjectIssues({ project, trash, csv }: { project: Project; trash: boolean; csv: boolean }) {
  const { workspace } = useScope();
  const key = useKey();
  // Sort, grouping and display properties live in the URL next to the filter chips, so a reload or a shared link keeps them (docs/06).
  // Without `group=` the list is grouped by status (ADR 0084); `group=none` turns grouping off.
  const route = useRoute();
  const sort = parseSort(route.sort) ?? "created";
  const { grouping, fieldId = "" } = route.group === undefined ? { grouping: "status" as const } : parseGroup(route.group);
  const properties = parseColumns(route.columns, rowColumns);
  const show = (next: Partial<Route>) => { navigate({ ...route, ...next }, true); };
  const { chips, filter, setChips } = useURLFilter();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<BulkResult>();
  const [creating, setCreating] = useState(false);
  const select = (ids: string[], on: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  };
  const issues = useInfiniteQuery({
    queryKey: key("issues", project.id, sort, filter),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 50, childCounts: true, ...(pageParam && { cursor: pageParam }) } }, signal,
      body: {
        filter: combine({ kind: "project", id: project.id }, filter),
        sort: sorts[sort],
      },
    })),
  });
  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
  const total = issues.data?.pages[0]?.total ?? 0;
  const types = useProjectTypes(project.id).data;
  const fields = groupableFields([types]);
  const editable = project.capabilities.mutateIssues;
  // Empty status groups of the default type's workflow keep a "+" for every status while nothing is filtered out.
  const statuses = editable && !filter ? types?.find((type) => type.active && type.type.key === "task")?.statuses : undefined;
  // The tab names the page; the project name is the page heading (V12-10). Trash and Import CSV have their own heading.
  return <section aria-labelledby={trash ? "trash-title" : csv ? "import-title" : "tab-issues"}>
    <ProjectTabs project={project} current={trash ? "trash" : csv ? "csv" : "issues"} />
    {csv ? <CsvImport project={project} /> : trash ? <><h2 id="trash-title">Trash</h2><Trash project={project} /></> : <>
      <div className="view-toolbar">
        <FilterBar chips={chips} onChange={setChips} base={{ kind: "project", id: project.id }} projects={[project.id]} />
        {issues.data && <span className="muted">{items.length < total ? `Showing ${String(items.length)} of ${String(total)} issues` : `${String(total)} issues`}</span>}
        <ViewOptions>
          <label className="field"><span>Sort</span>
            <select value={sort} onChange={(event) => { show({ sort: event.target.value === "created" ? undefined : event.target.value }); }}>
              {Object.entries(sortLabel).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <GroupBy grouping={grouping} fieldId={fieldId} fields={fields}
            hiddenField={types && grouping === "field" && fieldId && !fields.some((field) => field.id === fieldId) ? fieldId : undefined}
            onChange={(next, field) => { show({ group: next === "status" ? undefined : next === "none" ? "none" : groupParam(next, field) }); }} />
          <ColumnChoices legend="Display properties" fixed={["key", "title"]} columns={properties} onChange={(next) => { show({ columns: columnsParam(next, rowColumns) }); }}
            blocked={route.blocked !== "hide"} onBlocked={(on) => { show({ blocked: on ? undefined : "hide" }); }} />
        </ViewOptions>
        {editable && <button type="button" onClick={() => { setCreating(true); }}>New issue</button>}
      </div>
      {issues.error && <Alert>{message(issues.error)}</Alert>}
      {issues.isPending && <p role="status">Loading issues…</p>}
      {bulk && <BulkSummary result={bulk} keys={new Map(items.map((issue) => [issue.id, issue.key]))} />}
      {selected.size > 0 && <BulkBar project={project} issues={items.filter((issue) => selected.has(issue.id))}
        onAll={selected.size < items.length ? () => { select(items.map((issue) => issue.id), true); } : undefined}
        onDone={(result) => {
          setBulk(result);
          setSelected(new Set(result?.results.filter((r) => r.outcome === "failed").map((r) => r.id)));
        }} />}
      {issues.data && items.length === 0 && (filter || !statuses || grouping !== "status") && <p>{filter ? "No issues match these filters." : "No issues yet."}</p>}
      {issues.data && (items.length > 0 || (statuses && grouping === "status")) && <IssueRows issues={items} properties={properties} grouping={grouping} groupFieldId={fieldId}
        selection={{ selected, onSelect: select }} blocked={route.blocked !== "hide"} project={editable ? project : undefined} statuses={statuses} />}
      {issues.hasNextPage && <button className="secondary" disabled={issues.isFetchingNextPage} onClick={() => void issues.fetchNextPage()}>Load more</button>}
      {creating && <CreateIssue project={project} onClose={() => { setCreating(false); }} />}
    </>}
  </section>;
}
