import { BlockedIcon, StatusIcon, type StatusCategory } from "@schoty/design-tokens";
import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { flashChanged } from "./ux/changed.ts";
import { statusFill } from "./Badges.tsx";
import { newer } from "./conflict.ts";
import { cueChange } from "./issueSave.ts";
import { focusAfter, nextRow, type Target } from "./focus.ts";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { byCategory, categoryRank, useKey, useProjectTypes, useRefresh, useScope, workflowStatus, type Issue, type WorkflowStatus } from "./issues.ts";
import { Chip } from "./PropertyChip.tsx";
import { marked, Popover } from "./Popover.tsx";
import { tip } from "./tooltip.ts";
import { Button } from "./ux/Button.tsx";
import { SelectPopup, type SelectItem } from "./SelectPopup.tsx";
import { blockedMessage, fieldsToFill, needsFields, unmetNote } from "./rules.ts";
import { Loading } from "./loading.tsx";

/** The issue's valid workflow transitions: only those the server offers, and whether open blockers need acknowledging. */
export function useTransitions(issue: Issue | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  const id = issue?.id ?? "";
  return useQuery({
    queryKey: key("issue", id, "transitions", issue?.version ?? 0), enabled: Boolean(issue),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: id } }, signal })),
  });
}

type IssueTransitions = components["schemas"]["WorkflowTransitionPage"];
/** A status change: a defined transition, or a direct move to a status (open transitions, ADR 0093). */
type Move = { transitionId: string } | { toStatus: string };

/**
 * Sends a status change for the version shown. When the issue has a newer one it is read again, and the change is sent once more
 * if the status is still the one it was chosen from: something else changed, often by this reader a moment ago. Another status is
 * someone's choice, and what can follow it is not what was offered.
 */
export async function fromSameStatus<T>(issue: Issue, send: (version: number) => Promise<T>, read: () => Promise<Issue>): Promise<T> {
  try { return await send(issue.version); } catch (error) {
    if (problemCode(error) !== "stale_version") throw error;
    const latest = await read();
    if (latest.status !== issue.status || latest.type !== issue.type) throw error;
    return send(latest.version);
  }
}

/** Runs one transition or direct move and gives the issue as it is then; a workflow rule or a stale version becomes a message that says so. */
async function transition(workspace: string, issue: Issue, move: Move, warned: boolean, fields?: FieldValues) {
  const params = { path: { workspace, issue: issue.id } };
  try {
    return await fromSameStatus(issue, async (version) => data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { ...params, header: { "If-Match": versionTag(version), "Idempotency-Key": requestKey() } },
      body: { ...move, ...(warned && "transitionId" in move && { acknowledgedWarnings: ["blocked"] }), ...(fields && { fields: fieldChanges(fields) }) },
    })), async () => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params })));
  } catch (error) {
    const blocked = blockedMessage(error);
    if (blocked) throw new Error(blocked, { cause: error });
    if (problemCode(error) === "stale_version") throw new Error(`${issue.key} changed since it was shown. Reopen it to see the change.`, { cause: error });
    throw error;
  }
}

/**
 * Changes an issue's status (`transition`) and puts the issue the server answers with into the open view's cache at once,
 * as a property's save does (`useSave`), so the new status shows with the answer and not after the refresh that follows it
 * (R03c-19). The view may know the issue by its key or by its id.
 */
/** Status changes made in this tab, as "issue:status": the status row does not cue them as someone else's (they have their own feedback). */
const movedHere = new Set<string>();

function useMove(issue: Issue) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  return async (move: Move, warned: boolean, fields?: FieldValues) => {
    const moved = await transition(workspace, issue, move, warned, fields);
    movedHere.add(`${issue.id}:${moved.status}`);
    for (const reference of [issue.key, issue.id]) client.setQueryData<Issue>(key("issue", reference), (known) => known && newer(known, moved));
    return moved;
  };
}

/**
 * The change the workflow most likely takes next (Laws of UX: Hick's law, the recommended choice marked; Von Restorff, the one
 * primary action of the issue view): among the changes that can be made now, the one into the nearest later category
 * (Backlog → To do → In progress → Done), first in workflow order on a tie. Canceling is never recommended, nor anything from a
 * done or canceled status (reopening is a choice, not a next step).
 */
