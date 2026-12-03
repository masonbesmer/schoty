import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "../Dialog.tsx";
import { api, check, data, pages, versionTag } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { docText, priorities, priorityLabel, textDoc, useKey, useProjectTypes, useRefresh, useScope, useTemplates, type IssueTemplate, type Project } from "../issues.ts";
import { useMembers } from "./Access.tsx";
import { useAdminAction } from "./common.tsx";

function useProjectLabels(project: string) {
  const { org } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("labels", project),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/labels", {
      params: { path: { org }, query: { projectId: project, ...(cursor && { cursor }) } }, signal,
    }))),
  });
}

const offset = (value: string) => value === "" ? undefined : Number(value);
const selected = (fields: FormData, name: string) => fields.getAll(name).filter((v): v is string => typeof v === "string");

function TemplateForm({ project, template, onClose }: { project: Project; template?: IssueTemplate | undefined; onClose: () => void }) {
  const { org } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const types = useProjectTypes(project.id).data?.filter((item) => item.active);
  const labels = useProjectLabels(project.id).data;
  const members = useMembers(true).data?.filter((m) => m.role !== "guest");
  return <Dialog title={template ? `Edit ${template.name}` : "New template"} onClose={onClose}>
    {action.dialog}
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      action.run(async () => {
        const description = val(fields, "description").trim();
        const start = offset(val(fields, "start")), due = offset(val(fields, "due"));
        const body = {
          name: val(fields, "name").trim(), type: val(fields, "type"), title: val(fields, "title").trim(),
          priority: val(fields, "priority") as IssueTemplate["priority"],
          labelIds: selected(fields, "labels"), assigneeIds: selected(fields, "assignees"),
          ...(description && { description: textDoc(description) }),
          ...(start !== undefined && { startOffsetDays: start }), ...(due !== undefined && { dueOffsetDays: due }),
        };
        const path = { org, project: project.id };
        if (template) {
          data(await api.PUT("/orgs/{org}/projects/{project}/templates/{template}", {
            params: { path: { ...path, template: template.id }, header: { "If-Match": versionTag(template.version) } }, body,
          }));
        } else {
          data(await api.POST("/orgs/{org}/projects/{project}/templates", { params: { path }, body }));
        }
        await refresh();
        onClose();
      });
    }}>
      <fieldset disabled={action.busy}>
        <div className="row">
          <label className="field"><span>Template name</span><input name="name" required maxLength={100} defaultValue={template?.name} data-autofocus /></label>
          <label className="field"><span>Type</span><select name="type" defaultValue={template?.type ?? "task"}>
            {(types ?? []).map((item) => <option key={item.type.key} value={item.type.key}>{item.type.settings.name}</option>)}
          </select></label>
          <label className="field"><span>Priority</span><select name="priority" defaultValue={template?.priority ?? "none"}>
            {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
          </select></label>
        </div>
        <label className="field"><span>Issue title</span><input name="title" maxLength={500} defaultValue={template?.title} placeholder="Leave empty to ask for a title" /></label>
        <div className="row">
          <label className="field"><span>Start date (days after creation)</span><input name="start" type="number" min={0} max={3650} defaultValue={template?.startOffsetDays} /></label>
          <label className="field"><span>Due date (days after creation)</span><input name="due" type="number" min={0} max={3650} defaultValue={template?.dueOffsetDays} /></label>
        </div>
        <div className="row">
          <label className="field"><span>Labels</span><select name="labels" multiple defaultValue={template?.labelIds ?? []}>
            {(labels ?? []).map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
          </select></label>
          <label className="field"><span>Assignees</span><select name="assignees" multiple defaultValue={template?.assigneeIds ?? []}>
            {(members ?? []).map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
          </select></label>
        </div>
        <label className="field"><span>Description</span><textarea name="description" rows={5} defaultValue={template ? docText(template.description) : ""} /></label>
        <Alert>{action.error}</Alert>
        <button type="submit">{template ? "Save template" : "Create template"}</button>
      </fieldset>
    </form>
  </Dialog>;
}

export function Templates({ project }: { project: Project }) {
  const { org } = useScope();
  const templates = useTemplates(project.id);
  const refresh = useRefresh();
  const action = useAdminAction();
  const [editing, setEditing] = useState<IssueTemplate | "new">();
  return <section className="panel" aria-labelledby="templates-title">
    {action.dialog}
    <h3 id="templates-title">Issue templates</h3>
    {templates.isError && <p className="notice">You can’t see this project’s templates.</p>}
    {templates.data?.length === 0 && <p>No templates yet. Templates prefill new issues and drive recurring issues.</p>}
    <ul className="plain">{(templates.data ?? []).map((t) => <li key={t.id} className="row">
      <span>{t.name}</span>
      <button className="secondary" onClick={() => { setEditing(t); }}>Edit</button>
      <button className="secondary danger" disabled={action.busy} onClick={() => {
        if (!confirm(`Delete the template ${t.name}?`)) return;
        action.run(async () => {
          check(await api.DELETE("/orgs/{org}/projects/{project}/templates/{template}", {
            params: { path: { org, project: project.id, template: t.id }, header: { "If-Match": versionTag(t.version) } },
          }));
          await refresh();
        });
      }}>Delete</button>
    </li>)}</ul>
    <Alert>{action.error}</Alert>
    {!project.archivedAt && <button onClick={() => { setEditing("new"); }}>New template</button>}
    {editing && <TemplateForm project={project} template={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}
