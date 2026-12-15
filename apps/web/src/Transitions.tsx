import { StatusIcon, type StatusCategory } from "@schoty/design-tokens";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useProjectTypes, useScope, workflowStatus, type Issue } from "./issues.ts";
import { Chip } from "./PropertyChip.tsx";
import { SelectPopup } from "./SelectPopup.tsx";
import { blockedMessage } from "./rules.ts";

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

/** The issue's valid workflow transitions as buttons, with the open-blocker acknowledgement (the actions menu's Change status dialog). */
export function Transitions({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
  const { workspace } = useScope();
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useTransitions(issue);
  if (!transitions.data) return transitions.error ? <Alert>{message(transitions.error)}</Alert> : null;
  const warned = transitions.data.warnings.includes("blocked");
  return <div className="transitions">
    {transitions.data.items.length === 0 ? <p className="muted">No transitions are available to you.</p> :
      <div className="actions">{transitions.data.items.map((item) => <button key={item.id} className="secondary" disabled={action.busy || (warned && !acknowledge)}
        onClick={() => void action.run(async () => {
          await transition(workspace, issue, { transitionId: item.id }, warned);
          setAcknowledge(false);
          await onChanged();
        })}>{item.name}</button>)}</div>}
    {warned && <BlockerCheck checked={acknowledge} onChange={setAcknowledge} />}
    <Alert>{action.error}</Alert>
  </div>;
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
  if (!editable) return <div className="prop"><span className="prop-label">Status</span><span className="prop-static">{icon}<span id={`${id}-value`}>{status?.name ?? issue.status}</span></span></div>;
  return <Chip label="Status" text={status?.name ?? issue.status} placeholder="" icon={icon}
    popup={(close) => <StatusChoices issue={issue} onClose={close} onPick={async (move, warned) => {
      await transition(workspace, issue, move, warned);
      close();
      await onChanged();
    }} />} />;
}

/**
 * The status popup (ADR 0089): Huly's select list without a search, one row per status in workflow order, each its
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
    {transitions.error ? <Alert>{message(transitions.error)}</Alert> : <p role="status" className="select-empty">Loading statuses…</p>}
  </div>;
  const { items, statuses, warnings, directStatuses = [], openTransitions = false } = transitions.data;
  const warned = warnings.includes("blocked");
  const rows = statuses.flatMap((status) => {
    const icon = <Category category={status.category} />;
    if (status.id === issue.status) return [{ id: "", label: status.name, icon }];
    const edges = items.filter((item) => item.to === status.id);
    if (edges.length > 0) return edges.map((edge) => ({ id: `t:${edge.id}`, label: status.name, icon, ...(edges.length > 1 && { detail: edge.name }) }));
    if (directStatuses.includes(status.id) || openTransitions) return [{ id: `s:${status.id}`, label: status.name, icon }];
    return [];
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
 */
export function MarkDone({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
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
    <button type="button" className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
      await transition(workspace, issue, move, false);
      await onChanged();
    })}>Move {issue.key} to {target.name}</button>
    <Alert>{action.error}</Alert>
  </div>;
}
