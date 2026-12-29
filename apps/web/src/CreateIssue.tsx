import { NavIcon, PriorityIcon, TypeIcon } from "@schoty/design-tokens";
import { labelOptions } from "./labels.tsx";
import type { RichTextDoc } from "@schoty/sdk";
import { Suspense, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { announce } from "./announce.tsx";
import { api, APIError, data, message, requestKey, versionTag } from "./api.ts";
import { LazyEditor as DescriptionEditor } from "./chunk.tsx";
import { FieldInputs, fieldChanges, namedFields, refusedValues, type FieldValues } from "./CustomFields.tsx";
import { missingRequired } from "./fieldErrors.ts";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction } from "./forms.tsx";
import { CalendarIcon, CloseIcon, NoPriorityIcon, PersonIcon, TagIcon } from "./icons/issue-chrome.tsx";
import { ChevronIcon, FieldsIcon, PaperclipIcon, ParentIcon, TemplateIcon } from "./icons/new-issue.tsx";
import { useIssueKeys, useUpload } from "./IssueLinks.tsx";
import { dateAfter, priorityLabel, textDoc, useAssignable, useMentionable, useNewIssueReads, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Issue, type Project } from "./issues.ts";
import { useMilestones } from "./Milestones.tsx";
import { DuePopup, ParentPopup } from "./NewIssuePopups.tsx";
import { readPreference, usePreference, writePreference } from "./prefs.ts";
import { navigate, useRoute } from "./route.ts";
import { Avatar, Chip, Dot, priorityOrder } from "./PropertyChip.tsx";
import { SelectPopup } from "./SelectPopup.tsx";
import "./css/new-issue.css";
import { formatDay } from "./time.ts";
import { Loading } from "./loading.tsx";
import { cut, tip } from "./tooltip.ts";
import { pastedTitles } from "./quickCreate.ts";
import { lastUsed, recentIds, rememberLastUsed } from "./ux/remember.ts";
import { Button } from "./ux/Button.tsx";
import { Notice } from "./ux/Notice.tsx";


type Values = { priority: Issue["priority"]; assigneeIds: string[]; labelIds: string[]; startDate: string; dueDate: string };
type Draft = { project?: string; title?: string | undefined; description?: RichTextDoc | undefined };
type Ref = { id: string; key: string };
type ProjectTypes = NonNullable<ReturnType<typeof useProjectTypes>["data"]>;

/** The issue last created from a project's Board page (A17-17): the Board page offers to move it out of the backlog. */
export type Created = { id: string; key: string; project: string };
let created: Created | undefined;
const createdListeners = new Set<() => void>();
export const setCreated = (next: Created | undefined) => { created = next; createdListeners.forEach((listener) => { listener(); }); };
export const useCreated = () => useSyncExternalStore((listener) => { createdListeners.add(listener); return () => { createdListeners.delete(listener); }; }, () => created);

/** True when a document has no text or other content: the editor's empty state is one empty paragraph. */
const isEmpty = (doc: RichTextDoc | undefined) => !doc || doc.content.every((node) => node.type === "paragraph" && !node.content?.length);

const draftKey = (user: string, workspace: string, parent?: Issue) => `draft:new-issue:${user}:${workspace}${parent ? `:${parent.id}` : ""}`;
const storedDraft = (key: string): Draft => { try { return JSON.parse(readPreference(key) ?? "{}") as Draft; } catch { return {}; } };

/** Where the last choices of this dialog are kept on this device (Parkinson's law: prefilled next time). */
const LAST_PROJECT = "last:new-issue:project";
const lastType = (project: string) => `last:new-issue:type:${project}`;

/**
 * The project the dialog opens in when none is given: that of the unsent draft, else the page's, else the one last created
 * in on this device, else the first the person may create issues in.
 */
const opensIn = (writable: Project[], draft: Draft, page: string | undefined) => [draft.project, page, lastUsed(LAST_PROJECT)].find((id) => writable.some((item) => item.id === id)) ?? writable[0]?.id;

/** The lines of a pasted list, as titles: one issue each (Postel's law), read as quick create reads them. Fewer than two, or more than 50, is no list. */
function pastedList(text: string): string[] {
  const { titles, left } = pastedTitles(text);
  return titles.length >= 2 && left === 0 ? titles : [];
}

