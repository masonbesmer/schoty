import { NavIcon, PriorityIcon, TypeIcon } from "@schoty/design-tokens";
import type { RichTextDoc } from "@schoty/sdk";
import { lazy, Suspense, useId, useRef, useState, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey } from "./api.ts";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { Value } from "./DatePicker.tsx";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction } from "./forms.tsx";
import { CalendarIcon, CloseIcon, NoPriorityIcon, PersonIcon, TagIcon } from "./icons/issue-chrome.tsx";
import { CaretIcon, ChevronIcon, FieldsIcon, PaperclipIcon, ParentIcon, TemplateIcon } from "./icons/new-issue.tsx";
import { useUpload } from "./IssueLinks.tsx";
import { dateAfter, priorityLabel, textDoc, useAssignable, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
import { useMilestones } from "./Milestones.tsx";
import { DuePopup, ParentPopup } from "./NewIssuePopups.tsx";
import { Popover, type Placement } from "./Popover.tsx";
import { readPreference, writePreference } from "./prefs.ts";
import { navigate, useRoute } from "./route.ts";
import { SelectPopup } from "./SelectPopup.tsx";
import "./css/new-issue.css";

const DescriptionEditor = lazy(() => import("./Editor.tsx"));

type Draft = { project?: string; title?: string; description?: RichTextDoc };
type Ref = { id: string; key: string };
type ProjectTypes = NonNullable<ReturnType<typeof useProjectTypes>["data"]>;

/** Huly's order in the priority list. */
const priorityOrder = ["none", "low", "medium", "high", "urgent"] as const;

/** True when a document has no text or other content: the editor's empty state is one empty paragraph. */
const isEmpty = (doc: RichTextDoc | undefined) => !doc || doc.content.every((node) => node.type === "paragraph" && !node.content?.length);

const letters = new Intl.Segmenter();
const initials = (name: string) => name.split(/\s+/u).filter(Boolean).slice(0, 2)
  .map((word) => letters.segment(word)[Symbol.iterator]().next().value?.segment ?? "").join("").toUpperCase() || "?";
/** One of four tones, from the name, so a person or label keeps its colour. */
const tone = (name: string) => { let sum = 0; for (let at = 0; at < name.length; at++) sum += name.charCodeAt(at); return sum % 4; };
/** A person's initials tile. Decoration only. */
const Avatar = ({ name }: { name: string }) => <span className="select-avatar" data-tone={tone(name)} aria-hidden="true">{initials(name)}</span>;
/** A label's dot (labels have no colour of their own). Decoration only. */
const Dot = ({ name }: { name: string }) => <span className="select-dot" data-tone={tone(name)} aria-hidden="true" />;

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
 * The New issue dialog, laid out like Huly's (ADR 0088): a header of chips (project, template › "New issue", type) and a
 * close button, the title and description, a row of property chips, and a footer with Attach files and Create issue.
 * Each chip opens Huly's select popup (search, rows with icons, a check on the chosen ones); the due date and parent open
 * larger popups over the dialog. Without `project` the project chip lists only projects where the user may create issues
 * (the navigator's button and the `C` shortcut, V12-9). With `parent` it creates a child and stays on the parent (V12-8).
 */
export function CreateIssue({ project: fixed, parent, onClose }: { project?: Project; parent?: Issue; onClose: () => void }) {
  const { workspace, projects } = useScope();
  const route = useRoute();
  const writable = projects.filter((item) => item.capabilities.mutateIssues);
  const { draft, update, clear } = useDraft(parent);
  const [chosen, setChosen] = useState(() => fixed?.id ?? [draft.project, route.project].find((id) => writable.some((item) => item.id === id)) ?? writable[0]?.id);
  const project = fixed ?? writable.find((item) => item.id === chosen);
  const name = parent ? `New child issue of ${parent.key}` : fixed ? `New issue in ${fixed.name}` : "New issue";
  const choices = (fixed ? [fixed] : writable).map((item) => ({ id: item.id, label: `${item.key} ${item.name}`, icon: <NavIcon name="boards" /> }));
  const projectChip = <Chip label="Project" small text={choices.find((item) => item.id === project?.id)?.label ?? ""} placeholder="Project" icon={<NavIcon name="boards" />}
    disabled={Boolean(fixed)} popup={(close) => <SelectPopup label="Project" search="Search…" items={choices} selected={project ? [project.id] : []}
      onPick={(value) => { setChosen(value); update({ project: value }); close(); }} />} />;
  return <Dialog title={name} onClose={onClose} className="new-issue" bare>
    {project ? <IssueForm key={project.id} project={project} parent={parent} draft={draft} update={update} projectChip={projectChip} onClose={onClose} done={(issue) => {
      clear();
      onClose();
      if (parent) announce(`Created ${issue.key} under ${parent.key}.`);
      else navigate({ workspace, project: project.id, issue: issue.key });
    }} /> : <>
      <Head onClose={onClose}><h2>New issue</h2></Head>
      <p className="new-issue-empty">You cannot create issues in any project of this workspace.</p>
    </>}
  </Dialog>;
}

/** The 76px header: the chips and "New issue" on the left, the close button on the right. */
function Head({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return <header className="new-issue-head">
    <div className="new-issue-crumbs">{children}</div>
    <button type="button" className="new-issue-close" aria-label="Close" title="Close" onClick={onClose}><CloseIcon /></button>
  </header>;
}

/**
 * A property chip: a button named by its (visually hidden) label and value, opening `popup` in a popover 16px below it,
 * or (`over`) over the dialog. `popup` gets a function that closes the popover and returns focus to the chip.
 */
function Chip({ label, text, placeholder, icon, popup, disabled = false, small = false, caret = false, over = false }: {
  label: string; text: string; placeholder: string; icon: ReactNode; popup: (close: () => void) => ReactNode; disabled?: boolean; small?: boolean; caret?: boolean; over?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  // By id, not the ref: `popup` runs during render, where refs are not read.
  const close = () => { document.getElementById(`${id}-chip`)?.focus(); document.getElementById(`${id}-pop`)?.hidePopover(); };
  const placement: Placement = over ? { over: true } : { gap: 16 };
  return <div className={`prop${small ? " small" : ""}${caret ? " caret" : ""}`}>
    <span className="prop-label" id={`${id}-label`}>{label}</span>
    <button ref={anchor} id={`${id}-chip`} type="button" className="prop-value" disabled={disabled} popoverTarget={`${id}-pop`} aria-labelledby={`${id}-label ${id}-value`}>
      {icon}<Value id={`${id}-value`} text={text} placeholder={placeholder} />{caret && <CaretIcon />}
    </button>
    {!disabled && <Popover id={`${id}-pop`} anchor={anchor} label={label} className="select-pop" placement={placement}>{popup(close)}</Popover>}
  </div>;
}

function IssueForm({ project, parent, draft, update, projectChip, onClose, done }: {
  project: Project; parent: Issue | undefined; draft: Draft; update: (next: Partial<Draft>) => void; projectChip: ReactNode; onClose: () => void; done: (issue: Issue) => void;
}) {
  const { workspace, user } = useScope();
  const refresh = useRefresh();
  const types = useProjectTypes(project.id).data?.filter((item) => item.active);
  const templates = useTemplates(project.id).data;
  const people = (useAssignable(project.id).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const labels = (useProjectLabels(project.id).data ?? []).map((item) => ({ id: item.id, label: item.name }));
  const milestones = useMilestones(project.id).data?.filter((item) => item.state === "open") ?? [];
  const { upload } = useUpload();
  const action = useAction();
  const files = useRef<HTMLInputElement>(null);
  const [typeKey, setTypeKey] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [fields, setFields] = useState<FieldValues>({});
  const [priority, setPriority] = useState<Issue["priority"]>("none");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [milestone, setMilestone] = useState("");
  const [due, setDue] = useState("");
  const [parentRef, setParentRef] = useState<Ref>();
  const [staged, setStaged] = useState<File[]>([]);
  const template = templates?.find((item) => item.id === templateId);
  const config = types?.find((item) => item.type.key === typeKey) ?? types?.find((item) => item.type.key === "task") ?? types?.[0];
  // Until the user types, the title shows the template's title; only typed text is a draft or sent.
  const title = draft.title ?? template?.title ?? "";
  // An emptied title still creates the issue when the template has one, as before.
  const ready = Boolean(title.trim() || template?.title.trim());
  const names = (ids: string[], options: { id: string; label: string }[]) => ids.map((id) => options.find((option) => option.id === id)?.label ?? "Unknown").join(", ");
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
  const submit = () => {
    void action.run(async () => {
      const name = (draft.title ?? "").trim();
      const parentId = parent?.id ?? parentRef?.id;
      const issue = data(await api.POST("/workspaces/{workspace}/issues", {
        params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
        body: {
          projectId: project.id, ...(parentId && { parentId }), ...(name && { title: name }), ...(template ? { templateId: template.id } : config && { type: config.type.key }),
          ...(Object.keys(fields).length > 0 && { customFields: fieldChanges(fields) }),
          priority, ...(due && { dueDate: due }), ...(milestone && { milestoneId: milestone }),
          ...(!isEmpty(draft.description) && { description: draft.description }),
          ...(assignees.length > 0 && { assigneeIds: assignees }), ...(labelIds.length > 0 && { labelIds }),
        },
      }));
      // Files chosen before the issue existed go up now, each against the issue's latest version.
      const failed: string[] = [];
      for (const file of staged) {
        try {
          const latest = data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.id } } }));
          await upload(file, latest);
        } catch (error) { failed.push(message(error)); }
      }
      await refresh();
      if (failed.length > 0) announce(`Created ${issue.key}, but not every file was attached. ${failed.join(" ")}`);
      done(issue);
    });
  };
  const templateItems = [{ id: "", label: "No template", icon: <TemplateIcon /> }, ...(templates ?? []).map((item) => ({ id: item.id, label: item.name, icon: <TemplateIcon /> }))];
  const typeItems = (types ?? []).map((item) => ({ id: item.type.key, label: item.type.settings.name, icon: <TypeIcon type={item.type.key} /> }));
  const priorityItems = priorityOrder.map((item) => ({ id: item, label: priorityLabel[item] ?? item, icon: item === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={item} /> }));
  // Huly groups people: the current user first, then the others.
  const personItems = [...people.filter((person) => person.id === user), ...people.filter((person) => person.id !== user)]
    .map((person) => ({ ...person, icon: <Avatar name={person.label} />, group: person.id === user ? "Current user" : "Members" }));
  const labelItems = labels.map((item) => ({ ...item, icon: <Dot name={item.label} /> }));
  const milestoneItems = [{ id: "", label: "No milestone", icon: <NavIcon name="milestones" /> }, ...milestones.map((item) => ({ id: item.id, label: item.name, icon: <NavIcon name="milestones" /> }))];
  const typeName = typeItems.find((item) => item.id === config?.type.key)?.label ?? "";
  return <form className="new-issue-form" onSubmit={(event) => { event.preventDefault(); if (ready) submit(); }}>
    <Head onClose={onClose}>
      {projectChip}
      {templates && templates.length > 0 && <Chip label="Template" small text={template?.name ?? ""} placeholder="No template" icon={<TemplateIcon />}
        popup={(close) => <SelectPopup label="Template" search="Search…" items={templateItems} selected={[templateId]} onPick={(value) => {
          const next = templates.find((item) => item.id === value);
          setTemplateId(value); setFields({});
          setPriority(next?.priority ?? "none");
          setDue(next?.dueOffsetDays === undefined ? "" : dateAfter(next.dueOffsetDays));
          if (next) setTypeKey(next.type);
          close();
        }} />} />}
      <span className="new-issue-chevron"><ChevronIcon /></span>
      <h2>{parent ? "New sub-issue" : "New issue"}</h2>
      <Chip label="Type" small caret text={typeName} placeholder="Type" icon={<TypeIcon type={config?.type.key ?? ""} />} disabled={Boolean(template)}
        popup={(close) => <SelectPopup label="Type" items={typeItems} selected={config ? [config.type.key] : []}
          onPick={(value) => { setTypeKey(value); setFields({}); close(); }} />} />
    </Head>
    <fieldset className="new-issue-body" disabled={action.busy}>
      <input className="new-issue-title" aria-label="Title" placeholder="Issue title" maxLength={500} value={title} data-autofocus
        onChange={(event) => { update({ title: event.target.value }); }} />
      <div className="new-issue-description">
        <Suspense fallback={<p role="status">Loading editor…</p>}>
          {/* The editor reads its placeholder once, so a template change remounts it (the text is the draft's). */}
          <DescriptionEditor key={templateId} doc={draft.description ?? textDoc("")} people={people} onChange={(doc) => { update({ description: doc }); }}
            placeholder={template?.description.content.length ? "Leave empty to use the template’s description" : "Add description…"} />
        </Suspense>
      </div>
    </fieldset>
    <fieldset className="new-issue-pool" disabled={action.busy} aria-label="Properties">
      {/* "none" is the empty value (X03), shown as "No priority" like Huly's chip. */}
      <Chip label="Priority" text={priority === "none" ? "" : priorityLabel[priority] ?? ""} placeholder="No priority" icon={priority === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={priority} />}
        popup={(close) => <SelectPopup label="Priority" search="Set priority…" items={priorityItems} selected={[priority]}
          onPick={(value) => { setPriority(value as Issue["priority"]); close(); }} />} />
      <Chip label="Assignees" text={names(assignees, people)} placeholder="Assignee" icon={<PersonIcon />}
        popup={() => <SelectPopup label="Assignees" search="Assignee" multi items={personItems} selected={assignees} empty="No people"
          onPick={(value) => { setAssignees(toggle(assignees, value)); }} />} />
      <Chip label="Labels" text={names(labelIds, labels)} placeholder="Labels" icon={<TagIcon />}
        popup={() => <SelectPopup label="Labels" search="Search…" multi items={labelItems} selected={labelIds} empty="No labels"
          onPick={(value) => { setLabelIds(toggle(labelIds, value)); }} />} />
      {milestones.length > 0 && <Chip label="Milestone" text={milestones.find((item) => item.id === milestone)?.name ?? ""} placeholder="Milestone" icon={<NavIcon name="milestones" />}
        popup={(close) => <SelectPopup label="Milestone" search="Search…" items={milestoneItems} selected={[milestone]} onPick={(value) => { setMilestone(value); close(); }} />} />}
      <Chip label="Due date" over placeholder="Due date" icon={<CalendarIcon />}
        text={due ? new Date(`${due}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", dateStyle: "medium" }) : ""}
        popup={(close) => <DuePopup value={due} onPick={setDue} close={close} />} />
      {parent ? <Chip label="Parent" text={parent.key} placeholder="" icon={<ParentIcon />} disabled popup={() => null} />
        : <Chip label="Parent" over text={parentRef?.key ?? ""} placeholder="Set parent issue…" icon={<ParentIcon />}
          popup={(close) => <ParentPopup project={project.id} value={parentRef} onPick={setParentRef} close={close} />} />}
      <FieldsChip project={project.id} config={config} fields={fields} onChange={setFields} />
    </fieldset>
    <Alert>{action.error}</Alert>
    <footer className="new-issue-foot">
      <div className="new-issue-files">
        <button type="button" className="new-issue-attach" aria-label="Attach files" title="Attach files" disabled={action.busy} onClick={() => { files.current?.click(); }}><PaperclipIcon /></button>
        <input ref={files} type="file" multiple hidden onChange={(event) => {
          const chosen = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          setStaged((current) => [...current, ...chosen]);
        }} />
        {staged.length > 0 && <ul aria-label="Files to attach">{staged.map((file, at) => <li key={`${file.name}-${String(at)}`}>
          <span>{file.name}</span>
          <button type="button" aria-label={`Remove ${file.name}`} title="Remove" onClick={() => { setStaged(staged.filter((_, index) => index !== at)); }}><CloseIcon /></button>
        </li>)}</ul>}
      </div>
      <button type="submit" className="new-issue-create" disabled={!ready || action.busy}>Create issue</button>
    </footer>
  </form>;
}

/** Custom fields of the chosen type: one chip whose popover holds every field; values are sent with the issue. */
function FieldsChip({ project, config, fields, onChange }: {
  project: string; config: ProjectTypes[number] | undefined; fields: FieldValues; onChange: (fields: FieldValues) => void;
}) {
  if (!config || config.fields.length === 0) return null;
  const count = Object.keys(fields).length;
  return <Chip label="Fields" text={count > 0 ? `${String(count)} set` : ""} placeholder="Fields" icon={<FieldsIcon />}
    popup={() => <div className="select-fields"><FieldInputs project={project} config={config} current={{}} edits={fields} onChange={onChange} /></div>} />;
}
