import { useMilestones } from "./Milestones.tsx";
import { FilterBar, useURLFilter } from "./FilterBar.tsx";
import { combine } from "./filters.ts";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { announce } from "./announce.tsx";
import { Dialog } from "./Dialog.tsx";
import { CsvImport } from "./CsvImport.tsx";
import { blockedText } from "./rules.ts";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Alert, useAction, val } from "./forms.tsx";
import { dateAfter, priorities, priorityLabel, textDoc, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
import { href, navigate, useRoute, type Route } from "./route.ts";
import { ColumnChoices, GroupBy, IssueTable } from "./IssueTable.tsx";
import { groupableFields } from "./grouping.ts";
import { columnsParam, groupParam, parseColumns, parseGroup, parseSort, sortLabel, sorts } from "./display.ts";

type IssuePage = components["schemas"]["IssueQueryPage"];

type BulkChanges = components["schemas"]["IssueBulkChanges"];
type BulkResult = components["schemas"]["IssueBulkResult"];

/** Applies one change to the selected issues and reports each issue's result. */
function BulkBar({ project, issues, onDone }: { project: Project; issues: Issue[]; onDone: (result?: BulkResult) => void }) {
  const { org } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const types = useProjectTypes(project.id).data;
  const labels = useProjectLabels(project.id).data;
  const milestones = useMilestones(project.id).data?.filter((m) => m.state === "open") ?? [];
  const statuses = [...new Map((types ?? []).filter((t) => t.active).flatMap((t) => t.statuses ?? []).map((s) => [s.id, s.name])).entries()];
  function apply(changes: BulkChanges) {
    void action.run(async () => {
      const outcome = data(await api.POST("/orgs/{org}/issues/bulk", {
        params: { path: { org }, header: { "Idempotency-Key": requestKey() } },
        body: { items: issues.map((issue) => ({ id: issue.id, version: issue.version })), atomic: false, changes },
      }));
      await refresh();
      onDone(outcome);
    });
  }
  return <section className="bulk-bar" aria-label="Bulk edit">
    <p><strong>{issues.length} selected</strong></p>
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
        if (confirm(`Move ${String(issues.length)} issues to the trash?`)) apply({ trash: true });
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

/** The New issue dialog; with `parent`, it creates a child of that issue and stays on the parent (V12-8). */
export function CreateIssue({ project, parent, onClose }: { project: Project; parent?: Issue; onClose: () => void }) {
  const { org } = useScope();
  const refresh = useRefresh();
  const types = useProjectTypes(project.id).data?.filter((item) => item.active);
  const templates = useTemplates(project.id).data;
  const action = useAction();
  const [typeKey, setTypeKey] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [fields, setFields] = useState<FieldValues>({});
  const template = templates?.find((item) => item.id === templateId);
  const config = types?.find((item) => item.type.key === typeKey) ?? types?.find((item) => item.type.key === "task") ?? types?.[0];
  return <Dialog title={parent ? `New child issue of ${parent.key}` : `New issue in ${project.name}`} onClose={onClose}>
    <form key={templateId} onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void action.run(async () => {
        const description = val(form, "description").trim();
        const due = val(form, "dueDate");
        const title = val(form, "title").trim();
        const issue = data(await api.POST("/orgs/{org}/issues", {
          params: { path: { org }, header: { "Idempotency-Key": requestKey() } },
          body: {
            projectId: project.id, ...(parent && { parentId: parent.id }), ...(title && { title }), ...(template ? { templateId: template.id } : config && { type: config.type.key }),
            ...(Object.keys(fields).length > 0 && { customFields: fieldChanges(fields) }),
            priority: val(form, "priority") as Issue["priority"], ...(due && { dueDate: due }),
            ...(description && { description: textDoc(description) }),
          },
        }));
        await refresh();
        onClose();
        if (parent) announce(`Created ${issue.key} under ${parent.key}.`);
        else navigate({ org, project: project.id, issue: issue.key });
      });
    }}>
      <fieldset disabled={action.busy}>
        {templates && templates.length > 0 && <label className="field"><span>Template</span>
          <select value={templateId} onChange={(event) => {
            const next = templates.find((item) => item.id === event.target.value);
            setTemplateId(event.target.value); setFields({});
            if (next) setTypeKey(next.type);
          }}>
            <option value="">No template</option>
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>}
        <label className="field"><span>Title</span><input name="title" required={!template?.title} maxLength={500} defaultValue={template?.title} data-autofocus /></label>
        <div className="row">
          <label className="field"><span>Type</span><select value={config?.type.key ?? ""} disabled={Boolean(template)} onChange={(event) => { setTypeKey(event.target.value); setFields({}); }}>
            {(types ?? []).map((item) => <option key={item.type.key} value={item.type.key}>{item.type.settings.name}</option>)}
          </select></label>
          <label className="field"><span>Priority</span><select name="priority" defaultValue={template?.priority ?? "none"}>
            {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
          </select></label>
          <label className="field"><span>Due date</span><input name="dueDate" type="date" defaultValue={template?.dueOffsetDays === undefined ? undefined : dateAfter(template.dueOffsetDays)} /></label>
        </div>
        <FieldInputs project={project.id} config={config} current={{}} edits={fields} onChange={setFields} />
        <label className="field"><span>Description</span><textarea name="description" rows={5} placeholder={template?.description.content.length ? "Leave empty to use the template’s description" : undefined} /></label>
        {template && <p className="hint">Labels, assignees and field values come from the template.</p>}
        <Alert>{action.error}</Alert>
        <button type="submit">Create issue</button>
      </fieldset>
    </form>
  </Dialog>;
}

export function QuickCreate({ project }: { project: Project }) {
  const { org } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [title, setTitle] = useState("");
  const [full, setFull] = useState(false);
  return <>
    <form className="quick-create" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        data(await api.POST("/orgs/{org}/issues", {
          params: { path: { org }, header: { "Idempotency-Key": requestKey() } },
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
  const { org } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const action = useAction();
  const trash = useQuery({
    queryKey: key("trash", project.id),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues", {
      params: { path: { org }, query: { projectId: project.id, trashed: true, limit: 100 } }, signal,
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
        data(await api.POST("/orgs/{org}/issues/{issue}/restore", {
          params: { path: { org, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
        }));
        await refresh();
      })}>Restore {issue.key}</button>
    </li>)}</ul>
  </>;
}

export function ProjectIssues({ project, trash, csv }: { project: Project; trash: boolean; csv: boolean }) {
  const { org } = useScope();
  const key = useKey();
  // Sort, grouping and columns live in the URL next to the filter chips, so a reload or a shared link keeps them (docs/06).
  const route = useRoute();
  const sort = parseSort(route.sort) ?? "created";
  const { grouping, fieldId = "" } = parseGroup(route.group);
  const columns = parseColumns(route.columns);
  const show = (next: Partial<Route>) => { navigate({ ...route, ...next }, true); };
  const { chips, filter, setChips } = useURLFilter();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<BulkResult>();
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
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/orgs/{org}/issues/query", {
      params: { path: { org }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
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
  return <section aria-labelledby="list-title">
    <div className="section-head">
      <h2 id="list-title">{trash ? "Trash" : csv ? "Import" : "Issues"}</h2>
      <nav className="tabs" aria-label="Issue lists">
        <a href={href({ org, project: project.id })} aria-current={!trash && !csv ? "page" : undefined}
          onClick={(event) => { event.preventDefault(); navigate({ org, project: project.id }); }}>Issues</a>
        <a href={href({ org, project: project.id, trash: true })} aria-current={trash ? "page" : undefined}
          onClick={(event) => { event.preventDefault(); navigate({ org, project: project.id, trash: true }); }}>Trash</a>
        {project.capabilities.mutateIssues && <a href={href({ org, project: project.id, csv: true })} aria-current={csv ? "page" : undefined}
          onClick={(event) => { event.preventDefault(); navigate({ org, project: project.id, csv: true }); }}>Import CSV</a>}
      </nav>
    </div>
    {csv ? <CsvImport project={project} /> : trash ? <Trash project={project} /> : <>
      <QuickCreate project={project} />
      <FilterBar chips={chips} onChange={setChips} base={{ kind: "project", id: project.id }} projects={[project.id]} />
      <div className="list-controls">
        <label className="switcher"><span>Sort</span>
          <select value={sort} onChange={(event) => { show({ sort: event.target.value === "created" ? undefined : event.target.value }); }}>
            {Object.entries(sortLabel).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <GroupBy className="switcher" grouping={grouping} fieldId={fieldId} fields={fields}
          hiddenField={types && grouping === "field" && fieldId && !fields.some((field) => field.id === fieldId) ? fieldId : undefined}
          onChange={(next, field) => { show({ group: groupParam(next, field) }); }} />
        {/* Escape or moving focus out closes the menu, so it never covers the focused row (WCAG 2.4.11). */}
        <details className="column-menu" onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
          event.stopPropagation();
        }} onBlur={(event) => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}>
          <summary>Columns</summary>
          <ColumnChoices columns={columns} onChange={(next) => { show({ columns: columnsParam(next) }); }}
            blocked={route.blocked !== "hide"} onBlocked={(on) => { show({ blocked: on ? undefined : "hide" }); }} />
        </details>
        {issues.data && <span className="muted">{items.length < total ? `Showing ${String(items.length)} of ${String(total)} issues` : `${String(total)} issues`}</span>}
      </div>
      {issues.error && <Alert>{message(issues.error)}</Alert>}
      {issues.isPending && <p role="status">Loading issues…</p>}
      {bulk && <BulkSummary result={bulk} keys={new Map(items.map((issue) => [issue.id, issue.key]))} />}
      {selected.size > 0 && <BulkBar project={project} issues={items.filter((issue) => selected.has(issue.id))}
        onDone={(result) => {
          setBulk(result);
          setSelected(new Set(result?.results.filter((r) => r.outcome === "failed").map((r) => r.id)));
        }} />}
      {issues.data && (items.length === 0 ? <p>{filter ? "No issues match these filters." : "No issues yet. Add one above."}</p> : <IssueTable issues={items} columns={columns} grouping={grouping} groupFieldId={fieldId} selection={{ selected, onSelect: select }}
        blocked={route.blocked !== "hide"} />)}
      {issues.hasNextPage && <button className="secondary" disabled={issues.isFetchingNextPage} onClick={() => void issues.fetchNextPage()}>Load more</button>}
    </>}
  </section>;
}
