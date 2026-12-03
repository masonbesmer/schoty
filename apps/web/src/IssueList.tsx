import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { Dialog } from "./Dialog.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Alert, useAction, val } from "./forms.tsx";
import { dateAfter, priorities, priorityLabel, statusName, textDoc, typeName, useKey, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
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

export function IssueRows({ issues, project }: { issues: Issue[]; project?: Project | undefined }) {
  const { org, projects } = useScope();
  const types = useProjectTypes(project?.id).data;
  return <table className="issues">
    <thead><tr><th scope="col">Key</th><th scope="col">Title</th><th scope="col">Type</th><th scope="col">Status</th>
      <th scope="col">Priority</th><th scope="col">Due</th></tr></thead>
    <tbody>{issues.map((issue) => <tr key={issue.id}>
      <td><code>{issue.key}</code></td>
      <td><a href={href({ org, project: project?.id, issue: issue.key })} onClick={(event) => {
        event.preventDefault();
        navigate({ org, project: project?.id ?? projects.find((p) => p.id === issue.projectId)?.id, issue: issue.key });
      }}>{issue.title}</a></td>
      <td>{typeName(types, issue.type)}</td>
      <td>{statusName(types, issue)}</td>
      <td>{priorityLabel[issue.priority]}</td>
      <td>{issue.dueDate ?? "—"}</td>
    </tr>)}</tbody>
  </table>;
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
        <FieldInputs config={config} current={{}} edits={fields} onChange={setFields} />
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

export function ProjectIssues({ project, trash }: { project: Project; trash: boolean }) {
  const { org } = useScope();
  const key = useKey();
  const [sort, setSort] = useState("created");
  const issues = useInfiniteQuery({
    queryKey: key("issues", project.id, sort),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/orgs/{org}/issues/query", {
      params: { path: { org }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
      body: { filter: { kind: "project", id: project.id }, ...(sorts[sort] && { sort: sorts[sort] }) },
    })),
  });
  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
  return <section aria-labelledby="list-title">
    <div className="section-head">
      <h2 id="list-title">{trash ? "Trash" : "Issues"}</h2>
      <nav className="tabs" aria-label="Issue lists">
        <a href={href({ org, project: project.id })} aria-current={!trash ? "page" : undefined}
          onClick={(event) => { event.preventDefault(); navigate({ org, project: project.id }); }}>Issues</a>
        <a href={href({ org, project: project.id, trash: true })} aria-current={trash ? "page" : undefined}
          onClick={(event) => { event.preventDefault(); navigate({ org, project: project.id, trash: true }); }}>Trash</a>
      </nav>
    </div>
    {trash ? <Trash project={project} /> : <>
      <QuickCreate project={project} />
      <div className="list-controls">
        <label className="switcher"><span>Sort</span>
          <select value={sort} onChange={(event) => { setSort(event.target.value); }}>
            <option value="created">Created</option><option value="updated">Recently updated</option>
            <option value="priority">Priority</option><option value="due">Due date</option><option value="title">Title</option>
          </select>
        </label>
        {issues.data && <span className="muted">{issues.data.pages[0]?.total ?? 0} issues</span>}
      </div>
      {issues.error && <Alert>{message(issues.error)}</Alert>}
      {issues.isPending && <p role="status">Loading issues…</p>}
      {issues.data && (items.length === 0 ? <p>No issues yet. Add one above.</p> : <IssueRows issues={items} project={project} />)}
      {issues.hasNextPage && <button className="secondary" disabled={issues.isFetchingNextPage} onClick={() => void issues.fetchNextPage()}>Load more</button>}
    </>}
  </section>;
}
