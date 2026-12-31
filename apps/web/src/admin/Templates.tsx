import type { components } from "@schoty/sdk";
import { labelOptions } from "../labels.tsx";
import { Suspense, useRef, useState } from "react";
import { LazyEditor as DescriptionEditor } from "../chunk.tsx";
import { FieldInputs, type FieldValues } from "../CustomFields.tsx";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, APIError, check, data, pages, versionTag } from "../api.ts";
import { announce } from "../announce.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { counted } from "../naming.ts";
import { FieldGroup } from "../ux/Layout.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { priorities, priorityLabel, textDoc, useAssignable, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type IssueTemplate, type Project } from "../issues.ts";
import { templateFieldValues } from "./templateValues.ts";
import { Picker } from "../Picker.tsx";
import { useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { may } from "../may.ts";
import { Loading, PageLoading } from "../loading.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { sameText, trimmed } from "../richtext.ts";

type RichTextDoc = components["schemas"]["RichTextDoc"];

const offset = (value: string) => value === "" ? undefined : Number(value);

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
  // Escape, × and Cancel ask before they drop what was typed (P19-020). A search in a picker is not a change.
  const touched = useRef(false);
  const close = () => {
    if (touched.current) ask({ title: "Discard your changes?", detail: "What you entered in this template is not saved.", action: "Discard" }, onClose); else onClose();
  };
  const touch = <T,>(set: (value: T) => void) => (value: T) => { touched.current = true; set(value); };
  // The empty line the editor keeps at the end is nobody's change, and is not stored (R09b-3).
  const describe = (doc: RichTextDoc) => {
    setDescription(doc);
    if (!sameText(trimmed(doc), trimmed(template?.description ?? textDoc("")))) touched.current = true;
  };
  return <Dialog title={template ? `Edit ${template.name}` : "New template"} onClose={close}>
    <div onInput={(event) => { if (!(event.target instanceof HTMLElement && event.target.role === "combobox")) touched.current = true; }}>
    {action.dialog}
    <Form action={action} submit={(fields) => {
      action.run(async () => {
        const start = offset(val(fields, "startOffsetDays")), due = offset(val(fields, "dueOffsetDays"));
        const doc = description ? trimmed(description) : template?.description;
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
        // What came of it, said once the dialog is gone (Flow, peak-end rule).
        announce(template ? `Template ${body.name} saved.` : `Template ${body.name} created. New issues and recurring issues can start from it.`);
      });
    }}>
      {/* Chunked in what it creates, when, and for whom; the rare custom field values folded away (chunking, Hick's law). */}
      <FieldGroup legend="What it creates">
        <div className="row">
          <label className="field"><span>Template name</span><input name="name" required maxLength={100} defaultValue={template?.name} data-autofocus /></label>
          <label className="field"><span>Type</span><SearchSelect value={type} onChange={setType} recommended="task"
            options={[...(!types?.some((item) => item.type.key === type) ? [{ value: type, label: type }] : []),
              ...(types ?? []).map((item) => ({ value: item.type.key, label: item.type.settings.name, ...(!item.active && { hint: "not accepting new issues" }) }))]} /></label>
          <label className="field"><span>Priority</span><select name="priority" defaultValue={template?.priority ?? "none"}>
            {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
          </select></label>
        </div>
        <label className="field"><span>Issue title</span><input name="title" maxLength={500} defaultValue={template?.title} placeholder="Leave empty to ask for a title" /></label>
      </FieldGroup>
      <FieldGroup legend="When" hint="Days after the issue is created. Empty means no date.">
        <div className="row">
          <label className="field"><span>Start date (days after creation)</span><input name="startOffsetDays" type="text" inputMode="numeric" data-normalise="number" min={0} max={3650} defaultValue={template?.startOffsetDays} /></label>
          <label className="field"><span>Due date (days after creation)</span><input name="dueOffsetDays" type="text" inputMode="numeric" data-normalise="number" min={0} max={3650} defaultValue={template?.dueOffsetDays} /></label>
        </div>
      </FieldGroup>
      <FieldGroup legend="Who and what">
        <div className="row">
          <div data-field="labelIds"><Picker label="Labels" options={labelOptions(labels)} selected={labelIds} recentKey={`recent:labels:${project.id}`}
            nameOf={() => labels ? "Label you can’t see" : "Loading…"} onChange={touch(setLabelIds)} /></div>
          <div data-field="assigneeIds"><Picker label="Assignees" options={(people ?? []).map((person) => ({ id: person.id, label: person.displayName }))} selected={assigneeIds}
            recentKey={`recent:people:${project.id}`} nameOf={() => people ? "Someone who can’t be assigned here" : "Loading…"} onChange={touch(setAssigneeIds)} /></div>
        </div>
        <div className="field"><span>Description</span>
          <Suspense fallback={<Loading shape="editor">Loading editor…</Loading>}>
            <DescriptionEditor doc={template?.description ?? textDoc("")} label="Description" onChange={describe} submit={template ? "saves the template" : "creates the template"} />
          </Suspense>
        </div>
      </FieldGroup>
      <details className="folded" open={(template?.customFields ?? []).length > 0 || undefined}>
        <summary>Custom field values</summary>
        <FieldInputs project={project.id} config={config} current={stored} edits={fieldEdits} onChange={touch(setFieldEdits)} optional submit={template ? "saves the template" : "creates the template"} />
      </details>
      <FormError />
      <DialogActions><button type="submit">{template ? "Save template" : "Create template"}</button></DialogActions>
    </Form>
    </div>
  </Dialog>;
}

export function Templates({ project }: { project: Project }) {
  const { workspace } = useScope();
  const templates = useTemplates(project.id);
  const refresh = useRefresh();
  const action = useAdminAction();
  const [editing, setEditing] = useState<IssueTemplate | "new">();
  const { configure } = may(project);
  return <section className="panel" aria-labelledby="templates-title">
    {action.dialog}
    <h3 id="templates-title">Issue templates</h3>
    {templates.error && (templates.error instanceof APIError && templates.error.status === 403 ? <p className="notice">You can’t see this project’s templates.</p>
      : <LoadFailed what="The templates" error={templates.error} busy={templates.isFetching} onRetry={() => templates.refetch()} />)}
    {templates.isPending && <PageLoading shape="list" rows={2}>Loading templates…</PageLoading>}
    {/* An empty list says what a template is and offers the one way to start (paradox of the active user). */}
    {templates.data?.length === 0 && <EmptyState icon="issues" title="No templates yet."
      action={configure ? <button className="secondary" onClick={() => { setEditing("new"); }}>New template</button> : undefined}>
      A template prefills new issues, and recurring issues are made from one.</EmptyState>}
    {templates.data && templates.data.length > 0 && <ul className="records">{templates.data.map((t) => <li key={t.id} className="trash-row">
      <span>{t.name}</span>
      {/* One action in view, Delete behind "…" (Hick's law, serial position). */}
      {configure && <span className="actions row-actions"><button className="quiet" onClick={() => { setEditing(t); }}>Edit<span className="visually-hidden"> {t.name}</span></button>
      <MoreMenu label={`More actions for ${t.name}`} items={[{ label: "Delete…", danger: true, disabled: action.busy, run: () => {
        action.run(async () => {
          // There is no way back from deleting a template, so it asks, and says which recurring issues stop with it (cognitive bias).
          const rules = (await pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/recurrences", {
            params: { path: { workspace, project: project.id }, query: cursor ? { cursor } : {} },
          })))).filter((rule) => rule.templateId === t.id);
          ask({ title: `Delete the template ${t.name}?`, object: t.name,
            detail: rules.length > 0 ? `${counted(rules.length, "recurring issue")} ${rules.length === 1 ? "uses" : "use"} it and can’t make issues without it. Issues made from it are kept.` : "Issues made from it are kept. No recurring issue uses it.",
            action: "Delete template" }, () => {
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}/projects/{project}/templates/{template}", {
                params: { path: { workspace, project: project.id, template: t.id }, header: { "If-Match": versionTag(t.version) } },
              }));
              await refresh();
              announce(`Template ${t.name} deleted.`);
            });
          });
        });
      } }]} /></span>}
    </li>)}</ul>}
    <Alert>{action.error}</Alert>
    {configure && templates.data && templates.data.length > 0 && <button className="secondary" onClick={() => { setEditing("new"); }}>New template</button>}
    {editing && <TemplateForm project={project} template={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}