export function recommendedStep(steps: readonly Step[], current: WorkflowStatus["category"] | undefined): Step | undefined {
  if (current === undefined || current === "done" || current === "canceled") return undefined;
  const from = categoryRank[current];
  const ahead = steps.filter((step) => step.move !== undefined && step.status.category !== "canceled" && categoryRank[step.status.category] > from);
  const nearest = Math.min(...ahead.map((step) => categoryRank[step.status.category]));
  return ahead.find((step) => categoryRank[step.status.category] === nearest);
}

/** Moves an issue back to the status it just left, if its workflow offers a way from where it is now (the toast's Undo). */
async function moveBack(workspace: string, moved: Issue, to: WorkflowStatus): Promise<Issue> {
  const offered = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: moved.id } } }));
  const step = statusSteps(offered, moved.status).find((item) => item.status.id === to.id && item.move && !item.fields);
  if (!step?.move) throw new Error(`${moved.key} could not go back to ${to.name}: its workflow has no way back from here. Change the status by hand if you need to.`);
  // Taking back one's own change acknowledges the blockers it was made over.
  return transition(workspace, moved, step.move, offered.warnings.includes("blocked"));
}

/** Issues just moved to a done status here, by id: the view shows its calm completion note for them (peak-end rule). */
let completed: ReadonlySet<string> = new Set<string>();
const completedListeners = new Set<() => void>();
const setCompleted = (id: string, on: boolean) => {
  if (completed.has(id) === on) return;
  const next = new Set(completed);
  if (on) next.add(id); else next.delete(id);
  completed = next;
  completedListeners.forEach((listener) => { listener(); });
};
/** Whether `issue` was just finished in this tab; `dismiss` puts the note away. */
export function useCompleted(issue: string | undefined) {
  const done = useSyncExternalStore((listener) => { completedListeners.add(listener); return () => { completedListeners.delete(listener); }; }, () => completed);
  return { done: issue !== undefined && done.has(issue), dismiss: () => { if (issue) setCompleted(issue, false); } };
}

/** The status row of the open issue view: what a status change flashes. */
const statusRow = () => document.querySelector(".issue-view .issue-aside .status-property, .issue-view .issue-aside .status-static");

/**
 * What every status change made here says (Laws of UX: flow, Tesler, selective attention, peak-end): the status row flashes,
 * the toast names the change and offers Undo (no confirmation before: the change can be taken back), and a move into a done
 * status turns the view's completion note on, with the next step.
 */
export function useMoveFeedback(issue: Issue) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const refresh = useRefresh();
  const from = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  return (moved: Issue, to: WorkflowStatus) => {
    flashChanged(statusRow());
    setCompleted(issue.id, to.category === "done");
    const back = from && from.id !== to.id ? from : undefined;
    const undo = back && (() => {
      void moveBack(workspace, moved, back).then(async (again) => {
        movedHere.add(`${issue.id}:${again.status}`);
        for (const reference of [issue.key, issue.id]) client.setQueryData<Issue>(key("issue", reference), (known) => known && newer(known, again));
        setCompleted(issue.id, false);
        flashChanged(statusRow());
        await refresh();
        announce(`Moved ${issue.key} back to ${back.name}.`);
      }, (error: unknown) => { announce(message(error), { failure: true }); });
    });
    announce(to.category === "done" ? `${issue.key} is done: moved to ${to.name}.` : `Moved ${issue.key} to ${to.name}.`, { undo });
  };
}

/**
 * The issue view's one primary action (Laws of UX: Von Restorff, serial position, Hick, Fitts): the recommended next status
 * change as the only filled button, at the end of the header bar. A change that needs something first (open blockers to
 * acknowledge, fields to fill) opens the status list instead, where it is asked for; nothing shows when no step is ahead.
 */
