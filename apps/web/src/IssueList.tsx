import { useMilestones } from "./Milestones.tsx";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { Dialog } from "./Dialog.tsx";
import { CsvImport } from "./CsvImport.tsx";
import { blockedText } from "./rules.ts";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Alert, Checklist, useAction, val } from "./forms.tsx";
import { dateAfter, priorities, priorityLabel, statusName, textDoc, typeName, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
import { href, navigate } from "./route.ts";

type Sort = components["schemas"]["IssueSort"];
type IssuePage = components["schemas"]["IssueQueryPage"];
const sorts: Record<string, Sort | undefined> = {
  created: undefined,
  updated: { field: "updated-at", direction: "desc" },
  priority: { field: "priority", direction: "desc" },
  due: { field: "due-date", direction: "asc" },
  title: { field: "title", direction: "asc" },
};

type Selection = { selected: ReadonlySet<string>; onSelect: (ids: string[], on: boolean) => void };

export function IssueRows({ issues, project, selection }: { issues: Issue[]; project?: Project | undefined; selection?: Selection | undefined }) {
  const { org, projects } = useScope();
  const types = useProjectTypes(project?.id).data;
  const all = selection !== undefined && issues.length > 0 && issues.every((issue) => selection.selected.has(issue.id));
  return <table className="issues">
    <thead><tr>
      {selection && <th scope="col"><input type="checkbox" aria-label="Select all issues" checked={all}
        onChange={(event) => { selection.onSelect(issues.map((issue) => issue.id), event.target.checked); }} /></th>}
      <th scope="col">Key</th><th scope="col">Title</th><th scope="col">Type</th><th scope="col">Status</th>
      <th scope="col">Priority</th><th scope="col">Due</th></tr></thead>
    <tbody>{issues.map((issue) => <tr key={issue.id}>
      {selection && <td><input type="checkbox" aria-label={`Select ${issue.key}`} checked={selection.selected.has(issue.id)}
        onChange={(event) => { selection.onSelect([issue.id], event.target.checked); }} /></td>}
      <td><code>{issue.key}</code></td>
      <td><a href={href({ org, project: project?.id, issue: issue.key })} onClick={(event) => {
        event.preventDefault();
        navigate({ org, project: project?.id ?? projects.find((p) => p.id === issue.projectId)?.id, issue: issue.key });
      }}>{issue.title}</a> <Checklist checklist={issue.checklist} /></td>
      <td>{typeName(types, issue.type)}</td>
      <td><span className="lozenge">{statusName(types, issue)}</span></td>
      <td><span className={`priority priority-${issue.priority}`}>{priorityLabel[issue.priority]}</span></td>
      <td>{issue.dueDate ?? "—"}</td>
    </tr>)}</tbody>
  </table>;
}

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

function CreateIssue({ project, onClose }: { project: Project; onClose: () => void }) {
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
  return <Dialog title={`New issue in ${project.name}`} onClose={onClose}>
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
            projectId: project.id, ...(title && { title }), ...(template ? { templateId: template.id } : config && { type: config.type.key }),
            ...(Object.keys(fields).length > 0 && { customFields: fieldChanges(fields) }),
            priority: val(form, "priority") as Issue["priority"], ...(due && { dueDate: due }),
            ...(description && { description: textDoc(description) }),
          },
        }));
        await refresh();
        onClose();
        navigate({ org, project: project.id, issue: issue.key });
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
  const [sort, setSort] = useState("created");
  const [milestone, setMilestone] = useState("");
  const milestones = useMilestones(project.id).data ?? [];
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
    queryKey: key("issues", project.id, sort, milestone),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/orgs/{org}/issues/query", {
      params: { path: { org }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
      body: {
        filter: milestone ? { kind: "and", children: [{ kind: "project", id: project.id }, { kind: "milestone", id: milestone }] } : { kind: "project", id: project.id },
        ...(sorts[sort] && { sort: sorts[sort] }),
      },
    })),
  });
  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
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
      <div className="list-controls">
        <label className="switcher"><span>Sort</span>
          <select value={sort} onChange={(event) => { setSort(event.target.value); }}>
            <option value="created">Created</option><option value="updated">Recently updated</option>
            <option value="priority">Priority</option><option value="due">Due date</option><option value="title">Title</option>
          </select>
        </label>
        {milestones.length > 0 && <label className="switcher"><span>Milestone</span>
          <select value={milestone} onChange={(event) => { setMilestone(event.target.value); }}>
            <option value="">Any</option>{milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>}
        {issues.data && <span className="muted">{issues.data.pages[0]?.total ?? 0} issues</span>}
      </div>
      {issues.error && <Alert>{message(issues.error)}</Alert>}
      {issues.isPending && <p role="status">Loading issues…</p>}
      {bulk && <BulkSummary result={bulk} keys={new Map(items.map((issue) => [issue.id, issue.key]))} />}
      {selected.size > 0 && <BulkBar project={project} issues={items.filter((issue) => selected.has(issue.id))}
        onDone={(result) => {
          setBulk(result);
          setSelected(new Set(result?.results.filter((r) => r.outcome === "failed").map((r) => r.id)));
        }} />}
      {issues.data && (items.length === 0 ? <p>No issues yet. Add one above.</p> : <IssueRows issues={items} project={project} selection={{ selected, onSelect: select }} />)}
      {issues.hasNextPage && <button className="secondary" disabled={issues.isFetchingNextPage} onClick={() => void issues.fetchNextPage()}>Load more</button>}
    </>}
  </section>;
}
