import { NavIcon, PriorityIcon } from "@schoty/design-tokens";
import { labelOptions } from "./labels.tsx";
import type { IssuePatch, RichTextDoc } from "@schoty/sdk";
import { Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { RichText } from "./Activity.tsx";
import { APIError, isRefusal, message } from "./api.ts";
import { BlockedBadge, TypeLabel } from "./Badges.tsx";
import { FieldInputs, fieldChanges, fieldText, namedFields, refusedValues, type FieldValues } from "./CustomFields.tsx";
import { Value } from "./DatePicker.tsx";
import { announce } from "./announce.tsx";
import { CONTROLS } from "./focus.ts";
import { isSubmitChord } from "./keyboard.ts";
import { LazyEditor as DescriptionEditor } from "./chunk.tsx";
import { imageSource, NotAttached, Relations, useAttach, useIssueKeys, useOwnImages } from "./IssueLinks.tsx";
import { cueChange, savedHere, type Save } from "./issueSave.ts";
import { priorityLabel, useAssignable, useMentionable, usePeople, useProjectLabels, useProjectTypes, useRefresh, useScope, useUnnamed, type Issue } from "./issues.ts";
import { useMilestones } from "./Milestones.tsx";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { Popover } from "./Popover.tsx";
import { ActivityIcon } from "./icons/activity.tsx";
import { CalendarIcon, NoPriorityIcon, PersonIcon, TagIcon } from "./icons/issue-chrome.tsx";
import { useApprovals } from "./IssueMenu.tsx";
import { DuePopup } from "./NewIssuePopups.tsx";
import { milestoneItems, milestonesFor, priorityItems } from "./propertyItems.tsx";
import { Avatar, Chip, Dot } from "./PropertyChip.tsx";
import { SelectPopup } from "./SelectPopup.tsx";
import { StatusHistory } from "./StatusHistory.tsx";
import { StatusProperty } from "./Transitions.tsx";
import { formatDateTime, formatDay } from "./time.ts";
import { holdUnsaved } from "./unsaved.ts";
import { plainText, sameDoc, sameText } from "./richtext.ts";
import { useRoute } from "./route.ts";
import { Loading } from "./loading.tsx";
import { usePreference } from "./prefs.ts";
import { Section } from "./ux/Layout.tsx";
import { Marker } from "./ux/Marker.tsx";
import { Progress } from "./ux/Progress.tsx";
import { tip } from "./tooltip.ts";

/** A date as the chips show it ("Dec 12, 2026"), or nothing. */
const shortDay = (day: string) => day ? formatDay(day) : "";


/** `refused`: the server will not take this value, so sending it again cannot help (R03c-9). */
type Problem = { conflict: number } | { error: string; refused?: boolean };

/**
 * The existing conflict choice, for one field: keep the user's edit over the newer version, or drop it. `kept` replaces
 * "Your <field> edit is still here."; `children` go under the text. `change` opens the field again: offered instead of
 * Try again when the server refused the value itself. In a conflict either choice loses someone's work, so neither is
 * drawn as the primary action, and the notice warns: nothing failed (R03b-14, as Conflict.tsx).
 */
function Trouble({ problem, field, kept = `Your ${field} edit is still here.`, onRetry, onDiscard, change, children }: {
  problem: Problem; field: string; kept?: string; onRetry: (version?: number) => void; onDiscard: () => void;
  change?: { name: string; open: () => void } | undefined; children?: ReactNode;
}) {
  if ("error" in problem) return <div className="notice error" role="alert">
    <p>{problem.error} {kept}</p>
    {/* Secondary: the issue view's one filled button is its next step (Von Restorff). Discard first, the way on last at the end
        edge, in the order of every dialog footer (Jakob's law). */}
    <div className="actions">
      <button type="button" className="secondary" onClick={onDiscard}>Discard my edits</button>
      {problem.refused && change ? <button type="button" className="secondary" onClick={change.open}>{change.name}</button>
        : <button type="button" className="secondary" onClick={() => { onRetry(); }}>Try again</button>}
    </div>
  </div>;
  return <div className="notice warning" role="alert">
    {/* The newer version may be the reader's own, from another tab (A09-4): the text blames no one. */}
    <p>This issue changed since you started editing, in another tab or by someone else. {kept} Review the latest version, then save again or discard your edit.</p>
    {children}
    <div className="actions">
      <button type="button" className="secondary" onClick={onDiscard}>Discard my edits</button>
      <button type="button" className="secondary" onClick={() => { onRetry(problem.conflict); }}>Save my edits over the newer version</button>
    </div>
  </div>;
}

/** People or labels put on (true) or taken off, on top of whoever else changes the list meanwhile. */
type Toggles = Record<string, boolean>;
const toggled = (ids: string[], toggles: Toggles = {}) => [...ids.filter((id) => toggles[id] !== false), ...Object.keys(toggles).filter((id) => toggles[id] && !ids.includes(id))];

/**
 * A property that saves when it changes. While a save is pending, failed or in conflict the user's value
 * stays on screen; it gives way to the issue's value once saved or discarded. A value is saved from the issue as it was when
 * it was picked, so trying again later cannot undo what someone else set meanwhile; a change to a list (`encode` gives a
 * function) is made on the list as it is by then.
 */
function useProperty<T>(issue: Issue, save: Save, encode: (value: T) => IssuePatch | ((latest: Issue) => IssuePatch)) {
  const [pending, setPending] = useState<{ value: T; from: Issue }>();
  const [problem, setProblem] = useState<Problem>();
  // Only the latest pick settles the field: an earlier save returning must not drop a newer pick.
  const latest = useRef(0);
  const send = (value: T, version?: number) => {
    const mine = ++latest.current;
    const from = pending?.from ?? issue;
    const change = encode(value);
    setPending({ value, from });
    setProblem(undefined);
    save(change, version ?? (typeof change === "function" ? undefined : from)).then((outcome) => {
      if (mine !== latest.current) return;
      if ("conflict" in outcome) setProblem({ conflict: outcome.conflict });
      else setPending(undefined);
    }, (error: unknown) => { if (mine === latest.current) setProblem({ error: message(error), refused: isRefusal(error) }); });
  };
  const trouble = (field: string, change?: { name: string; open: () => void }) => problem && pending && <Trouble problem={problem} field={field} change={change}
    onRetry={(version) => { send(pending.value, version); }} onDiscard={() => { setPending(undefined); setProblem(undefined); }} />;
  return { pending, send, trouble };
}

/** What is being saved now, by field and issue, oldest first: another view of the same issue may have started it. */
const sending = new Map<string, unknown[]>();
const flying = (field: string) => sending.get(field) ?? [];
const takeOff = (field: string, value: unknown) => { sending.set(field, [...flying(field), value]); };
const land = (field: string) => { const rest = flying(field).slice(1); if (rest.length > 0) sending.set(field, rest); else sending.delete(field); };

/** Titles typed and not saved, by issue, with the version each started from, kept as descriptions are (`drafts`). */
const titles = new Map<string, { title: string; base: Issue }>();
holdUnsaved(() => titles.size > 0, () => [...titles.values()].map(({ title, base }) => ({ label: `Title of ${base.key}`, text: title, issue: base.id })));

/**
 * The title edits in place: Enter or leaving the field saves, Escape puts it back. The edit keeps the
 * version it started from; a newer version that changed the title too is a conflict, any other is taken in. A title not
 * saved yet outlives the view and saves when the issue is opened again.
 */
export function TitleField({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const [base, setBase] = useState(() => titles.get(issue.id)?.base ?? issue);
  const [draft, setDraft] = useState(() => titles.get(issue.id)?.title ?? issue.title);
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const line = `title:${issue.id}`;
  if (issue.version > base.version && ((draft === base.title && busy === 0) || draft === issue.title || issue.title === base.title)) {
    setBase(issue);
    if (draft === base.title) setDraft(issue.title);
  }
  const stale = issue.version > base.version;
  // Handlers and the flush on leaving read the latest state, not the render they were made in. `sent`: this view's last save.
  const now = useRef<{ base: Issue; paused: boolean; sent?: string }>({ base, paused: false });
  // While a save runs, the text it replaces is an edit too: putting it back must be saved after it.
  const type = (title: string) => {
    setDraft(title);
    if (title === now.current.base.title && flying(line).length === 0) titles.delete(issue.id);
    else titles.set(issue.id, { title, base: now.current.base });
  };
  const commit = (version?: number) => {
    const typed = titles.get(issue.id)?.title;
    if (typed === undefined) return;
    const from = now.current.base;
    const title = typed.trim();
    const running = flying(line);
    const last = running.length > 0 ? String(running.at(-1)) : from.title;
    // An emptied title is not saved; the saved one comes back, and the reason is said (A04-7).
    if (!title) announce("An issue needs a title. The saved title is back.", { failure: true });
    if (!title || (version === undefined && title === last && (running.length === 0 || now.current.sent === title))) {
      type(last);
      if (running.length === 0) setProblem(undefined);
      return;
    }
    setBusy((count) => count + 1);
    setProblem(undefined);
    now.current.sent = title;
    takeOff(line, title);
    save({ title }, version ?? from).then((outcome) => {
      land(line);
      if ("conflict" in outcome) { setProblem({ conflict: outcome.conflict }); return; }
      now.current.base = outcome.saved;
      setBase(outcome.saved);
      setProblem(undefined);
      const latest = titles.get(issue.id)?.title;
      if (flying(line).length === 0 && (latest === undefined || latest === typed || latest === outcome.saved.title)) { titles.delete(issue.id); setDraft(outcome.saved.title); }
      else if (latest !== undefined) titles.set(issue.id, { title: latest, base: outcome.saved }); // Typing while the save ran stays.
    }, (error: unknown) => { land(line); setProblem({ error: message(error) }); }).finally(() => { setBusy((count) => count - 1); });
  };
  const flush = useRef(commit);
  useEffect(() => { now.current.base = base; now.current.paused = Boolean(problem) || stale; flush.current = commit; });
  // A title kept from an earlier visit saves again, and so does one that had to wait for a change that was taken back.
  useEffect(() => { if (!now.current.paused && document.activeElement !== field.current) flush.current(); }, [stale]);
  useEffect(() => () => { if (!now.current.paused) flush.current(); }, []);
  const discard = () => { titles.delete(issue.id); setProblem(undefined); setBase(issue); setDraft(issue.title); };
  // A title someone else changed is cued where it shows (selective attention); this view's own save is not.
  const seen = useRef(issue.title);
  useLayoutEffect(() => {
    if (seen.current === issue.title) return;
    seen.current = issue.title;
    if (now.current.sent !== issue.title && flying(line).length === 0 && !savedHere(issue.id, issue.version, "title")) cueChange(field.current, `The title of ${issue.key} changed.`);
  }, [issue.title, issue.key, issue.id, issue.version, line]);
  return <div className="title-field">
    {/* A text area, so a long title wraps (A17-18); it stays one paragraph: Enter saves and line breaks become spaces. */}
    <textarea ref={field} className="title-input" aria-label="Title" value={draft} required maxLength={500} readOnly={!editable} aria-busy={busy > 0} rows={1}
      data-dirty={draft !== base.title}
      onChange={(event) => { type(event.target.value.replace(/[\r\n]+/gu, " ")); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape" && draft !== base.title) { event.preventDefault(); event.stopPropagation(); type(base.title); setProblem(undefined); }
      }}
      onBlur={() => { if (!problem && !stale) commit(); }} />
    {stale && !problem && <div className="notice" role="status">
      <p>This issue changed while you were editing, in another tab or by someone else. Your edits are kept; saving will ask you to review the change.</p>
      <button type="button" className="secondary" onClick={discard}>Discard my edits and load the update</button>
    </div>}
    {problem && <Trouble problem={problem} field="title" onRetry={commit} onDiscard={discard} />}
  </div>;
}

/** Unsaved descriptions by issue, with the version each started from, so closing the view loses no text. */
const drafts = new Map<string, { doc: RichTextDoc; base: Issue }>();
// They live in this tab only: leaving the page while any is held asks first (A05-2).
holdUnsaved(() => drafts.size > 0, () => [...drafts.values()].map(({ doc, base }) => ({ label: `Description of ${base.key}`, text: plainText(doc), issue: base.id })));

/**
 * The server's reason when the description itself is refused (422 invalid_document), said in words (A05-1): the server's
 * own reason when it gives one (A05-14), else a general one that does not guess at the cause.
 */
const saveError = (error: unknown) => {
  const refused = error instanceof APIError ? error.problem?.fieldErrors?.find((item) => item.field === "description" && item.code === "invalid_document") : undefined;
  if (!refused) return message(error);
  return refused.message ? `The description could not be saved. ${refused.message.replace(/\.?$/u, ".")}`
    : "The description contains something Schoty cannot store. Remove what you last pasted or inserted and the description saves again.";
};

const blank = (doc: RichTextDoc) => (doc.content as { type?: string; content?: unknown[] }[]).every((node) => node.type === "paragraph" && !node.content?.length);

/**
 * The description is always the editor (ADR 0085): it saves itself a second after typing stops,
 * when focus leaves it and when the view closes. The edit keeps the version it started from, so a newer
 * version from someone else is a conflict with the usual choice. Unsaved text survives a failed save, a
 * conflict or closing the view. With no edit pending, a newer version from someone else replaces the text.
 */
export function DescriptionField({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const people = useMentionable(issue.projectId);
  const { workspace } = useScope();
  const { attach, failed: notAttached } = useAttach(issue);
  const ownsAttachment = useOwnImages(issue.id);
  const resolveIssueKey = useIssueKeys();
  const route = useRoute();
  const [base, setBase] = useState(() => drafts.get(issue.id)?.base ?? issue);
  const [draft, setDraft] = useState(() => drafts.get(issue.id)?.doc);
  const [problem, setProblem] = useState<Problem>();
  const [saving, setSaving] = useState<"saving" | "saved">();
  const [editorKey, setEditorKey] = useState(0);
  // Compared as text, not as JSON strings: the server answers in its canonical form with keys in another order (A05-4).
  const same = sameText;
  const line = `description:${issue.id}`;
  // A newer version that left the description alone is taken in under the edit too (P14-003).
  if (issue.version > base.version && (draft === undefined || same(issue.description, base.description))) {
    setBase(issue);
    // A mentioned issue's new title or status shows too, but not under an edit.
    if (draft === undefined && !sameDoc(issue.description, base.description)) setEditorKey(editorKey + 1);
  }
  // Timers and the unmount flush read the latest state, not the render they were made in.
  const now = useRef({ draft, base, problem });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // An autosave is waiting for its second; hiding the page sends it at once.
  const scheduled = useRef(false);
  const commit = (version?: number, keepalive = false) => {
    clearTimeout(timer.current);
    scheduled.current = false;
    const { draft: doc, base: from } = now.current;
    if (!doc) return;
    setSaving("saving");
    setProblem(undefined);
    takeOff(line, doc);
    save({ description: doc }, version ?? from, keepalive).then((outcome) => {
      land(line);
      if ("conflict" in outcome) { setProblem({ conflict: outcome.conflict }); setSaving(undefined); return; }
      setBase(outcome.saved);
      // An earlier save may have failed while this one waited: its text is in this one.
      setProblem(undefined);
      // Typing while the save ran is still a draft, now against the saved version. It is read from `drafts`, which an edit
      // sets at once: `now` follows a render later, and an edit made in between was dropped as if it had been saved.
      // "Saved" is said only once no later save is on its way and what is stored is what the editor shows.
      const latest = drafts.get(issue.id)?.doc;
      if (flying(line).length > 0) { if (latest) drafts.set(issue.id, { doc: latest, base: outcome.saved }); }
      else if (!latest || latest === doc || same(latest, outcome.saved.description)) {
        // Discarded while it was being saved: the editor shows the text from before it.
        if (!latest && !same(now.current.base.description, outcome.saved.description)) setEditorKey((key) => key + 1);
        drafts.delete(issue.id); setDraft(undefined); setSaving("saved");
      } else { drafts.set(issue.id, { doc: latest, base: outcome.saved }); setSaving(undefined); }
    }, (error: unknown) => { land(line); setProblem({ error: saveError(error) }); setSaving(undefined); });
  };
  const flush = useRef(commit);
  useEffect(() => { now.current = { draft, base, problem }; flush.current = commit; });
  const schedule = () => {
    clearTimeout(timer.current);
    scheduled.current = true;
    timer.current = setTimeout(() => { flush.current(); }, 1000);
  };
  useEffect(() => {
    // A draft kept from an earlier visit saves again; closing the view saves what is pending.
    if (now.current.draft) schedule();
    // Hiding the tab, closing it or reloading sends a waiting autosave at once, so the last second of typing is not lost (A05-2).
    const hide = () => { if (scheduled.current && !now.current.problem && (document.visibilityState === "hidden")) flush.current(undefined, true); };
    const leave = () => { if (scheduled.current && !now.current.problem) flush.current(undefined, true); };
    document.addEventListener("visibilitychange", hide);
    addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      removeEventListener("pagehide", leave);
      if (now.current.draft && !now.current.problem) flush.current();
    };
  }, []);
  // How the text stands, in the section's head beside its name (mental model: saved or not is visible; Zeigarnik: an edit not
  // yet saved is marked). The place is there before anything is typed, so its words never move the text (R03b-13).
  const state = editable && !problem ? saving === "saving" ? "Saving…" : saving === "saved" ? "Saved" : draft ? "not-saved" : "" : "";
  const checklist = issue.checklist && issue.checklist.total > 0 ? issue.checklist : undefined;
  return <Section level={2} title="Description" className="description-field" actions={<>
    {checklist && <Progress compact done={checklist.done} total={checklist.total} label="Checklist" className="description-checklist" />}
    <span className="save-state muted" role="status">{state === "not-saved" ? <><Marker tone="unsaved">Not saved yet</Marker><span className="visually-hidden"> Saves by itself in a moment.</span></> : state}</span>
  </>}>
    <Suspense fallback={<Loading>Loading editor…</Loading>}>
      <DescriptionEditor revision={editorKey} doc={draft ?? base.description} editable={editable} insert people={people} onAttach={attach}
        imageSource={imageSource(workspace, issue.id)} ownsAttachment={ownsAttachment} resolveIssueKey={resolveIssueKey}
        issueRoute={(key) => ({ ...route, issue: key })} placeholder={editable ? "Add a description… Type / for blocks, @ to mention someone" : undefined}
        onBlur={() => { if (now.current.draft && !now.current.problem) commit(); }}
        onChange={(description) => {
          // The editor fills an empty document with an empty paragraph; that, or getting back to the saved text, is no edit,
          // unless a save is replacing that text right now: then putting it back has to be saved after it.
          if (flying(line).length === 0 && (same(description, base.description) || (blank(description) && blank(base.description)))) {
            drafts.delete(issue.id);
            setDraft(undefined);
            clearTimeout(timer.current);
            scheduled.current = false;
            // Back at the saved text there is nothing left to retry; a conflict still needs its choice.
            if (now.current.problem && "error" in now.current.problem) setProblem(undefined);
            return;
          }
          drafts.set(issue.id, { doc: description, base });
          setDraft(description);
          setSaving(undefined);
          // A conflict pauses autosave until its choice is made (ADR 0085); after a failed save, editing tries again, so
          // removing what the server refused saves by itself (A05-1).
          if (!now.current.problem || "error" in now.current.problem) schedule();
        }} />
    </Suspense>
    <NotAttached files={notAttached} />
    {problem && <Trouble problem={problem} field="description"
      kept={`Your description edit is still here, in this tab only: reloading or closing the page loses it.${"error" in problem ? " Editing it tries again." : ""}`}
      onRetry={(version) => { commit(version); }} onDiscard={() => {
        drafts.delete(issue.id); setProblem(undefined); setDraft(undefined); setBase(issue); setEditorKey((key) => key + 1);
      }}>
      {/* The conflict asks to review the latest version: it is shown here, read-only, once loaded (A17-15). */}
      {"conflict" in problem && issue.version > base.version && <details className="conflict-latest">
        <summary>Show the latest version</summary>
        {/* A box of its own height that scrolls, reachable by keyboard, so a long text leaves the choice in view (R03b-14). */}
        <div className="conflict-text" role="region" aria-label="Latest version" tabIndex={0}><RichText doc={issue.description} issue={issue.id} /></div>
      </details>}
    </Trouble>}
  </Section>;
}

function Row({ children }: { children: ReactNode }) {
  return <div className="prop-row">{children}</div>;
}

/** Custom field values typed and not saved, by issue, with the issue as it was at the first of them: someone may change the same field meanwhile. */
const fieldDrafts = new Map<string, { edits: FieldValues; from: Issue }>();
holdUnsaved(() => fieldDrafts.size > 0, () => [...fieldDrafts.values()].map(({ edits, from }) => ({ label: `Fields of ${from.key}`, issue: from.id,
  text: Object.values(edits).map((value) => value?.text ?? value?.decimal ?? value?.integer?.toString() ?? "").filter(Boolean).join("\n") })));

/**
 * Custom fields read as label/value rows; any value opens one popover with every field, which save together
 * (text and number fields are typed, so a save per keystroke would be noise). Closing it keeps the edits: each
 * edited row shows its new value and "Not saved" until Save fields or Discard, also after the properties or the issue were closed.
 */
function Fields({ issue, save, editable }: { issue: Issue; save: Save; editable: boolean }) {
  const types = useProjectTypes(issue.projectId);
  const config = types.data?.find((item) => item.type.key === issue.type);
  const late = useLate("fields", types, types.isSuccess && !config?.fields.length);
  // Names of everyone a value may hold, a disabled account included (A12-2).
  const people = [...usePeople([issue.projectId])].map(([person, label]) => ({ id: person, label }));
  const nameless = useUnnamed(issue.projectId)("Person without access");
  const id = useId();
  // The row whose value was pressed: the popover opens beside it, so its label and value stay in view (R03c-4).
  const anchor = useRef<HTMLElement>(null);
  // The field whose value was pressed: the popover opens on it (P13-006).
  const [start, setStart] = useState<string>();
  const [edits, setEdits] = useState<FieldValues>(() => fieldDrafts.get(issue.id)?.edits ?? {});
  const edit = (next: FieldValues) => {
    if (Object.keys(next).length === 0) fieldDrafts.delete(issue.id);
    else fieldDrafts.set(issue.id, { edits: next, from: fieldDrafts.get(issue.id)?.from ?? issue });
    setEdits(next);
  };
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const current = Object.fromEntries((issue.customFields ?? []).map((item) => [item.fieldId, item.value ?? null]));
  const changed = Object.keys(edits).length > 0;
  const commit = (version?: number) => {
    if (busy || !changed) return;
    const wrong = refusedValues(config, edits);
    if (wrong.length > 0) { setProblem({ error: wrong.map((field) => field.text).join(" ") }); return; }
    setBusy(true);
    setProblem(undefined);
    save({ customFields: fieldChanges(edits) }, version ?? fieldDrafts.get(issue.id)?.from).then((outcome) => {
      if ("conflict" in outcome) { setProblem({ conflict: outcome.conflict }); return; }
      // What was typed while the save ran stays, not saved yet.
      const rest = Object.fromEntries(Object.entries(fieldDrafts.get(issue.id)?.edits ?? {}).filter(([field, value]) => !(field in edits) || value !== edits[field]));
      edit(rest);
      if (Object.keys(rest).length === 0) document.getElementById(`${id}-pop`)?.hidePopover();
    }, (error: unknown) => { setProblem({ error: message(namedFields(error, config?.definitions)) }); }).finally(() => { setBusy(false); });
  };
  if (late) return late;
  if (!config || config.fields.length === 0) return null;
  // More than seven fields: the ones without a value fold under one line that counts them (Miller, Hick); a value never hides.
  const rows = config.fields.map((binding) => {
      const field = config.definitions.find((item) => item.id === binding.fieldId);
      if (!field) return null;
      const edited = field.id in edits;
      const text = fieldText(field, edited ? edits[field.id] : current[field.id], people, nameless);
      // An inactive field shows only a value the issue still has (ADR 0015, A07b-1).
      if (!field.definition.active && !text && !edited) return null;
      // A web address reads as a link, so what edits it is a button beside it (P13-007).
      const link = field.definition.kind === "url" && !edited ? webAddress(text) : undefined;
      const open = (event: { currentTarget: HTMLButtonElement }) => { anchor.current = event.currentTarget.closest<HTMLElement>(".prop"); setStart(field.id); };
      const label = <span className="prop-label" id={`${id}-${field.id}`}>{field.definition.name}{!field.definition.active && " (inactive)"}</span>;
      if (link) return <div key={field.id} className="prop">
        {label}
        <span className="prop-link"><a href={link} target="_blank" rel="noopener noreferrer nofollow" data-tooltip={text}>{text.replace(/^https?:\/\/(?:www\.)?/u, "")}<span className="visually-hidden"> (opens in a new tab)</span></a>
          {editable && <button type="button" className="quiet icon-button" popoverTarget={`${id}-pop`} aria-label={`Edit ${field.definition.name}`} data-tooltip="Edit" onClick={open}><ActivityIcon name="edit" /></button>}</span>
      </div>;
      return <div key={field.id} className="prop">
        {label}
        <button type="button" className="prop-value" disabled={!editable} popoverTarget={`${id}-pop`} aria-labelledby={`${id}-${field.id} ${id}-${field.id}-value${edited ? ` ${id}-${field.id}-unsaved` : ""}`}
          onClick={open}>
          <Value id={`${id}-${field.id}-value`} text={text} placeholder={editable ? "Add value" : "None"} />
          {/* The space keeps the visible text inside the accessible name (WCAG 2.5.3). */}
          {edited && <> <span id={`${id}-${field.id}-unsaved`} className="prop-unsaved">Not saved</span></>}
        </button>
      </div>;
    }).filter((row) => row !== null);
  const valued = new Set(config.fields.filter((binding) => binding.fieldId in edits || current[binding.fieldId] !== null && current[binding.fieldId] !== undefined).map((binding) => binding.fieldId));
  const fold = rows.length > 7 ? rows.filter((row) => !valued.has(String(row.key))) : [];
  const shown = rows.filter((row) => !fold.includes(row));
  if (rows.length === 0) return null;
  return <Section level={3} role="group" title="Fields" className="prop-group">
    {shown}
    {fold.length > 0 && <details className="prop-more"><summary>{`Show ${String(fold.length)} empty fields`}</summary><div className="prop-more-body">{fold}</div></details>}
    {editable && <Popover id={`${id}-pop`} anchor={anchor} label="Fields" className="fields-pop" placement={{ gap: 16 }}
      onClosed={() => {
        // The control that opened it may have been replaced (a web address turns from a link into a button).
        if (!document.activeElement || document.activeElement === document.body) anchor.current?.querySelector("button")?.focus();
      }}>
      {/* Enter sends it from a one-line field, Ctrl/⌘ Enter from one of several lines, as every form does (Jakob's law). */}
      <form className="prop-fields" onSubmit={(event) => { event.preventDefault(); commit(); }}
        onKeyDown={(event) => { if (isSubmitChord(event) && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); commit(); } }}>
        <fieldset aria-busy={busy}>
          <FieldInputs project={issue.projectId} config={config} current={current} edits={edits} onChange={edit} start={start} submit="saves the fields" />
          {/* Always at the popover's bottom edge, over the form that scrolls, so the way to save is in view from the first
              change on and appears without moving anything (R03c-21). Unavailable, not disabled, until a value changes: the
              Tab order stays the same. */}
          <div className="prop-fields-foot">
            {problem ? <Trouble problem={problem} field="fields" onRetry={commit} onDiscard={() => { setProblem(undefined); edit({}); }} />
              : <div className="actions dialog-actions">
                <button type="button" className="secondary" aria-disabled={!changed || undefined} onClick={() => {
                  if (!changed) return;
                  edit({});
                  document.getElementById(`${id}-pop`)?.hidePopover();
                }}>Discard</button>
                <button type="submit" aria-disabled={!changed || undefined}>Save fields</button>
              </div>}
          </div>
        </fieldset>
      </form>
    </Popover>}
  </Section>;
}

/** The address of a web page a person may open, or nothing for any other text. */
const webAddress = (value: string) => { try { return ["https:", "http:"].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; } };

/** A read-only property: label and value. */
function Static({ label, children }: { label: string; children: ReactNode }) {
  return <Row><div className="prop"><span className="prop-label">{label}</span><div className="prop-static">{children}</div></div></Row>;
}

/** Who approved the current status (ADR 0055); shown once someone has. */
function ApprovalsRow({ issue }: { issue: Issue }) {
  const { user } = useScope();
  const list = useApprovals(issue);
  const late = useLate("approvals", list, list.data?.length === 0);
  if (late) return late;
  if (list.error && !list.data) return <LoadFailed inline what="The approvals" error={list.error} busy={list.isFetching} onRetry={() => list.refetch()} />;
  if (!list.data?.length) return null;
  return <Static label="Approvals"><ul className="prop-list" aria-label="Approved by">{list.data.map((item) =>
    <li key={item.userId}><span {...tip(`Approved ${formatDateTime(item.approvedAt)}`)}>{item.userId === user ? "You" : item.displayName}</span></li>)}</ul></Static>;
}

/**
 * Whether the panel is itself a Tab stop: when it scrolls and holds nothing else a keyboard can reach (a guest's read-only
 * rows), so its last rows could not be brought into view without a pointer (WCAG 2.1.1).
 */
function useScrollStop(panel: RefObject<HTMLElement | null>) {
  const [stop, setStop] = useState(false);
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const check = () => {
      setStop(element.scrollHeight > element.clientHeight + 1 && /auto|scroll/u.test(getComputedStyle(element).overflowY)
        && ![...element.querySelectorAll<HTMLElement>(CONTROLS)].some((item) => !item.matches(":disabled") && item.checkVisibility()));
    };
    // Its own size, and the rows that come and go or turn read-only in it.
    const sized = new ResizeObserver(check), changed = new MutationObserver(check);
    sized.observe(element);
    changed.observe(element, { childList: true, subtree: true, attributeFilter: ["disabled"] });
    check();
    return () => { sized.disconnect(); changed.disconnect(); };
  }, [panel]);
  return stop;
}

