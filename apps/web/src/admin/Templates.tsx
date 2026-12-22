import type { components } from "@schoty/sdk";
import { Suspense, useState } from "react";
import { LazyEditor as DescriptionEditor } from "../chunk.tsx";
import { FieldInputs, type FieldValues } from "../CustomFields.tsx";
import { Dialog } from "../Dialog.tsx";
import { api, check, data, versionTag } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { priorities, priorityLabel, textDoc, useAssignable, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type IssueTemplate, type Project } from "../issues.ts";
import { templateFieldValues } from "./templateValues.ts";
import { useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { Loading } from "../loading.tsx";

type RichTextDoc = components["schemas"]["RichTextDoc"];

const offset = (value: string) => value === "" ? undefined : Number(value);
const picked = (select: HTMLSelectElement) => [...select.selectedOptions].map((option) => option.value);

/**
 * Creates or edits a template. A template PUT replaces, so the form never sends less than it holds (A04-1, ADR 0160): the
 * description is edited as rich text, labels, assignees and field values the form has not loaded or the person has not
 * touched go back as stored, and an inactive type stays selectable.
 */
function TemplateForm({ project, template, onClose }: { project: Project; template?: IssueTemplate | undefined; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const allTypes = useProjectTypes(project.id).data;
  const [type, setType] = useState(template?.type ?? "task");
  const types = allTypes?.filter((item) => item.active || item.type.key === template?.type);
  const config = allTypes?.find((item) => item.type.key === type);
  const labels = useProjectLabels(project.id).data;
  const people = useAssignable(project.id).data;
  const [labelIds, setLabelIds] = useState(template?.labelIds ?? []);
  const [assigneeIds, setAssigneeIds] = useState(template?.assigneeIds ?? []);
  const [description, setDescription] = useState<RichTextDoc>();
  const [fieldEdits, setFieldEdits] = useState<FieldValues>({});
  const stored: FieldValues = Object.fromEntries((template?.customFields ?? []).map((item) => [item.fieldId, item.value ?? null]));
  return <Dialog title={template ? `Edit ${template.name}` : "New template"} onClose={onClose}>
    {action.dialog}
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      action.run(async () => {
        const start = offset(val(fields, "start")), due = offset(val(fields, "due"));
        const doc = description ?? template?.description;
        const customFields = templateFieldValues(template?.customFields ?? [], fieldEdits, config && new Set(config.fields.map((item) => item.fieldId)));
        const body = {
          name: val(fields, "name").trim(), type, title: val(fields, "title").trim(),
          priority: val(fields, "priority") as IssueTemplate["priority"],
          labelIds, assigneeIds, customFields,
          ...(doc && { description: doc }),
          ...(start !== undefined && { startOffsetDays: start }), ...(due !== undefined && { dueOffsetDays: due }),
        };
        const path = { workspace, project: project.id };
        if (template) {
          data(await api.PUT("/workspaces/{workspace}/projects/{project}/templates/{template}", {
            params: { path: { ...path, template: template.id }, header: { "If-Match": versionTag(template.version) } }, body,
          }));
        } else {
          data(await api.POST("/workspaces/{workspace}/projects/{project}/templates", { params: { path }, body }));
        }
        await refresh();
        onClose();
      });
    }}>
      <fieldset disabled={action.busy}>
        <div className="row">
          <label className="field"><span>Template name</span><input name="name" required maxLength={100} defaultValue={template?.name} data-autofocus /></label>
          <label className="field"><span>Type</span><select value={type} onChange={(event) => { setType(event.target.value); }}>
            {!types?.some((item) => item.type.key === type) && <option value={type}>{type}</option>}
            {(types ?? []).map((item) => <option key={item.type.key} value={item.type.key}>{item.type.settings.name}{!item.active && " (not accepting new issues)"}</option>)}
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
          <label className="field"><span>Labels</span><select multiple value={labelIds} onChange={(event) => { setLabelIds(picked(event.target)); }}>
            {(labels ?? []).map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
            {labels && labelIds.filter((id) => !labels.some((label) => label.id === id)).map((id) => <option key={id} value={id}>Label you can’t see</option>)}
          </select></label>
          <label className="field"><span>Assignees</span><select multiple value={assigneeIds} onChange={(event) => { setAssigneeIds(picked(event.target)); }}>
            {(people ?? []).map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
            {people && assigneeIds.filter((id) => !people.some((person) => person.id === id)).map((id) => <option key={id} value={id}>Someone who can’t be assigned here</option>)}
          </select></label>
        </div>
        <div className="field"><span>Description</span>
          <Suspense fallback={<Loading>Loading editor…</Loading>}>
            <DescriptionEditor doc={template?.description ?? textDoc("")} label="Description" onChange={setDescription} />
          </Suspense>
        </div>
        <FieldInputs project={project.id} config={config} current={stored} edits={fieldEdits} onChange={setFieldEdits} optional />
        <Alert>{action.error}</Alert>
        <button type="submit">{template ? "Save template" : "Create template"}</button>
      </fieldset>
    </form>
  </Dialog>;
}

export function Templates({ project }: { project: Project }) {
  const { workspace } = useScope();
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
      <button className="secondary" onClick={() => { setEditing(t); }}>Edit<span className="visually-hidden"> {t.name}</span></button>
      <button className="secondary danger" disabled={action.busy} onClick={() => {
        ask({ title: `Delete the template ${t.name}?`, action: "Delete" }, () => {
          action.run(async () => {
            check(await api.DELETE("/workspaces/{workspace}/projects/{project}/templates/{template}", {
              params: { path: { workspace, project: project.id, template: t.id }, header: { "If-Match": versionTag(t.version) } },
            }));
            await refresh();
          });
        });
      }}>Delete<span className="visually-hidden"> {t.name}</span></button>
    </li>)}</ul>
    <Alert>{action.error}</Alert>
    {!project.archivedAt && <button onClick={() => { setEditing("new"); }}>New template</button>}
    {editing && <TemplateForm project={project} template={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}
