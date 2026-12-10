import type { IssuePatch, RichTextDoc } from "@schoty/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { api, data, message, versionTag } from "./api.ts";
import { TypeLabel } from "./Badges.tsx";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { Choice, DateChoice } from "./DatePicker.tsx";
import { priorities, priorityLabel, useAssignable, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, type Issue } from "./issues.ts";
import { useMilestones } from "./Milestones.tsx";
import { Picker } from "./Picker.tsx";

const DescriptionEditor = lazy(() => import("./Editor.tsx"));

/** The result of one save: done, or a 412 with the version the server holds now. */
type Outcome = { saved: Issue } | { conflict: number };
export type Save = (patch: IssuePatch, version?: number) => Promise<Outcome>;

/**
 * Saves one field at a time with If-Match (docs/26, V12-6). Saves run one after another, and each uses
 * the latest version this view holds unless the caller passes the version its edit started from. That older
 * version is sent only if someone else changed the issue since: newer versions this view saved itself do not
 * count, so editing one field while another saves never conflicts with the user's own change. The saved
 * issue goes straight into the cache.
 */
export function useSave(issue: Issue | undefined, reference: string): Save {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const refresh = useRefresh();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const own = useRef(new Set<number>());
  return (patch, version) => {
    const run = queue.current.catch(() => undefined).then(async (): Promise<Outcome> => {
      const cached = client.getQueryData<Issue>(key("issue", reference)) ?? issue;
      if (!cached) throw new Error("The issue is still loading.");
      const latest = cached.version;
      let sent = version ?? latest;
      while (sent < latest && own.current.has(sent + 1)) sent += 1;
      const result = await api.PATCH("/workspaces/{workspace}/issues/{issue}", {
        params: { path: { workspace, issue: cached.id }, header: { "If-Match": versionTag(sent) } }, body: patch,
      });
      if (result.response.status === 412) {
        // Load the newer version, so the conflict choice can be reviewed against it.
        void client.invalidateQueries({ queryKey: key("issue", reference), exact: true });
        return { conflict: result.error?.currentVersion ?? latest };
      }
      const saved = data(result);
      own.current.add(saved.version);
      client.setQueryData(key("issue", reference), saved);
      // Lists, boards and the rest of the view catch up in the background.
      void refresh();
      return { saved };
    });
    queue.current = run;
    return run;
  };
}

type Problem = { conflict: number } | { error: string };

/** The existing conflict choice, for one field: keep the user's edit over the newer version, or drop it. */
function Trouble({ problem, field, onRetry, onDiscard }: { problem: Problem; field: string; onRetry: (version?: number) => void; onDiscard: () => void }) {
  if ("error" in problem) return <div className="notice error" role="alert">
    <p>{problem.error} Your {field} edit is still here.</p>
    <div className="actions">
      <button type="button" onClick={() => { onRetry(); }}>Try again</button>
      <button type="button" className="secondary" onClick={onDiscard}>Discard my edits</button>
    </div>
  </div>;
  return <div className="notice error" role="alert">
    <p>Someone else changed this issue. Your {field} edit is still here. Review the latest version, then save again or discard your edit.</p>
    <div className="actions">
      <button type="button" onClick={() => { onRetry(problem.conflict); }}>Save my edits over theirs</button>
      <button type="button" className="secondary" onClick={onDiscard}>Discard my edits</button>
    </div>
  </div>;
}

/**
 * A property that saves when it changes. While a save is pending, failed or in conflict the user's value
 * stays on screen; it gives way to the issue's value once saved or discarded.
 */