/**
 * A ref for a property row that flashes when the issue's `value` changes while nothing of this view's own is on its way
 * (`own`) and the version was not saved from this tab (a popup of the issue's menu): a change by someone else, or in another
 * tab, is cued where it shows (Laws of UX: selective attention, change blindness), and said with `text`. One's own pick is not
 * cued: the person is looking at it, and its own message says it.
 */
function useChangedElsewhere<T extends Element>(value: string, own: boolean, text: string, issue: Pick<Issue, "id" | "version">, field: keyof IssuePatch) {
  const ref = useRef<T>(null);
  const last = useRef(value);
  const { id, version } = issue;
  useLayoutEffect(() => {
    if (last.current === value) return;
    last.current = value;
    if (!own && !savedHere(id, version, field)) cueChange(ref.current, text);
  }, [value, own, text, id, version, field]);
  return ref;
}

/** A property row whose value can change under the reader: it flashes when someone else changes it. */
function Watched({ issue, field, value, own, text, children }: {
  issue: Pick<Issue, "id" | "version">; field: keyof IssuePatch; value: string; own: boolean; text: string; children: ReactNode;
}) {
  const ref = useChangedElsewhere<HTMLDivElement>(value, own, text, issue, field);
  return <div ref={ref} className="prop-row">{children}</div>;
}