export function NextStep({ issue }: { issue: Issue }) {
  const id = useId();
  // The button the status list opens under (Button takes no ref: it is found by its id once drawn).
  const anchor = useRef<HTMLElement>(null);
  useLayoutEffect(() => { anchor.current = document.getElementById(`${id}-step`); });
  const transitions = useTransitions(issue);
  const current = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const move = useMove(issue);
  const said = useMoveFeedback(issue);
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  // Each opening of the status list starts fresh (no box ticked, no field half filled from the last time).
  const [round, setRound] = useState(0);
  if (!transitions.data || !current) return null;
  const step = recommendedStep(statusSteps(transitions.data, issue.status), current.category);
  const way = step?.move;
  if (!step || !way) return null;
  const asks = Boolean(step.fields) || waitsForBox(way, transitions.data.warnings.includes("blocked"), false);
  const pop = `${id}-pop`;
  // By id: `close` runs during render of the popup, where refs are not read.
  const close = () => { document.getElementById(`${id}-step`)?.focus(); document.getElementById(pop)?.hidePopover(); };
  // Busy, it keeps its width and says so at once (Doherty); a step that asks for something first (open blockers, fields) opens
  // the status list under this very button, whether or not the properties panel is shown, so a press always does something
  // visible (Fitts, flow).
  return <>
    <Button id={`${id}-step`} className="next-step" busy={busy} busyLabel="Moving…" popoverTarget={asks ? pop : undefined}
      aria-haspopup={asks ? "dialog" : undefined} {...tip(asks ? `Choose how to move to ${step.status.name}` : `The recommended next step for ${issue.key}`)}
      onClick={() => {
        if (asks) { setRound(round + 1); return; }
        setBusy(true);
        move(way, false).then(async (moved) => { said(moved, step.status); await refresh(); },
          (error: unknown) => { announce(`${issue.key} was not moved to ${step.status.name}. ${message(error)}`, { failure: true }); })
          .finally(() => { setBusy(false); });
      }}>{`Move to ${step.status.name}`}</Button>
    {asks && <Popover id={pop} anchor={anchor} label={`Status: ${issue.key}`} className="select-pop" placement={{ gap: 8, align: "end" }}>
      <Fragment key={round}><StatusChoices issue={issue} onClose={close} onPick={async (run, to) => {
        const moved = await run();
        close();
        said(moved, to);
        await refresh();
      }} /></Fragment>
    </Popover>}
  </>;
}

/** `first`: the popover holding it opens on it, as the changes under it wait for it. */
const BlockerCheck = ({ checked, onChange, first = false }: { checked: boolean; onChange: (checked: boolean) => void; first?: boolean }) =>
  <label className="check"><input type="checkbox" data-autofocus={first || undefined} checked={checked} onChange={(event) => { onChange(event.target.checked); }} />
    <span><BlockedIcon />This issue has open blockers. Change its status anyway.</span></label>;

/**
 * One way to change the status, by category: a defined transition (one row for each when several reach the same
 * status, named by `name`), a direct move, or a transition not available now with `note` saying why (A07-10). One that only
 * lacks field values can be picked, and asks for those `fields` first (P18-003). The current status is not among them.
 */
export type Step = { id: string; status: WorkflowStatus; name?: string; move?: Move; note?: string; fields?: string[] };

/** Whether a step waits for the open-blockers box: a defined transition is refused until it is ticked, a direct move is not. */
export const waitsForBox = (move: Move | undefined, warned: boolean, acknowledged: boolean) =>
  warned && !acknowledged && move !== undefined && "transitionId" in move;

/** What the status popup offers, wherever it opens (P12-002). */
export function statusSteps({ items, statuses, directStatuses = [], openTransitions = false, unavailable = [] }: IssueTransitions, current: string): Step[] {
  return byCategory(statuses).flatMap((status): Step[] => {
    if (status.id === current) return [];
    const edges = items.filter((item) => item.to === status.id);
    const unmet = unavailable.filter((item) => item.to === status.id);
    const several = edges.length + unmet.length > 1;
    const blocked = unmet.map((edge): Step => ({ id: `u:${edge.id}`, status, note: unmetNote(edge), ...(several && { name: edge.name }) }));
    if (edges.length > 0) return [...edges.map((edge): Step => {
      const rules = edge.unmetRules ?? [], fields = fieldsToFill(rules);
      const step = { id: `t:${edge.id}`, status, ...(several && { name: edge.name }) };
      if (rules.length > 0 && fields.length === 0) return { ...step, note: unmetNote(edge) };
      return { ...step, move: { transitionId: edge.id }, ...(fields.length > 0 && { fields, note: needsFields(rules) }) };
    }), ...blocked];
    if (directStatuses.includes(status.id) || openTransitions) return [{ id: `s:${status.id}`, status, move: { toStatus: status.id } }];
    return blocked;
  });
}