/** Asks ahead for what the New issue dialog shows, for the pointer or focus coming to its button. */
export function useNewIssueAhead(): () => void {
  const { user, workspace, projects } = useScope();
  const route = useRoute();
  const read = useNewIssueReads();
  return () => { read(opensIn(projects.filter((item) => item.capabilities.mutateIssues), storedDraft(draftKey(user, workspace)), route.project)); };
}

/**
 * The unsent title and description of a New issue dialog (V12-9). It is kept on this device only, per user and
 * workspace (and per parent for a sub-issue), survives closing the dialog, and is cleared once the issue exists.
 */
function useDraft(parent: Issue | undefined, title?: string) {
  const { user, workspace } = useScope();
  const key = draftKey(user, workspace, parent);
  // A title handed in (a refused quick create, ADR 0206) stands in for the stored one.
  const [draft, setDraft] = useState(() => ({ ...storedDraft(key), ...(title?.trim() && { title }) }));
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
 * The New issue dialog (ADR 0088): a header of chips (project, template › "New issue", type) and a
 * close button, the title and description, a row of property chips, and a footer with Attach files and Create issue.
 * Each chip opens a select popup (search, rows with icons, a check on the chosen ones); the due date and parent open
 * larger popups over the dialog. Without `project` the project chip lists only projects where the user may create issues
 * (the navigator's button and the `C` shortcut, V12-9). With `parent` it creates a child and stays on the parent (V12-8).
 * `title` starts the title with text typed elsewhere (a refused quick create, ADR 0206); `onDone` hears of the issue it created.
 */
export function CreateIssue({ project: fixed, parent, type, title, returnFocus, onDone, onClose }: {
  project?: Project; parent?: Issue; type?: string; title?: string; returnFocus?: () => Element | null; onDone?: (issue: Issue) => void; onClose: () => void;
}) {
  const { workspace, projects } = useScope();
  const route = useRoute();
  const writable = projects.filter((item) => item.capabilities.mutateIssues);
  const { draft, update, clear } = useDraft(parent, title);
  const chipBox = useRef<HTMLSpanElement>(null);
  const [chosen, setChosen] = useState(() => fixed?.id ?? opensIn(writable, draft, route.project));
  // A project the person lost while the dialog was open gives way to another they may create issues in; the text is kept.
  const project = fixed ?? writable.find((item) => item.id === chosen) ?? writable[0];
  const name = parent ? `New sub-issue of ${parent.key}` : fixed ? `New issue in ${fixed.name}` : "New issue";
  const choices = (fixed ? [fixed] : writable).map((item) => ({ id: item.id, label: `${item.key} ${item.name}`, icon: <NavIcon name="boards" /> }));
  // What another project can take too outlives the change of project: the priority, the due date and the files.
  const [own, setOwn] = useState<Partial<Values>>({});
  const [staged, setStaged] = useState<File[]>([]);
  // Another project remounts the form and with it this chip; focus goes to the new chip, not the page (A04-6).
  const projectChip = <span className="new-issue-project" ref={chipBox}><Chip label="Project" small text={choices.find((item) => item.id === project?.id)?.label ?? ""} placeholder="Project"
    // On a phone the chip shows the key alone (R03c-14); the name stays in the chip's accessible name and in its popup.
    icon={<><NavIcon name="boards" />{project && <span className="new-issue-project-key" aria-hidden="true">{project.key}</span>}</>}
    fixed={fixed && "The project of the page you opened this from"} popup={(close) => <SelectPopup label="Project" search="Search…" items={choices} selected={project ? [project.id] : []}
      onPick={(value) => {
        close();
        flushSync(() => {
          setChosen(value); update({ project: value });
          setOwn(({ priority, dueDate }) => ({ ...(priority !== undefined && { priority }), ...(dueDate !== undefined && { dueDate }) }));
        });
        chipBox.current?.querySelector<HTMLElement>(".prop-value")?.focus();
      }} />} /></span>;
  return <Dialog title={name} returnFocus={returnFocus} onClose={onClose} className="new-issue" bare>
    {project ? <IssueForm key={project.id} project={project} parent={parent} type={type} draft={draft} update={update} own={own} setOwn={setOwn} staged={staged} setStaged={setStaged} projectChip={projectChip} onClose={onClose} done={(issues, another) => {
      const issue = issues.at(-1);
      if (!issue) return;
      clear();
      rememberLastUsed(LAST_PROJECT, project.id);
      issues.forEach((item) => onDone?.(item));
      const open = { label: "Open", run: () => { navigate({ workspace, project: project.id, issue: issue.key }); } };
      // More than one (a pasted list), or "Create another": the dialog stays or the page stays, and the toast offers the issue (peak-end).
      if (issues.length > 1) {
        announce(`Created ${String(issues.length)} issues: ${issues.map((item) => item.key).join(", ")}.`, { action: open });
        if (!another) onClose();
        return;
      }
      if (another) { announce(`Created ${issue.key}. The form is ready for the next one.`, { action: open }); return; }
      onClose();
      // From the project's Board page, which leaves the backlog out, the page then says where the issue went.
      const fromBoard = !parent && !route.issue && !route.view && !route.trash && !route.csv && route.project === project.id && (route.tab ?? "board") === "board";
      setCreated(fromBoard ? { id: issue.id, key: issue.key, project: project.id } : undefined);
      if (parent) announce(`Created ${issue.key} under ${parent.key}.`, { action: open });
      else {
        navigate({ workspace, project: project.id, issue: issue.key });
        // A mistake is taken back from the toast (Tesler): Undo moves the new issue to the trash, from where it can be restored.
        announce(`Created ${issue.key}.`, { undo: () => {
          void api.DELETE("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.id }, query: { detachChildren: false },
            header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } } }).then((result) => {
            if (!result.response.ok) data(result);
            announce(`Moved ${issue.key} to the trash. It can be restored from the project’s trash.`);
          }).catch((error: unknown) => { announce(`${issue.key} was not moved to the trash. ${message(error)}`, { failure: true }); });
        } });
      }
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
    <button type="button" className="quiet new-issue-close" aria-label="Close" {...tip("Close", "Esc")} onClick={onClose}><CloseIcon /></button>
  </header>;
}

/** The create shortcut as this platform writes it (ADR 0133). */
const shortcut = /Mac|iPhone|iPad/u.test(navigator.userAgent) ? "⌘ Enter" : "Ctrl Enter";

function IssueForm({ project, parent, type, draft, update, own, setOwn, staged, setStaged, projectChip, onClose, done }: {
  project: Project; parent: Issue | undefined; type: string | undefined; draft: Draft; update: (next: Partial<Draft>) => void;
  /** What the user picked. A chip nobody touched shows the chosen template's value, so changing the template keeps the picks (P11-011). */
  own: Partial<Values>; setOwn: Dispatch<SetStateAction<Partial<Values>>>; staged: File[]; setStaged: Dispatch<SetStateAction<File[]>>; projectChip: ReactNode; onClose: () => void;
  /** The issues created (one, or one per pasted line) and whether the dialog stays for the next one. */
  done: (issues: Issue[], another: boolean) => void;
}) {
  const { workspace, user } = useScope();
  const refresh = useRefresh();
  const types = useProjectTypes(project.id).data?.filter((item) => item.active);
  const templates = useTemplates(project.id).data;
  const people = (useAssignable(project.id).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const mentionable = useMentionable(project.id);
  const labels = labelOptions(useProjectLabels(project.id).data);
  const milestones = useMilestones(project.id).data?.filter((item) => item.state === "open") ?? [];
  const { upload } = useUpload();
  const resolveIssueKey = useIssueKeys();
  const action = useAction();
  const files = useRef<HTMLInputElement>(null);
  // The type last created in this project on this device, unless one is given (Parkinson's law).
  const [typeKey, setTypeKey] = useState(() => type ?? lastUsed(lastType(project.id)) ?? "");
  // Rarely set properties wait behind "More properties" (Hick's law); one with a value always shows. Remembered on this device.
  const [more, setMore] = usePreference("new-issue-more", "closed");
  const [another, setAnother] = usePreference("new-issue-another", "false");
  // A pasted list of lines, offered as one issue per line (Postel's law); `round` remounts the editor for the next issue.
  const [list, setList] = useState<string[]>([]);
  const [round, setRound] = useState(0);
  const [templateId, setTemplateId] = useState("");
  const choose = (next: Partial<Values>) => { setOwn((now) => ({ ...now, ...next })); };
  // A sub-issue starts in its parent's milestone while that milestone is open (QA A17-7); a pick, "No milestone" included, replaces it.
  const [picked, setMilestone] = useState<string>();
  const inherited = parent?.milestoneId && milestones.some((item) => item.id === parent.milestoneId) ? parent.milestoneId : "";
  const milestone = picked ?? inherited;
  const [ownFields, setFields] = useState<FieldValues>({});
  const [parentRef, setParentRef] = useState<Ref>();
  // A required field left empty, said before anything is sent (A07-2).
  const [missing, setMissing] = useState<{ text: string; ids: string[] }>();
  const fieldsChip = useRef<HTMLDivElement>(null);
  const template = templates?.find((item) => item.id === templateId);
  const day = (offset: number | undefined) => offset === undefined ? "" : dateAfter(offset);
  // Nobody chosen, here or by the template: the project's default assignee gets the issue, if they can still be assigned (ADR 0204).
  const fallback = people.filter((person) => person.id === project.defaultAssigneeId).map((person) => person.id);
  const named = own.assigneeIds ?? (template?.assigneeIds.length ? template.assigneeIds : undefined);
  const assignees = named ?? fallback;
  const { priority, labelIds, startDate, dueDate } = { priority: template?.priority ?? "none", labelIds: template?.labelIds ?? [],
    startDate: day(template?.startOffsetDays), dueDate: day(template?.dueOffsetDays), ...own };
  const config = types?.find((item) => item.type.key === (template?.type ?? typeKey)) ?? types?.find((item) => item.type.key === "task") ?? types?.[0];
  // The template's field values show in the Fields chip with the user's own over them (P11-003); only fields of the type count.
  const takes = new Set(config?.fields.map((item) => item.fieldId).filter((field) => config.definitions.some((item) => item.id === field && item.definition.active)));
  const fields: FieldValues = Object.fromEntries([...(template?.customFields ?? []).map((item) => [item.fieldId, item.value ?? null] as const), ...Object.entries(ownFields)].filter(([field]) => takes.has(field)));
  // Until the user types, the title shows the template's title; only typed text is a draft or sent.
  const title = draft.title ?? template?.title ?? "";
  // An emptied title still creates the issue when the template has one, which the placeholder then shows (P11-010).
  const ready = Boolean(title.trim() || template?.title.trim());
  const names = (ids: string[], options: { id: string; label: string }[]) => ids.map((id) => options.find((option) => option.id === id)?.label ?? "Unknown").join(", ");
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
  /** `titles`: one issue per line of a pasted list instead of the one in the title field. */
  const submit = (titles?: string[]) => {
    // The Fields popover holds the required inputs, so the browser's own check could not show them (A07-2): name each
    // empty one here and open the popover on it.
    const empty = missingRequired(config, fields);
    // A value the field does not take is named here with its limits, before the server refuses it (P11-009).
    const wrong = refusedValues(config, fields);
    if (empty.length > 0 || wrong.length > 0) {
      setMissing(empty.length > 0 ? { ids: empty.map((field) => field.id),
        text: `${empty.map((field) => field.name).join(", ")} ${empty.length > 1 ? "are" : "is"} required for this type. Fill ${empty.length > 1 ? "them" : "it"} in under Fields.` }
        : { ids: wrong.map((field) => field.id), text: wrong.map((field) => field.text).join(" ") });
      const chip = fieldsChip.current?.querySelector<HTMLButtonElement>(".prop-value");
      if (chip && !fieldsChip.current?.querySelector(":popover-open")) chip.click();
      return;
    }
    setMissing(undefined);
    const parentId = parent?.id ?? parentRef?.id;
    // What every issue made here is sent with; `name` is its title (absent: the template's).
    const body = (name: string, description: boolean) => ({
      projectId: project.id, ...(parentId && { parentId }), ...(name && { title: name }), ...(template ? { templateId: template.id } : config && { type: config.type.key }),
      ...(Object.keys(fields).length > 0 && { customFields: fieldChanges(fields) }),
      // Null keeps a template's date off the issue: its chip was cleared (ADR 0034, P11-002).
      priority, ...((template || startDate) && { startDate: startDate || null }), ...((template || dueDate) && { dueDate: dueDate || null }), ...(milestone && { milestoneId: milestone }),
      ...(description && draft.description && !isEmpty(draft.description) && { description: draft.description }),
      // An emptied chip wins over the template's list and the default assignee (ADR 0034, A04-5, ADR 0204). An untouched one
      // is left out, so that the server gives the issue to the default assignee, also before their name is read here.
      ...(named && { assigneeIds: named }), ...((template || labelIds.length > 0) && { labelIds }),
    });
    const create = async (name: string, description: boolean) => {
      const result = await api.POST("/workspaces/{workspace}/issues", { params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: body(name, description) });
      if (!result.response.ok) throw namedFields(new APIError(result.response, result.error), config?.definitions);
      return data(result);
    };
    const stay = another === "true";
    const reset = () => {
      // The next issue starts from an empty title and text; the properties stay, as they are often shared (Parkinson).
      update({ title: undefined, description: undefined });
      setStaged([]);
      setList([]);
      setRound((count) => count + 1);
      focusTitle();
    };
    if (config) rememberLastUsed(lastType(project.id), config.type.key);
    void action.run(async () => {
      if (titles) {
        const made: Issue[] = [];
        for (const line of titles) {
          try { made.push(await create(line, false)); } catch (error) {
            await refresh();
            // What was made stays made; the list keeps only the lines still to create.
            setList(titles.slice(made.length));
            if (made.length > 0) done(made, true);
            throw new Error(`${String(made.length)} of ${String(titles.length)} issues were created${made.length > 0 ? ` (${made.map((item) => item.key).join(", ")})` : ""}. “${line}” was not: ${message(error)} The rest of the list is still here.`, { cause: error });
          }
        }
        await refresh();
        if (stay) reset();
        done(made, stay);
        return;
      }
      const name = (draft.title ?? "").trim();
      const issue = await create(name, true);
      // Files chosen before the issue existed go up now, each against the issue's latest version.
      const failed: string[] = [];
      for (const file of staged) {
        try {
          const latest = data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.id } } }));
          await upload(file, latest);
        } catch (error) { failed.push(message(error)); }
      }
      await refresh();
      if (failed.length > 0) announce(`Created ${issue.key}, but not every file was attached. ${failed.join(" ")}`, { failure: true });
      if (stay) reset();
      done([issue], stay);
    });
  };
  const form = useRef<HTMLFormElement>(null);
  const focusTitle = () => { requestAnimationFrame(() => { form.current?.querySelector<HTMLElement>(".new-issue-title")?.focus(); }); };
  const templateItems = [{ id: "", label: "No template", icon: <TemplateIcon /> }, ...(templates ?? []).map((item) => ({ id: item.id, label: item.name, icon: <TemplateIcon /> }))];
  const typeItems = (types ?? []).map((item) => ({ id: item.type.key, label: item.type.settings.name, icon: <TypeIcon type={item.type.key} /> }));
  const priorityItems = priorityOrder.map((item) => ({ id: item, label: priorityLabel[item] ?? item, icon: item === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={item} /> }));
  // People in groups: the current user first, then the others.
  const personItems = [...people.filter((person) => person.id === user), ...people.filter((person) => person.id !== user)]
    .map((person) => ({ ...person, icon: <Avatar name={person.label} />, group: person.id === user ? "Current user" : "Members" }));
  const labelItems = labels.map((item) => ({ ...item, icon: <Dot name={item.name} /> }));
  const milestoneItems = [{ id: "", label: "No milestone", icon: <NavIcon name="milestones" /> }, ...milestones.map((item) => ({ id: item.id, label: item.name, icon: <NavIcon name="milestones" /> }))];
  const typeName = typeItems.find((item) => item.id === config?.type.key)?.label ?? "";
  const hasFields = (config?.fields.length ?? 0) > 0;
  const fieldsWanted = missingRequired(config, fields).length > 0 || Object.values(fields).some((value) => value !== null) || missing !== undefined;
  const opened = more === "open";
  // A milestone picked lately here that is still open: the chip stands with the essentials, as the next issue often goes there too (Parkinson, choice overload).
  const milestoneKey = `recent:milestones:${project.id}`;
  const recentMilestone = recentIds(milestoneKey).some((id) => id !== "" && milestones.some((item) => item.id === id));
  // Each rare property shows when More is open or when it holds a value (or must be filled); the button counts the rest.
  const show = {
    milestone: milestones.length > 0 && (opened || milestone !== "" || recentMilestone),
    start: opened || startDate !== "" || template?.startOffsetDays !== undefined,
    parent: Boolean(parent) || opened || parentRef !== undefined,
    fields: hasFields && (opened || fieldsWanted),
  };
  const hidden = [milestones.length > 0 && !show.milestone, !show.start, !show.parent, hasFields && !show.fields].filter(Boolean).length;
  // Ctrl+Enter (⌘+Enter on a Mac) creates the issue from anywhere in the dialog, the title or the description (INT-05).
  return <form ref={form} className="new-issue-form" noValidate aria-keyshortcuts="Control+Enter Meta+Enter" onSubmit={(event) => { event.preventDefault(); if (ready) submit(); }}
    onKeyDownCapture={(event) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
      // A chip's open popup (a portal that bubbles through the form) keeps its own keys.
      if (event.target instanceof Element && event.target.closest("[popover], [role=listbox]")) return;
      // So does a link's address or a formula: a form of its own inside this one.
      if (event.target instanceof Element && event.target.closest("form") !== event.currentTarget) return;
      event.preventDefault();
      event.stopPropagation();
      if (ready && !action.busy) submit();
    }}>
    <Head onClose={onClose}>
      {projectChip}
      {templates && templates.length > 0 && <Chip label="Template" small text={template?.name ?? ""} placeholder="No template" icon={<TemplateIcon />}
        popup={(close) => <SelectPopup label="Template" search="Search…" items={templateItems} selected={[templateId]} recentKey={`recent:templates:${project.id}`} onPick={(value) => {
          const next = templates.find((item) => item.id === value);
          // Its people, labels, dates and fields show as chips and can be changed before creating (A04-5).
          setTemplateId(value);
          // A title typed and deleted again does not hide the template's (P11-010).
          if (next?.title && !draft.title?.trim()) update({ title: undefined });
          setMissing(undefined);
          close();
        }} />} />}
      <span className="new-issue-name"><span className="new-issue-chevron"><ChevronIcon /></span><h2>{parent ? "New sub-issue" : "New issue"}</h2></span>
      <Chip label="Type" small caret text={typeName} placeholder="Type" icon={<TypeIcon type={config?.type.key ?? ""} />} fixed={template && "Set by the template"}
        popup={(close) => <SelectPopup label="Type" items={typeItems} selected={config ? [config.type.key] : []}
          onPick={(value) => { setTypeKey(value); setMissing(undefined); close(); }} />} />
    </Head>
    {/* The fields scroll in a div: a fieldset does not shrink to the dialog, so a long description covered the chips and
        Create issue (A05-20). */}
    <div className="new-issue-body"><fieldset className="new-issue-fields" disabled={action.busy}>
      {/* A text area so a long title wraps instead of scrolling out of sight (A17-14 c); it stays one line of text: line
          breaks become spaces and Enter submits, as the field it replaces did. */}
      <textarea className="new-issue-title" aria-label="Title" placeholder={template?.title || "Issue title"} maxLength={500} value={title} data-autofocus rows={1}
        onChange={(event) => { update({ title: event.target.value.replace(/[\r\n]+/gu, " ") }); }}
        onPaste={(event) => { const lines = pastedList(event.clipboardData.getData("text/plain")); setList(lines); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
          event.preventDefault(); event.currentTarget.form?.requestSubmit();
        }} />
      <div className="new-issue-description">
        <Suspense fallback={<Loading>Loading editor…</Loading>}>
          {/* The editor reads its placeholder once, so a template change remounts it (the text is the draft's). */}
          <DescriptionEditor key={`${templateId}-${String(round)}`} busy={action.busy} doc={draft.description ?? textDoc("")} people={mentionable} onChange={(doc) => { update({ description: doc }); }}
            resolveIssueKey={resolveIssueKey} submit="creates the issue" placeholder={template?.description.content.length ? "Leave empty to use the template’s description" : "Add a description (optional)… Type / for blocks"} />
        </Suspense>
      </div>
      {/* A pasted list (Postel): the text went into the title as usual, and the dialog offers to make one issue per line. */}
      {/* One way to decline (Occam): "Keep as one title", no × beside it that did the same. */}
      {list.length > 0 && <Notice tone="info" className="new-issue-list" title={`You pasted ${String(list.length)} lines`}
        action={<><button type="button" className="secondary" onClick={() => { setList([]); }}>Keep as one title</button>
          <button type="button" className="secondary" disabled={action.busy} onClick={() => { submit(list); }}>{`Create ${String(list.length)} issues`}</button></>}>
        <p>Create one issue per line, each with the properties chosen below{staged.length > 0 ? " (the files are attached only to a single issue)" : ""}?</p>
      </Notice>}
    </fieldset></div>
    <fieldset className="new-issue-pool" disabled={action.busy} aria-label="Properties">
      {/* "none" is the empty value (X03), shown as "No priority" on the chip. */}
      <Chip label="Priority" text={priority === "none" ? "" : priorityLabel[priority] ?? ""} placeholder="No priority" icon={priority === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={priority} />}
        popup={(close) => <SelectPopup label="Priority" search="Set priority…" items={priorityItems} selected={[priority]}
          onPick={(value) => { choose({ priority: value as Issue["priority"] }); close(); }} />} />
      <Chip label="Assignees" text={names(assignees, people)} placeholder="Assignee" icon={<PersonIcon />}
        popup={() => <SelectPopup label="Assignees" search="Assignee" multi items={personItems} selected={assignees} empty="No people" recentKey={`recent:people:${project.id}`}
          onPick={(value) => { choose({ assigneeIds: toggle(assignees, value) }); }} />} />
      <Chip label="Labels" text={names(labelIds, labels)} placeholder="Labels" icon={<TagIcon />}
        popup={() => <SelectPopup label="Labels" search="Search…" multi items={labelItems} selected={labelIds} empty="No labels" recentKey={`recent:labels:${project.id}`}
          onPick={(value) => { choose({ labelIds: toggle(labelIds, value) }); }} />} />
      {show.milestone && <Chip label="Milestone" text={milestones.find((item) => item.id === milestone)?.name ?? ""} placeholder="Milestone" icon={<NavIcon name="milestones" />}
        popup={(close) => <SelectPopup label="Milestone" search="Search…" items={milestoneItems} selected={[milestone]} recentKey={milestoneKey} onPick={(value) => { setMilestone(value); close(); }} />} />}
      {/* A template's start date is shown, and can be taken off, where it sets one (P11-002); else it waits behind More. */}
      {show.start && <Chip label="Start date" over placeholder="Start date" icon={<CalendarIcon />}
        text={startDate ? `Starts ${formatDay(startDate)}` : ""}
        popup={(close) => <DuePopup key={startDate} title="Start date" caption="Work starts on this date" value={startDate} max={dueDate} onPick={(value) => { choose({ startDate: value }); }} close={close} />} />}
      <Chip label="Due date" over placeholder="Due date" icon={<CalendarIcon />}
        text={dueDate ? template?.startOffsetDays === undefined ? formatDay(dueDate) : `Due ${formatDay(dueDate)}` : ""}
        popup={(close) => <DuePopup key={dueDate} value={dueDate} min={startDate} onPick={(value) => { choose({ dueDate: value }); }} close={close} />} />
      {parent ? <Chip label="Parent" text={parent.key} placeholder="" icon={<ParentIcon />} fixed="The issue you opened this from" popup={() => null} />
        : show.parent && <Chip label="Parent" over text={parentRef?.key ?? ""} placeholder="Set parent issue…" icon={<ParentIcon />}
          popup={(close) => <ParentPopup project={project.id} value={parentRef} onPick={setParentRef} close={close} />} />}
      {show.fields && <div ref={fieldsChip} className="new-issue-fields-chip"><FieldsChip project={project.id} config={config} fields={fields}
        onChange={(next) => {
          // Only what changed is the user's own; the rest is the template's.
          setFields((now) => ({ ...now, ...Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== fields[field])) }));
          setMissing(undefined);
        }} missing={missing} /></div>}
      {(hidden > 0 || opened) && <button type="button" className="quiet new-issue-more" aria-expanded={opened} onClick={() => { setMore(opened ? "closed" : "open"); }}>
        {opened ? "Fewer properties" : `More properties (${String(hidden)})`}</button>}
    </fieldset>
    <Alert>{missing?.text ?? action.error}</Alert>
    <footer className="new-issue-foot">
      <div className="new-issue-files">
        <button type="button" className="quiet new-issue-attach" aria-label="Attach files" {...tip("Attach files")} disabled={action.busy} onClick={() => { files.current?.click(); }}><PaperclipIcon /></button>
        <input ref={files} type="file" multiple hidden onChange={(event) => {
          const chosen = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          setStaged((current) => [...current, ...chosen]);
        }} />
        {staged.length > 0 && <ul aria-label="Files to attach">{staged.map((file, at) => <li key={`${file.name}-${String(at)}`}>
          <span {...cut(file.name)}>{file.name}</span>
          <button type="button" className="quiet" aria-label={`Remove ${file.name}`} {...tip("Remove")} onClick={() => { setStaged(staged.filter((_, index) => index !== at)); }}><CloseIcon /></button>
        </li>)}</ul>}
      </div>
      {/* Create another, the shortcut, Cancel and Create issue: one group at the footer's end. Where the dialog is narrow it wraps
          onto a second line instead of running out of the dialog, so Create issue stays whole and in reach at the end (Fitts). */}
      <div className="new-issue-actions">
        {/* Stay for the next issue (Jakob: as other trackers' "Create more"); remembered on this device. */}
        <label className="check new-issue-another"><input type="checkbox" checked={another === "true"} onChange={(event) => { setAnother(event.target.checked ? "true" : "false"); }} />
          <span>Create another</span></label>
        {/* The shortcut, shown where there is a keyboard; the button names it to assistive tech (aria-keyshortcuts). */}
        <kbd className="new-issue-shortcut" aria-hidden="true">{shortcut}</kbd>
        <button type="button" className="secondary new-issue-cancel" onClick={onClose}>Cancel</button>
        {/* Busy, it says so at once in its own width, so neither it nor the shortcut beside it moves (Doherty, R12-4). */}
        <Button type="submit" className="new-issue-create" disabled={!ready} busy={action.busy} busyLabel="Creating…" aria-keyshortcuts="Control+Enter Meta+Enter"
          {...tip("Create issue", shortcut)}>Create issue</Button>
      </div>
    </footer>
  </form>;
}