/**
 * One labelled group of the properties column (Laws of UX: chunking, Miller, common region, proximity): a small heading over
 * at most seven rows that belong together, space between groups instead of rules (Occam).
 */
function PropGroup({ title, children }: { title: string; children: ReactNode }) {
  return <Section level={3} role="group" title={title} className="prop-group">{children}</Section>;
}

/**
 * The properties column (ADR 0086): label/value rows whose values are buttons that open the ADR 0073 pickers, no
 * inputs at rest (ADR 0084); each pick saves on change with If-Match (docs/26, V12-6), shown at once (Doherty). Laws of UX:
 * the rows come in labelled groups of at most seven, each a bounded card (chunking, Miller, common region): status, priority and
 * people first (serial position: Status is the first row, the most used values next, in the order they always had), then planning, relations, custom fields, and the rarely needed facts (type,
 * project, creator, last update) folded behind "Show 4 more" (Hick, Pareto); the status history ends the column. A value
 * someone else changes flashes in its row (selective attention); a save that fails or meets a newer version says so in the
 * row itself, with what was kept (conflicts at the field, peak-end).
 */
export function PropertiesAside({ issue, save, editable, projectName }: { issue: Issue; save: Save; editable: boolean; projectName: string }) {
  const refresh = useRefresh();
  const { user } = useScope();
  const types = useProjectTypes(issue.projectId).data;
  const people = (useAssignable(issue.projectId).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const unnamed = useUnnamed(issue.projectId);
  const known = usePeople([issue.projectId]);
  const labels = labelOptions(useProjectLabels(issue.projectId).data);
  const milestonesRead = useMilestones(issue.projectId);
  const milestones = milestonesFor(issue, milestonesRead.data);
  const lateMilestones = useLate("milestones", milestonesRead, milestones.length === 0 && !issue.milestoneId);
  const priority = useProperty<Issue["priority"]>(issue, save, (value) => ({ priority: value }));
  const assignees = useProperty<Toggles>(issue, save, (value) => ({ assigneeIds }) => ({ assigneeIds: toggled(assigneeIds, value) }));
  const labelIds = useProperty<Toggles>(issue, save, (value) => ({ labelIds: ids }) => ({ labelIds: toggled(ids, value) }));
  const milestone = useProperty<string>(issue, save, (value) => ({ milestoneId: { value: value || null } }));
  const start = useProperty<string>(issue, save, (value) => ({ startDate: { value: value || null } }));
  const due = useProperty<string>(issue, save, (value) => ({ dueDate: { value: value || null } }));
  const names = (ids: string[], options: { id: string; label: string }[], fallback: string) => ids.map((id) => options.find((o) => o.id === id)?.label ?? fallback).join(", ");
  const shownPriority = priority.pending?.value ?? issue.priority;
  const shownAssignees = toggled(issue.assigneeIds, assignees.pending?.value);
  const shownLabels = toggled(issue.labelIds, labelIds.pending?.value);
  const shownMilestone = milestone.pending?.value ?? issue.milestoneId ?? "";
  const shownStart = start.pending?.value ?? issue.startDate ?? "";
  const shownDue = due.pending?.value ?? issue.dueDate ?? "";
  // A date the server refused is changed in its own card: the row's button opens it again (R03c-9).
  const change = (date: "Start date" | "Due date") => ({ name: "Change date", open: () => { document.querySelector<HTMLElement>(`#issue-aside [data-prop="${date}"]`)?.click(); } });
  // Select popups (ADR 0089): the same rows as the New issue dialog's chips.
  const personItems = [...people.filter((person) => person.id === user), ...people.filter((person) => person.id !== user)]
    .map((person) => ({ ...person, icon: <Avatar name={person.label} />, group: person.id === user ? "Current user" : "Members" }));
  const labelItems = labels.map((item) => ({ ...item, icon: <Dot name={item.name} /> }));
  const milestoneRows = milestoneItems(issue, milestonesRead.data);
  const panel = useRef<HTMLElement>(null);
  const stop = useScrollStop(panel);
  const assigneeText = shownAssignees.map((id) => known.get(id) ?? unnamed("Person without access")).join(", ");
  const labelText = names(shownLabels, labels, "Label");
  const milestoneText = shownMilestone ? milestoneRows.find((item) => item.id === shownMilestone)?.label ?? "" : "";
  const priorityText = shownPriority === "none" ? "" : priorityLabel[shownPriority] ?? shownPriority;
  // Each row's value as the issue has it, for the cue when someone else changes it.
  const sorted = (ids: string[]) => [...ids].sort().join(",");
  return <aside id="issue-aside" ref={panel} className="issue-aside" aria-label="Properties" tabIndex={stop ? 0 : undefined}>
    <PropGroup title="Essentials">
      <Row>
        <StatusProperty issue={issue} editable={editable} onChanged={refresh} />
        {issue.blocked && <BlockedBadge />}
      </Row>
      <ApprovalsRow issue={issue} />
      <Watched issue={issue} field="priority" value={issue.priority} own={priority.pending !== undefined} text={`Priority of ${issue.key} changed to ${priorityLabel[issue.priority] ?? issue.priority}.`}>
        {/* "none" is the empty value (X03): the button shows "Set priority" (nothing read-only); picking "No priority" saves "none". */}
        <Chip label="Priority" text={priorityText} placeholder={editable ? "Set priority" : "None"} disabled={!editable}
          icon={shownPriority === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={shownPriority} />}
          popup={(close) => <SelectPopup label="Priority" search="Set priority…" items={priorityItems()} selected={[shownPriority]}
            onPick={(value) => { close(); if (value !== shownPriority) priority.send(value as Issue["priority"]); }} />} />
        {priority.trouble("priority")}
      </Watched>
      <Watched issue={issue} field="assigneeIds" value={sorted(issue.assigneeIds)} own={assignees.pending !== undefined} text={`Assignees of ${issue.key} changed.`}>
        <Chip label="Assignees" text={assigneeText} placeholder={editable ? "Add assignee" : "None"} disabled={!editable} icon={<PersonIcon />}
          popup={() => <SelectPopup label="Assignees" search="Assignee" multi items={personItems} selected={shownAssignees} empty="No people" recentKey={`recent:people:${issue.projectId}`}
            onPick={(value) => { assignees.send({ ...assignees.pending?.value, [value]: !shownAssignees.includes(value) }); }} />} />
        {assignees.trouble("assignees")}
      </Watched>
      <Watched issue={issue} field="labelIds" value={sorted(issue.labelIds)} own={labelIds.pending !== undefined} text={`Labels of ${issue.key} changed.`}>
        {/* Empty, a rounded "Add label" button. */}
        <Chip label="Labels" pill text={labelText} placeholder={editable ? "Add label" : "None"} disabled={!editable} icon={<TagIcon />}
          popup={() => <SelectPopup label="Labels" search="Search…" multi items={labelItems} selected={shownLabels} empty="No labels" recentKey={`recent:labels:${issue.projectId}`}
            onPick={(value) => { labelIds.send({ ...labelIds.pending?.value, [value]: !shownLabels.includes(value) }); }} />} />
        {labelIds.trouble("labels")}
      </Watched>
    </PropGroup>
    <PropGroup title="Planning">
      <Watched issue={issue} field="dueDate" value={issue.dueDate ?? ""} own={due.pending !== undefined} text={`Due date of ${issue.key} changed.`}>
        <Chip label="Due date" over text={shortDay(shownDue)} placeholder={editable ? "Add date" : "None"} disabled={!editable} icon={<CalendarIcon />}
          popup={(close) => <DuePopup key={shownDue} value={shownDue} min={shownStart} close={close} onPick={(value) => { if (value !== shownDue) due.send(value); }} />} />
        {due.trouble("due date", change("Due date"))}
      </Watched>
      <Watched issue={issue} field="startDate" value={issue.startDate ?? ""} own={start.pending !== undefined} text={`Start date of ${issue.key} changed.`}>
        <Chip label="Start date" over text={shortDay(shownStart)} placeholder={editable ? "Add date" : "None"} disabled={!editable} icon={<CalendarIcon />}
          popup={(close) => <DuePopup key={shownStart} title="Start date" caption="Work starts on this date" value={shownStart} max={shownDue} close={close}
            onPick={(value) => { if (value !== shownStart) start.send(value); }} />} />
        {start.trouble("start date", change("Start date"))}
      </Watched>
      {lateMilestones ?? ((milestones.length > 0 || issue.milestoneId) && <Watched issue={issue} field="milestoneId" value={issue.milestoneId ?? ""} own={milestone.pending !== undefined} text={`Milestone of ${issue.key} changed.`}>
        <Chip label="Milestone" text={milestoneText} placeholder={editable ? "Add milestone" : "None"} disabled={!editable}
          icon={<NavIcon name="milestones" />}
          popup={(close) => <SelectPopup label="Milestone" search="Select milestone" items={milestoneRows} selected={[shownMilestone]} recentKey={`recent:milestones:${issue.projectId}`}
            onPick={(value) => { close(); if (value !== shownMilestone) milestone.send(value); }} />} />
        {milestone.trouble("milestone")}
      </Watched>)}
    </PropGroup>
    <Relations issue={issue} editable={editable} />
    <Fields issue={issue} save={save} editable={editable} />
    <MoreDetails count={issue.creatorId ? 4 : 3}>
      <Static label="Type"><TypeLabel types={types} type={issue.type} /></Static>
      <Static label="Project">{projectName}</Static>
      <CreatedBy issue={issue} />
      <Static label="Updated"><time dateTime={issue.updatedAt}>{formatDateTime(issue.updatedAt)}</time></Static>
    </MoreDetails>
    <StatusHistory issue={issue} />
  </aside>;
}

/**
 * The facts people seldom need while working an issue, folded (Laws of UX: Hick, Pareto, Zeigarnik): the summary says how
 * many rows it holds, so nothing is hidden without a sign of it, and they stay in the page for find-in-page. Open or closed
 * is remembered on this device.
 */
function MoreDetails({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = usePreference("issue-aside-details", "closed");
  return <details className="prop-more" open={open === "open"} onToggle={(event) => { setOpen(event.currentTarget.open ? "open" : "closed"); }}>
    <summary>{open === "open" ? "Show fewer details" : `Show ${String(count)} more details`}</summary>
    <div className="prop-more-body">{children}</div>
  </details>;
}

/** Who created the issue, any type, epics included (ADR 0093): avatar and name. */
function CreatedBy({ issue }: { issue: Issue }) {
  const people = usePeople([issue.projectId]);
  const unnamed = useUnnamed(issue.projectId);
  if (!issue.creatorId) return null;
  const name = people.get(issue.creatorId) ?? unnamed("Former member");
  return <Static label="Created by"><Avatar name={name} />{name}</Static>;
}