/** Asks for the fields a transition still needs and sends them with it, so nobody has to find them elsewhere first (P18-003). */
function FillFields({ issue, step, warned, onMove, onBack }: { issue: Issue; step: Step; warned: boolean; onMove: (fields: FieldValues) => Promise<void>; onBack: () => void }) {
  const action = useAction();
  const [edits, setEdits] = useState<FieldValues>({});
  const config = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type);
  // The list it replaces had the focus.
  const form = useRef<HTMLDivElement>(null);
  const ready = config !== undefined;
  useEffect(() => { if (form.current && ready) marked(form.current)?.focus(); }, [ready]);
  const wanted = config && { ...config, fields: config.fields.filter((field) => step.fields?.includes(field.fieldId)).map((field) => ({ ...field, required: true })) };
  return <div ref={form}><Form className="fill-fields" action={action} submit={() => {
    void action.run(async () => {
      if (warned) throw new Error(confirmFirst);
      await onMove(edits);
    });
  }}>
    <p>Fill in what {step.name ? `“${step.name}”` : `moving to ${step.status.name}`} needs:</p>
    <FieldInputs project={issue.projectId} config={wanted} current={{}} edits={edits} onChange={setEdits} start={step.fields?.[0]} submit={`moves the issue to ${step.status.name}`} />
    <FormError />
    <div className="actions dialog-actions"><button type="button" className="secondary" onClick={onBack}>Back</button><button type="submit">Move to {step.status.name}</button></div>
  </Form></div>;
}

/** Why a defined transition did not run yet: the box above it is not ticked. */
const confirmFirst = "Tick the box first: this issue has open blockers.";
/** Under each change that waits for that box: until it is ticked the change is off and says so (ADR 0179 §3, R03-11). */
const tickFirst = "Tick the box above to change the status.";

/** A status's category icon in the category colour. */
const Category = ({ category }: { category: StatusCategory }) => <span className={`status-icon status-${category}`}><StatusIcon category={category} /></span>;

/**
 * Status as the first property (ADR 0086): its icon and name. For people who can edit the issue it is a button whose
 * popover lists the statuses: with open transitions (ADR 0093) every status of the workflow, else those the workflow
 * allows from here. Picking one runs its transition or moves the issue directly. Open blockers must be acknowledged in
 * the popover before a defined transition; a refused change says why there.
 */
export function StatusProperty({ issue, editable, onChanged }: { issue: Issue; editable: boolean; onChanged: () => Promise<void> }) {
  // From the pick to the server's answer the status is drawn back, so the row shows that the change is on its way.
  const [moving, setMoving] = useState(false);
  const id = useId();
  const status = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const said = useMoveFeedback(issue);
  const icon = status ? <Category category={status.category} /> : null;
  const tone = status ? `status-${status.category}` : undefined;
  // The colour its workflow gives it, as in every list (REV2-21).
  const fill = status && statusFill(status);
  // A status changed by someone else (or in another tab) is cued where it shows (selective attention); one's own change is
  // cued by its feedback.
  const row = useRef<HTMLDivElement>(null);
  const seen = useRef(issue.status);
  const name = status?.name ?? issue.status;
  useEffect(() => {
    if (seen.current === issue.status) return;
    seen.current = issue.status;
    const mine = movedHere.delete(`${issue.id}:${issue.status}`);
    if (!moving && !mine) cueChange(row.current, `${issue.key} is now ${name}.`);
  }, [issue.status, issue.key, issue.id, moving, name]);
  if (!editable) return <div className="prop status-static" ref={row}><span className="prop-label">Status</span><span className="prop-static">
    <span className={`lozenge ${tone ?? ""}`} style={fill}>{icon}<span id={`${id}-value`}>{name}</span></span></span></div>;
  return <div className="status-property" ref={row} aria-busy={moving || undefined}><Chip label="Status" text={name} placeholder="" icon={icon} tone={tone} fill={fill}
    popup={(close) => <StatusChoices issue={issue} onClose={close} onPick={async (run, to) => {
      setMoving(true);
      let moved: Issue;
      try { moved = await run(); } finally { setMoving(false); }
      close();
      said(moved, to);
      await onChanged();
    }} />} /></div>;
}

/**
 * The status popup (ADR 0089): the select list without a search, one row per status by category, each its
 * category icon and name, the current one checked. A status that several defined transitions reach gets one row per
 * transition, named after it. With open transitions (ADR 0093) a status no transition reaches is a direct
 * move, and one whose transition's conditions are not met is listed disabled with the reason. Open blockers must be
 * acknowledged before a defined transition: until then its row is off and says what to do (R03-11). `onPick` gets what makes
 * the change, so that the caller runs it (a refusal is shown here), and the status it leads to.
 */