function useProperty<T>(save: Save, encode: (value: T) => IssuePatch) {
  const [pending, setPending] = useState<{ value: T }>();
  const [problem, setProblem] = useState<Problem>();
  // Only the latest pick settles the field: an earlier save returning must not drop a newer pick.
  const latest = useRef(0);
  const send = (value: T, version?: number) => {
    const mine = ++latest.current;
    setPending({ value });
    setProblem(undefined);
    save(encode(value), version).then((outcome) => {
      if (mine !== latest.current) return;
      if ("conflict" in outcome) setProblem({ conflict: outcome.conflict });
      else setPending(undefined);
    }, (error: unknown) => { if (mine === latest.current) setProblem({ error: message(error) }); });
  };
  const trouble = (field: string) => problem && pending && <Trouble problem={problem} field={field}
    onRetry={(version) => { send(pending.value, version); }} onDiscard={() => { setPending(undefined); setProblem(undefined); }} />;
  return { pending, send, trouble };
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * The title edits in place: Enter or leaving the field saves, Escape puts it back. The edit keeps the
 * version it started from; a newer version that changed the title too is a conflict, any other is taken in.
 */
export function TitleField({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const [base, setBase] = useState(issue);
  const [draft, setDraft] = useState(issue.title);
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  if (issue.version > base.version && (draft === base.title || draft === issue.title || issue.title === base.title)) {
    setBase(issue);
    if (draft === base.title) setDraft(issue.title);
  }
  const stale = issue.version > base.version;
  const commit = (version = base.version) => {
    const title = draft.trim();
    if (!title || title === base.title || busy) return;
    setBusy(true);
    setProblem(undefined);
    save({ title }, version).then((outcome) => {
      if ("conflict" in outcome) setProblem({ conflict: outcome.conflict });
      else { setBase(outcome.saved); setDraft(outcome.saved.title); }
    }, (error: unknown) => { setProblem({ error: message(error) }); }).finally(() => { setBusy(false); });
  };
  return <div className="title-field">
    <input className="title-input" aria-label="Title" value={draft} required maxLength={500} readOnly={!editable} aria-busy={busy}
      data-dirty={draft !== base.title}
      onChange={(event) => { setDraft(event.target.value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape" && draft !== base.title) { event.preventDefault(); event.stopPropagation(); setDraft(base.title); setProblem(undefined); }
      }}
      onBlur={() => { if (!problem && !stale) commit(); }} />
    {stale && !problem && <div className="notice" role="status">
      <p>Someone else updated this issue while you were editing. Your edits are kept; saving will ask you to review the change.</p>
      <button type="button" className="secondary" onClick={() => { setBase(issue); setDraft(issue.title); }}>Discard my edits and load the update</button>
    </div>}
    {problem && <Trouble problem={problem} field="title" onRetry={commit} onDiscard={() => { setProblem(undefined); setBase(issue); setDraft(issue.title); }} />}
  </div>;
}

/** Unsaved descriptions by issue, with the version each started from, so closing the view loses no text. */
const drafts = new Map<string, { doc: RichTextDoc; base: Issue }>();

/**
 * The description keeps unsaved text through a failed save, a conflict or closing the view, until the user
 * saves or discards it.
 */
export function DescriptionField({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const [base, setBase] = useState(() => drafts.get(issue.id)?.base ?? issue);
  const [draft, setDraft] = useState(() => drafts.get(issue.id)?.doc);
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const same = (a: Issue, b: Issue) => JSON.stringify(a.description) === JSON.stringify(b.description);
  if (issue.version > base.version && (draft === undefined || same(issue, base))) {
    setBase(issue);
    if (draft === undefined && !same(issue, base)) setEditorKey(editorKey + 1);
  }
  const stale = issue.version > base.version;
  const reset = (next: Issue) => { drafts.delete(issue.id); setProblem(undefined); setDraft(undefined); setBase(next); setEditorKey((key) => key + 1); };
  const commit = (version = base.version) => {
    if (!draft) return;
    setBusy(true);
    setProblem(undefined);
    save({ description: draft }, version).then((outcome) => {
      if ("conflict" in outcome) setProblem({ conflict: outcome.conflict });
      else reset(outcome.saved);
    }, (error: unknown) => { setProblem({ error: message(error) }); }).finally(() => { setBusy(false); });
  };
  return <div className="field description-field"><span id="description-label">Description</span>
    <Suspense fallback={<p role="status">Loading editor…</p>}>
      <DescriptionEditor key={editorKey} doc={draft ?? base.description} editable={editable} onChange={(description) => {
        drafts.set(issue.id, { doc: description, base });
        setDraft(description);
      }} />
    </Suspense>
    {stale && draft && !problem && <div className="notice" role="status">
      <p>Someone else updated this description while you were editing. Your edits are kept; saving will ask you to review the change.</p>
    </div>}
    {problem && <Trouble problem={problem} field="description" onRetry={commit} onDiscard={() => { reset(issue); }} />}
    {draft && !problem && <div className="actions">
      <button type="button" disabled={busy} onClick={() => { commit(); }}>Save description</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { reset(base); }}>Cancel</button>
    </div>}
  </div>;
}

function Row({ children }: { children: ReactNode }) {
  return <div className="prop-row">{children}</div>;
}

/** Custom fields save together: text and number fields are typed, so a save per keystroke would be noise. */
function Fields({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const config = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type);
  const [edits, setEdits] = useState<FieldValues>({});
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const current = Object.fromEntries((issue.customFields ?? []).map((item) => [item.fieldId, item.value ?? null]));
  const changed = Object.keys(edits).length > 0;
  const commit = (version?: number) => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    save({ customFields: fieldChanges(edits) }, version).then((outcome) => {
      if ("conflict" in outcome) setProblem({ conflict: outcome.conflict });
      else setEdits({});
    }, (error: unknown) => { setProblem({ error: message(error) }); }).finally(() => { setBusy(false); });
  };
  if (!config || config.fields.length === 0) return null;
  return <form className="prop-fields" onSubmit={(event) => { event.preventDefault(); commit(); }}>
    <fieldset disabled={!editable} aria-busy={busy}>
      <FieldInputs project={issue.projectId} config={config} current={current} edits={edits} onChange={setEdits} />
      {problem && <Trouble problem={problem} field="fields" onRetry={commit} onDiscard={() => { setProblem(undefined); setEdits({}); }} />}
      {changed && !problem && <button type="submit">Save fields</button>}
    </fieldset>
  </form>;
}

/** The properties column: each picker saves on change with If-Match (docs/26, V12-6). */
export function PropertiesAside({ issue, save, editable, projectName }: { issue: Issue; save: Save; editable: boolean; projectName: string }) {
  const types = useProjectTypes(issue.projectId).data;
  const people = (useAssignable(issue.projectId).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const labels = (useProjectLabels(issue.projectId).data ?? []).map((item) => ({ id: item.id, label: item.name }));
  const milestones = useMilestones(issue.projectId).data?.filter((m) => m.state === "open" || m.id === issue.milestoneId) ?? [];
  const priority = useProperty<Issue["priority"]>(save, (value) => ({ priority: value }));
  const assignees = useProperty<string[]>(save, (value) => ({ assigneeIds: value }));
  const labelIds = useProperty<string[]>(save, (value) => ({ labelIds: value }));
  const milestone = useProperty<string>(save, (value) => ({ milestoneId: { value: value || null } }));
  const start = useProperty<string>(save, (value) => ({ startDate: { value: value || null } }));
  const due = useProperty<string>(save, (value) => ({ dueDate: { value: value || null } }));
  const names = (ids: string[], options: { id: string; label: string }[], fallback: string) => ids.map((id) => options.find((o) => o.id === id)?.label ?? fallback).join(", ") || "None";
  return <aside id="issue-aside" className="issue-aside" aria-label="Properties">
    <Row><span className="prop-label">Type</span><span className="prop-static"><TypeLabel types={types} type={issue.type} /></span></Row>
    <Row>
      <Choice label="Priority" value={priority.pending?.value ?? issue.priority} disabled={!editable}
        options={priorities.map((item) => ({ id: item, label: priorityLabel[item] ?? item }))} onChange={(value) => { priority.send(value as Issue["priority"]); }} />
      {priority.trouble("priority")}
    </Row>
    {editable ? <>
      <Row>
        <Picker label="Assignees" options={people} selected={assignees.pending?.value ?? issue.assigneeIds} nameOf={() => "Person without access"}
          onChange={(next) => { if (!sameIds(assignees.pending?.value ?? issue.assigneeIds, next)) assignees.send(next); }} />
        {assignees.trouble("assignees")}
      </Row>
      <Row>
        <Picker label="Labels" options={labels} selected={labelIds.pending?.value ?? issue.labelIds}
          onChange={(next) => { if (!sameIds(labelIds.pending?.value ?? issue.labelIds, next)) labelIds.send(next); }} />
        {labelIds.trouble("labels")}
      </Row>
    </> : <>
      <Row><span className="prop-label">Assignees</span><span className="prop-static">{names(issue.assigneeIds, people, "Person without access")}</span></Row>
      <Row><span className="prop-label">Labels</span><span className="prop-static">{names(issue.labelIds, labels, "Label")}</span></Row>
    </>}
    {(milestones.length > 0 || issue.milestoneId) && <Row>
      <Choice label="Milestone" value={milestone.pending?.value ?? issue.milestoneId ?? ""} disabled={!editable}
        options={[{ id: "", label: "None" }, ...milestones.map((m) => ({ id: m.id, label: m.state === "closed" ? `${m.name} (closed)` : m.name }))]}
        onChange={(value) => { milestone.send(value); }} />
      {milestone.trouble("milestone")}
    </Row>}
    <Row>
      <DateChoice label="Start date" value={start.pending?.value ?? issue.startDate ?? ""} disabled={!editable} onChange={(value) => { start.send(value); }} />
      {start.trouble("start date")}
    </Row>
    <Row>
      <DateChoice label="Due date" value={due.pending?.value ?? issue.dueDate ?? ""} disabled={!editable} onChange={(value) => { due.send(value); }} />
      {due.trouble("due date")}
    </Row>
    <Row><span className="prop-label">Project</span><span className="prop-static">{projectName}</span></Row>
    <Row><span className="prop-label">Updated</span><span className="prop-static"><time dateTime={issue.updatedAt}>{new Date(issue.updatedAt).toLocaleString()}</time></span></Row>
    <Fields issue={issue} save={save} editable={editable} />
  </aside>;
}
