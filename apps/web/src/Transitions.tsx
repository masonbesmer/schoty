import { BlockedIcon, StatusIcon, type StatusCategory } from "@schoty/design-tokens";
import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { statusFill } from "./Badges.tsx";
import { newer } from "./conflict.ts";
import { focusAfter, nextRow, type Target } from "./focus.ts";
import { DialogActions } from "./Dialog.tsx";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { byCategory, useKey, useProjectTypes, useScope, workflowStatus, type Issue, type WorkflowStatus } from "./issues.ts";
import { Chip } from "./PropertyChip.tsx";
import { marked } from "./Popover.tsx";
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

/** Runs one transition or direct move and gives the issue as it is then; a workflow rule or a stale version becomes a message that says so. */
async function transition(workspace: string, issue: Issue, move: Move, warned: boolean, fields?: FieldValues) {
  try {
    return data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
      body: { ...move, ...(warned && "transitionId" in move && { acknowledgedWarnings: ["blocked"] }), ...(fields && { fields: fieldChanges(fields) }) },
    }));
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
function useMove(issue: Issue) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  return async (move: Move, warned: boolean, fields?: FieldValues) => {
    const moved = await transition(workspace, issue, move, warned, fields);
    for (const reference of [issue.key, issue.id]) client.setQueryData<Issue>(key("issue", reference), (known) => known && newer(known, moved));
  };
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
type Step = { id: string; status: WorkflowStatus; name?: string; move?: Move; note?: string; fields?: string[] };

/** Whether a step waits for the open-blockers box: a defined transition is refused until it is ticked, a direct move is not. */
export const waitsForBox = (move: Move | undefined, warned: boolean, acknowledged: boolean) =>
  warned && !acknowledged && move !== undefined && "transitionId" in move;

/** What the status popup and the Change status dialog both offer (P12-002). */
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
    <FieldInputs project={issue.projectId} config={wanted} current={{}} edits={edits} onChange={setEdits} start={step.fields?.[0]} />
    <FormError />
    <div className="actions dialog-actions"><button type="button" className="secondary" onClick={onBack}>Back</button><button type="submit">Move to {step.status.name}</button></div>
  </Form></div>;
}

/** Why a defined transition did not run yet: the box above it is not ticked. */
const confirmFirst = "Tick the box first: this issue has open blockers.";
/** Under each change that waits for that box: until it is ticked the change is off and says so (ADR 0179 §3, R03-11). */
const tickFirst = "Tick the box above to change the status.";

/**
 * The issue's status changes as buttons, with the open-blocker acknowledgement (the actions menu's Change status dialog): the
 * same ones as the status popup. Each button names the status it leads to, with the transition's name only where two lead to
 * the same status, so a transition called "Cancel" reads "Move to Canceled" and is never taken for the dialog's dismiss
 * button, which says "Keep the current status" and only closes (A17-2).
 */