export function StatusChoices({ issue, onPick, onClose }: { issue: Issue; onPick: (run: () => Promise<Issue>, to: WorkflowStatus) => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const move = useMove(issue);
  const box = useRef<HTMLDivElement>(null);
  const [acknowledge, setAcknowledge] = useState(false);
  const [filling, setFilling] = useState<string>();
  const transitions = useTransitions(issue);
  // Opened before the statuses were there, it had nothing to take the focus.
  const ready = transitions.data !== undefined;
  useEffect(() => {
    const popover = box.current?.closest(":popover-open");
    if (ready && box.current && popover && !popover.contains(document.activeElement)) marked(box.current)?.focus();
  }, [ready]);
  if (!transitions.data) return <div className="select-popup status-popup">
    {transitions.error ? <Alert>{message(transitions.error)}</Alert> : <Loading className="select-empty">Loading statuses…</Loading>}
  </div>;
  const { statuses, warnings } = transitions.data;
  const warned = warnings.includes("blocked");
  const steps = statusSteps(transitions.data, issue.status);
  const recommended = recommendedStep(steps, statuses.find((status) => status.id === issue.status)?.category);
  const rows = byCategory(statuses).flatMap((status): SelectItem[] => {
    const icon = <Category category={status.category} />;
    if (status.id === issue.status) return [{ id: "", label: status.name, icon }];
    return steps.filter((step) => step.status === status).map(({ id, name, move, note }) => {
      const waits = waitsForBox(move, warned, acknowledge);
      const why = waits ? tickFirst : note;
      return { id, label: status.name, icon, ...((!move || waits) && { disabled: true }), ...(why && { note: why }), ...(name && { via: name }) };
    });
  });
  const pick = (id: string) => {
    const step = steps.find((item) => item.id === id), way = step?.move;
    if (!way) { onClose(); return; }
    if (step.fields) { setFilling(id); return; }
    void action.run(async () => {
      if ("transitionId" in way && warned && !acknowledge) throw new Error(confirmFirst);
      await onPick(() => move(way, warned), step.status);
      setAcknowledge(false);
    });
  };
  const fill = steps.find((step) => step.id === filling && step.fields);
  return <div ref={box} className="status-popup">
    {warned && <div className="status-blockers"><BlockerCheck first checked={acknowledge} onChange={setAcknowledge} /></div>}
    {fill ? <FillFields issue={issue} step={fill} warned={warned && !acknowledge} onBack={() => { setFilling(undefined); }}
      onMove={async (fields) => { const way = fill.move; if (way) await onPick(() => move(way, warned, fields), fill.status); }} />
      : <SelectPopup label="Status" items={rows} selected={[""]} empty="No status changes are available to you."
        disabled={action.busy} onPick={pick} recommended={recommended?.id} />}
    <Alert>{action.error}</Alert>
  </div>;
}

/**
 * One click that moves the issue to a done status of its workflow (QA A17-7): the defined transition into one, else a
 * direct move (open transitions). Nothing when no done status is available to the caller; a refusal says why.
 * The button goes with its notice, so focus moves on: to the next issue's button in a list of them, else to `after`.
 */
export function MarkDone({ issue, onChanged, after }: { issue: Issue; onChanged: () => Promise<void>; after: Target }) {
  const run = useMove(issue);
  const action = useAction();
  const transitions = useTransitions(issue);
  if (!transitions.data) return null;
  const { items: offered, statuses, directStatuses = [], openTransitions = false } = transitions.data;
  // One that still needs something is not one click away.
  const items = offered.filter((item) => !item.unmetRules?.length);
  const done = statuses.filter((status) => status.category === "done" && status.id !== issue.status);
  const edge = items.find((item) => done.some((status) => status.id === item.to));
  const direct = done.find((status) => directStatuses.includes(status.id) || openTransitions);
  const target = edge ? statuses.find((status) => status.id === edge.to) : direct;
  if (!target) return null;
  const move: Move = edge ? { transitionId: edge.id } : { toStatus: target.id };
  return <div className="mark-done">
    <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { const next = nextRow(event.currentTarget, "li", ".mark-done button"); void action.run(async () => {
      await run(move, false);
      await onChanged();
      announce(`Moved ${issue.key} to ${target.name}.`);
      focusAfter(next, after);
    }); }}>Move {issue.key} to {target.name}</button>
    <Alert>{action.error}</Alert>
  </div>;
}
