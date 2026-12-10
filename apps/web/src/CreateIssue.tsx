import type { RichTextDoc } from "@schoty/sdk";
import { lazy, Suspense, useState } from "react";
import { announce } from "./announce.tsx";
import { api, data, requestKey } from "./api.ts";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction, val } from "./forms.tsx";
import { dateAfter, priorities, priorityLabel, textDoc, useAssignable, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
import { Picker } from "./Picker.tsx";
import { readPreference, writePreference } from "./prefs.ts";
import { navigate, useRoute } from "./route.ts";

const DescriptionEditor = lazy(() => import("./Editor.tsx"));

type Draft = { project?: string; title?: string; description?: RichTextDoc };

/** True when a document has no text or other content: the editor's empty state is one empty paragraph. */
const isEmpty = (doc: RichTextDoc | undefined) => !doc || doc.content.every((node) => node.type === "paragraph" && !node.content?.length);

/**
 * The unsent title and description of a New issue dialog (V12-9). It is kept on this device only, per user and
 * workspace (and per parent for a child issue), survives closing the dialog, and is cleared once the issue exists.
 */
function useDraft(parent: Issue | undefined) {
  const { user, workspace } = useScope();
  const key = `draft:new-issue:${user}:${workspace}${parent ? `:${parent.id}` : ""}`;
  const [draft, setDraft] = useState<Draft>(() => {
    try { return JSON.parse(readPreference(key) ?? "{}") as Draft; } catch { return {}; }
  });
  const update = (next: Partial<Draft>) => {
    setDraft((current) => {
      const merged = { ...current, ...next };
      writePreference(key, merged.title?.trim() || !isEmpty(merged.description) ? JSON.stringify(merged) : undefined);
      return merged;
    });
  };
  return { draft, update, clear: () => { writePreference(key, undefined); } };
}

/**
 * The New issue dialog. Without `project` it asks for one, listing only projects where the user may create issues
 * (the sidebar button and the `C` shortcut, V12-9). With `parent` it creates a child and stays on the parent (V12-8).
 */
export function CreateIssue({ project: fixed, parent, onClose }: { project?: Project; parent?: Issue; onClose: () => void }) {
  const { workspace, projects } = useScope();
  const route = useRoute();
  const writable = projects.filter((item) => item.capabilities.mutateIssues);
  const { draft, update, clear } = useDraft(parent);
  const [chosen, setChosen] = useState(() => fixed?.id ?? [draft.project, route.project].find((id) => writable.some((item) => item.id === id)) ?? writable[0]?.id);
  const project = fixed ?? writable.find((item) => item.id === chosen);
  const title = parent ? `New child issue of ${parent.key}` : fixed ? `New issue in ${fixed.name}` : "New issue";
  return <Dialog title={title} onClose={onClose}>
    {!fixed && (writable.length === 0 ? <p>You cannot create issues in any project of this workspace.</p> :
      <label className="field"><span>Project</span><select value={chosen} onChange={(event) => { setChosen(event.target.value); update({ project: event.target.value }); }}>
        {writable.map((item) => <option key={item.id} value={item.id}>{item.key} {item.name}</option>)}
      </select></label>)}
    {project && <IssueForm key={project.id} project={project} parent={parent} draft={draft} update={update} done={(issue) => {
      clear();
      onClose();
      if (parent) announce(`Created ${issue.key} under ${parent.key}.`);
      else navigate({ workspace, project: project.id, issue: issue.key });
    }} />}
  </Dialog>;
}

function IssueForm({ project, parent, draft, update, done }: {
  project: Project; parent: Issue | undefined; draft: Draft; update: (next: Partial<Draft>) => void; done: (issue: Issue) => void;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const types = useProjectTypes(project.id).data?.filter((item) => item.active);
  const templates = useTemplates(project.id).data;
  const people = (useAssignable(project.id).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const labels = (useProjectLabels(project.id).data ?? []).map((item) => ({ id: item.id, label: item.name }));
  const action = useAction();
  const [typeKey, setTypeKey] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [fields, setFields] = useState<FieldValues>({});
  const [assignees, setAssignees] = useState<string[]>([]);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const template = templates?.find((item) => item.id === templateId);
  const config = types?.find((item) => item.type.key === typeKey) ?? types?.find((item) => item.type.key === "task") ?? types?.[0];
  return <form key={templateId} onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action.run(async () => {
      const due = val(form, "dueDate");
      const name = (draft.title ?? "").trim();
      const issue = data(await api.POST("/workspaces/{workspace}/issues", {
        params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
        body: {
          projectId: project.id, ...(parent && { parentId: parent.id }), ...(name && { title: name }), ...(template ? { templateId: template.id } : config && { type: config.type.key }),
          ...(Object.keys(fields).length > 0 && { customFields: fieldChanges(fields) }),
          priority: val(form, "priority") as Issue["priority"], ...(due && { dueDate: due }),
          ...(!isEmpty(draft.description) && { description: draft.description }),
          ...(assignees.length > 0 && { assigneeIds: assignees }), ...(labelIds.length > 0 && { labelIds }),
        },
      }));
      await refresh();
      done(issue);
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
      {/* Until the user types, the field shows the template's title; only typed text is a draft or sent. */}
      <label className="field"><span>Title</span><input name="title" required={!template?.title} maxLength={500} value={draft.title ?? template?.title ?? ""} data-autofocus
        onChange={(event) => { update({ title: event.target.value }); }} /></label>
      <div className="row">
        <label className="field"><span>Type</span><select value={config?.type.key ?? ""} disabled={Boolean(template)} onChange={(event) => { setTypeKey(event.target.value); setFields({}); }}>
          {(types ?? []).map((item) => <option key={item.type.key} value={item.type.key}>{item.type.settings.name}</option>)}
        </select></label>
        <label className="field"><span>Priority</span><select name="priority" defaultValue={template?.priority ?? "none"}>
          {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
        </select></label>
        <label className="field"><span>Due date</span><input name="dueDate" type="date" defaultValue={template?.dueOffsetDays === undefined ? undefined : dateAfter(template.dueOffsetDays)} /></label>
      </div>
      <div className="row create-people">
        <Picker label="Assignees" options={people} selected={assignees} onChange={setAssignees} />
        <Picker label="Labels" options={labels} selected={labelIds} onChange={setLabelIds} />
      </div>
      <FieldInputs project={project.id} config={config} current={{}} edits={fields} onChange={setFields} />
      <div className="field"><span>Description</span>
        <Suspense fallback={<p role="status">Loading editor…</p>}>
          <DescriptionEditor doc={draft.description ?? textDoc("")} onChange={(doc) => { update({ description: doc }); }} />
        </Suspense>
        {template?.description.content.length ? <span className="hint">Leave it empty to use the template’s description.</span> : null}
      </div>
      {template && <p className="hint">Labels, assignees and field values come from the template unless you pick them here.</p>}
      <p className="hint">Your title and description are kept on this device until the issue is created.</p>
      <Alert>{action.error}</Alert>
      <button type="submit">Create issue</button>
    </fieldset>
  </form>;
}
