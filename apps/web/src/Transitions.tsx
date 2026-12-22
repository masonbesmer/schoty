import { StatusIcon, type StatusCategory } from "@schoty/design-tokens";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { focusAfter, nextRow, type Target } from "./focus.ts";
import { DialogActions } from "./Dialog.tsx";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useProjectTypes, useScope, workflowStatus, type Issue } from "./issues.ts";
import { Chip } from "./PropertyChip.tsx";
import { SelectPopup, type SelectItem } from "./SelectPopup.tsx";
import { blockedMessage, unmetNote } from "./rules.ts";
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

/** A status change: a defined transition, or a direct move to a status (open transitions, ADR 0093). */
type Move = { transitionId: string } | { toStatus: string };

/** Runs one transition or direct move; a workflow rule or a stale version becomes a message that says so. */
async function transition(workspace: string, issue: Issue, move: Move, warned: boolean) {
  try {
    data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
      body: { ...move, ...(warned && "transitionId" in move && { acknowledgedWarnings: ["blocked"] }) },
    }));
  } catch (error) {
    const blocked = blockedMessage(error);
    if (blocked) throw new Error(blocked, { cause: error });
    if (problemCode(error) === "stale_version") throw new Error(`${issue.key} changed since it was shown. Reopen it to see the change.`, { cause: error });
    throw error;
  }
}