export function Transitions({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
  const run = useMove(issue);
  const action = useAction();
  const id = useId();
  const [acknowledge, setAcknowledge] = useState(false);
  const [filling, setFilling] = useState<string>();
  const transitions = useTransitions(issue);
  if (!transitions.data) return transitions.error ? <Alert>{message(transitions.error)}</Alert> : null;
  const steps = statusSteps(transitions.data, issue.status);
  const warned = transitions.data.warnings.includes("blocked");
  const fill = steps.find((step) => step.id === filling && step.fields);
  return <>
    <div className="transitions">
      {warned && <BlockerCheck checked={acknowledge} onChange={setAcknowledge} />}
      {fill ? <FillFields issue={issue} step={fill} warned={warned && !acknowledge} onBack={() => { setFilling(undefined); }} onMove={async (fields) => {
        if (fill.move) await run(fill.move, warned, fields);
        await onChanged();
      }} /> : steps.length === 0 ? <p className="muted">No status changes are available to you.</p> :
        <ul className="actions" aria-label="Move to">{steps.map(({ id: step, status, name, move, note, fields }) => {
          const waits = waitsForBox(move, warned, acknowledge);
          const why = waits ? tickFirst : note;
          return <li key={step}>
            <button type="button" className="secondary" disabled={!move} aria-disabled={waits || action.busy || undefined} aria-describedby={why && `${id}-${step}`}
              onClick={() => { if (waits) return; if (fields) { setFilling(step); return; } if (move) void action.run(async () => {
                await run(move, warned);
                setAcknowledge(false);
                await onChanged();
              }); }}><Category category={status.category} />Move to {status.name}{name && ` (${name})`}</button>
            {why && <span id={`${id}-${step}`} className="hint">{why}</span>}
          </li>;
        })}</ul>}
      <Alert>{action.error}</Alert>
    </div>
    {/* The fields a transition needs bring their own row, with Back to this list. */}
    {!fill && <DialogActions cancel="Keep the current status" />}
  </>;
}

/** A status's category icon in the category colour. */
const Category = ({ category }: { category: StatusCategory }) => <span className={`status-icon status-${category}`}><StatusIcon category={category} /></span>;

/**
 * Status as the first property (ADR 0086): its icon and name. For people who can edit the issue it is a button whose
 * popover lists the statuses: with open transitions (ADR 0093) every status of the workflow, else those the workflow
 * allows from here. Picking one runs its transition or moves the issue directly. Open blockers must be acknowledged in
 * the popover before a defined transition; a refused change says why there.
 */
export function StatusProperty({ issue, editable, onChanged }: { issue: Issue; editable: boolean; onChanged: () => Promise<void> }) {
  const run = useMove(issue);
  // From the pick to the server's answer the status is drawn back, so the row shows that the change is on its way.
  const [moving, setMoving] = useState(false);
  const id = useId();
  const status = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const icon = status ? <Category category={status.category} /> : null;
  const tone = status ? `status-${status.category}` : undefined;
  // The colour its workflow gives it, as in every list (REV2-21).
  const fill = status && statusFill(status);
  if (!editable) return <div className="prop"><span className="prop-label">Status</span><span className="prop-static">
    <span className={`lozenge ${tone ?? ""}`} style={fill}>{icon}<span id={`${id}-value`}>{status?.name ?? issue.status}</span></span></span></div>;
  return <div className="status-property" aria-busy={moving || undefined}><Chip label="Status" text={status?.name ?? issue.status} placeholder="" icon={icon} tone={tone} fill={fill}
    popup={(close) => <StatusChoices issue={issue} onClose={close} onPick={async (move, warned, fields) => {
      setMoving(true);
      try { await run(move, warned, fields); } finally { setMoving(false); }
      close();
      await onChanged();
    }} />} /></div>;
}

/**
 * The status popup (ADR 0089): the select list without a search, one row per status by category, each its
 * category icon and name, the current one checked. A status that several defined transitions reach gets one row per
 * transition, named after it. With open transitions (ADR 0093) a status no transition reaches is a direct
 * move, and one whose transition's conditions are not met is listed disabled with the reason. Open blockers must be
 * acknowledged before a defined transition: until then its row is off and says what to do (R03-11).
 */
function StatusChoices({ issue, onPick, onClose }: { issue: Issue; onPick: (move: Move, warned: boolean, fields?: FieldValues) => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const [filling, setFilling] = useState<string>();
  const transitions = useTransitions(issue);
  if (!transitions.data) return <div className="select-popup status-popup">
    {transitions.error ? <Alert>{message(transitions.error)}</Alert> : <Loading className="select-empty">Loading statuses…</Loading>}
  </div>;
  const { statuses, warnings } = transitions.data;
  const warned = warnings.includes("blocked");
  const steps = statusSteps(transitions.data, issue.status);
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
    const step = steps.find((item) => item.id === id), move = step?.move;
    if (!move) { onClose(); return; }
    if (step.fields) { setFilling(id); return; }
    void action.run(async () => {
      if ("transitionId" in move && warned && !acknowledge) throw new Error(confirmFirst);
      await onPick(move, warned);
      setAcknowledge(false);
    });
  };
  const fill = steps.find((step) => step.id === filling && step.fields);
  return <div className="status-popup">
    {warned && <div className="status-blockers"><BlockerCheck first checked={acknowledge} onChange={setAcknowledge} /></div>}
    {fill ? <FillFields issue={issue} step={fill} warned={warned && !acknowledge} onBack={() => { setFilling(undefined); }}
      onMove={async (fields) => { if (fill.move) await onPick(fill.move, warned, fields); }} />
      : <SelectPopup label="Status" items={rows} selected={[""]} empty="No status changes are available to you."
        disabled={action.busy} onPick={pick} />}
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