/** Custom fields of the chosen type: one chip whose popover holds every field; values are sent with the issue. */
function FieldsChip({ project, config, fields, onChange, missing }: {
  project: string; config: ProjectTypes[number] | undefined; fields: FieldValues; onChange: (fields: FieldValues) => void;
  /** Required fields that Create found empty: the popover opens on the first of them and says so, as it covers the form's message (P11-005). */
  missing: { text: string; ids: string[] } | undefined;
}) {
  if (!config || config.fields.length === 0) return null;
  const count = Object.values(fields).filter((value) => value !== null).length;
  // The chip says when something in it must be filled (A07-2).
  const required = missingRequired(config, fields).length;
  return <Chip label="Fields" text={count > 0 ? `${String(count)} set${required > 0 ? `, ${String(required)} required` : ""}` : ""}
    placeholder={required > 0 ? `Fields (${String(required)} required)` : "Fields"} icon={<FieldsIcon />}
    popup={() => <div className="select-fields">
      {missing && <p className="notice error fields-missing">{missing.text.replace(/ Fill .*$/u, "")}</p>}
      <FieldInputs project={project} config={config} current={{}} edits={fields} onChange={onChange} start={missing?.ids[0]} invalid={missing?.ids} submit="creates the issue" />
    </div>} />;
}