const BlockerCheck = ({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) =>
  <label className="check"><input type="checkbox" checked={checked} onChange={(event) => { onChange(event.target.checked); }} />
    This issue has open blockers. Change its status anyway.</label>;

/**
 * The issue's valid workflow transitions as buttons, with the open-blocker acknowledgement (the actions menu's Change status
 * dialog). Each button names the status it leads to, with the transition's name only where two lead to the same status, so
 * a transition called "Cancel" reads "Move to Canceled" and is never taken for the dialog's dismiss button, which says
 * "Keep the current status" and only closes (A17-2).
 */
export function Transitions({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
  const { workspace } = useScope();
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useTransitions(issue);
  if (!transitions.data) return transitions.error ? <Alert>{message(transitions.error)}</Alert> : null;
  const { items, statuses } = transitions.data;
  const warned = transitions.data.warnings.includes("blocked");
  const statusName = (id: string) => statuses.find((status) => status.id === id)?.name ?? id;
  return <>
    <div className="transitions">
      {items.length === 0 ? <p className="muted">No transitions are available to you.</p> :
        <div className="actions">{items.map((item) => <button key={item.id} className="secondary" disabled={warned && !acknowledge} aria-disabled={action.busy || undefined} data-tooltip={item.name}
          onClick={() => void action.run(async () => {
            await transition(workspace, issue, { transitionId: item.id }, warned);
            setAcknowledge(false);
            await onChanged();
          })}>Move to {statusName(item.to)}{items.filter((other) => other.to === item.to).length > 1 && ` (${item.name})`}</button>)}</div>}
      {warned && <BlockerCheck checked={acknowledge} onChange={setAcknowledge} />}
      <Alert>{action.error}</Alert>
    </div>
    <DialogActions cancel="Keep the current status" />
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
  const { workspace } = useScope();
  const id = useId();
  const status = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const icon = status ? <Category category={status.category} /> : null;
  const tone = status ? `status-${status.category}` : undefined;
  if (!editable) return <div className="prop"><span className="prop-label">Status</span><span className="prop-static">
    <span className={`lozenge ${tone ?? ""}`}>{icon}<span id={`${id}-value`}>{status?.name ?? issue.status}</span></span></span></div>;
  return <Chip label="Status" text={status?.name ?? issue.status} placeholder="" icon={icon} tone={tone}
    popup={(close) => <StatusChoices issue={issue} onClose={close} onPick={async (move, warned) => {
      await transition(workspace, issue, move, warned);
      close();
      await onChanged();
    }} />} />;
}

/**
 * The status popup (ADR 0089): the select list without a search, one row per status in workflow order, each its
 * category icon and name, the current one checked. A status that several defined transitions reach gets one row per
 * transition, named in the row's detail. With open transitions (ADR 0093) a status no transition reaches is a direct
 * move, and one whose transition's conditions are not met is still listed (picking it says why). Open blockers must be
 * acknowledged before a defined transition; a refused change says why under the list.
 */
function StatusChoices({ issue, onPick, onClose }: { issue: Issue; onPick: (move: Move, warned: boolean) => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useTransitions(issue);
  if (!transitions.data) return <div className="select-popup status-popup">
    {transitions.error ? <Alert>{message(transitions.error)}</Alert> : <Loading className="select-empty">Loading statuses…</Loading>}
  </div>;
  const { items, statuses, warnings, directStatuses = [], openTransitions = false, unavailable = [] } = transitions.data;
  const warned = warnings.includes("blocked");
  const rows = statuses.flatMap((status): SelectItem[] => {
    const icon = <Category category={status.category} />;
    if (status.id === issue.status) return [{ id: "", label: status.name, icon }];
    const edges = items.filter((item) => item.to === status.id);
    const unmet = unavailable.filter((item) => item.to === status.id);
    const several = edges.length + unmet.length > 1;
    // A transition whose condition is not met is listed disabled with the reason, not left out (A07-10).
    const blocked = unmet.map((edge) => ({ id: `u:${edge.id}`, label: status.name, icon, disabled: true, note: unmetNote(edge.failedRules), ...(several && { detail: edge.name }) }));
    if (edges.length > 0) return [...edges.map((edge) => ({ id: `t:${edge.id}`, label: status.name, icon, ...(several && { detail: edge.name }) })), ...blocked];
    if (directStatuses.includes(status.id) || openTransitions) return [{ id: `s:${status.id}`, label: status.name, icon }];
    return blocked;
  });
  const pick = (id: string) => {
    if (!id) { onClose(); return; }
    void action.run(async () => {
      const defined = id.startsWith("t:");
      if (defined && warned && !acknowledge) throw new Error("Confirm the open blockers above first.");
      await onPick(defined ? { transitionId: id.slice(2) } : { toStatus: id.slice(2) }, warned);
      setAcknowledge(false);
    });
  };
  return <div className="status-popup">
    {warned && <div className="status-blockers"><BlockerCheck checked={acknowledge} onChange={setAcknowledge} /></div>}
    <SelectPopup label="Status" items={rows} selected={[""]} empty="No status changes are available to you."
      disabled={action.busy || (warned && !acknowledge && directStatuses.length === 0)} onPick={pick} />
    <Alert>{action.error}</Alert>
  </div>;
}

/**
 * One click that moves the issue to a done status of its workflow (QA A17-7): the defined transition into one, else a
 * direct move (open transitions). Nothing when no done status is available to the caller; a refusal says why.
 * The button goes with its notice, so focus moves on: to the next issue's button in a list of them, else to `after`.
 */
export function MarkDone({ issue, onChanged, after }: { issue: Issue; onChanged: () => Promise<void>; after: Target }) {
  const { workspace } = useScope();
  const action = useAction();
  const transitions = useTransitions(issue);
  if (!transitions.data) return null;
  const { items, statuses, directStatuses = [], openTransitions = false } = transitions.data;
  const done = statuses.filter((status) => status.category === "done" && status.id !== issue.status);
  const edge = items.find((item) => done.some((status) => status.id === item.to));
  const direct = done.find((status) => directStatuses.includes(status.id) || openTransitions);
  const target = edge ? statuses.find((status) => status.id === edge.to) : direct;
  if (!target) return null;
  const move: Move = edge ? { transitionId: edge.id } : { toStatus: target.id };
  return <div className="mark-done">
    <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { const next = nextRow(event.currentTarget, "li", ".mark-done button"); void action.run(async () => {
      await transition(workspace, issue, move, false);
      await onChanged();
      announce(`Moved ${issue.key} to ${target.name}.`);
      focusAfter(next, after);
    }); }}>Move {issue.key} to {target.name}</button>
    <Alert>{action.error}</Alert>
  </div>;
}
