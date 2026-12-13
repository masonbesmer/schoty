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
function useTransitions(issue: Issue) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("issue", issue.id, "transitions", issue.version),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id } }, signal })),
  });
}

/** Runs one transition; a workflow rule or a stale version becomes a message that says so. */
async function transition(workspace: string, issue: Issue, transitionId: string, warned: boolean) {
  try {
    data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
      body: { transitionId, ...(warned && { acknowledgedWarnings: ["blocked"] }) },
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
          await transition(workspace, issue, item.id, warned);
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
 * popover lists the statuses the workflow allows from here (the server's transitions); picking one runs the transition.
 * Open blockers must be acknowledged in the popover first; a refused transition says why there.
 */
export function StatusProperty({ issue, editable, onChanged }: { issue: Issue; editable: boolean; onChanged: () => Promise<void> }) {
  const { workspace } = useScope();
  const id = useId();
  const status = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const icon = status ? <Category category={status.category} /> : null;
  if (!editable) return <div className="prop"><span className="prop-label">Status</span><span className="prop-static">{icon}<span id={`${id}-value`}>{status?.name ?? issue.status}</span></span></div>;
  return <Chip label="Status" text={status?.name ?? issue.status} placeholder="" icon={icon}
    popup={(close) => <StatusChoices issue={issue} onClose={close} onPick={async (transitionId, warned) => {
      await transition(workspace, issue, transitionId, warned);
      close();
      await onChanged();
    }} />} />;
}

/**
 * The status popup (ADR 0089): Huly's select list without a search, one row per status the workflow allows from here,
 * each its category icon and name. Open blockers must be acknowledged first (the rows are disabled until then); a
 * refused transition says why under the list.
 */
function StatusChoices({ issue, onPick, onClose }: { issue: Issue; onPick: (transitionId: string, warned: boolean) => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useTransitions(issue);
  if (!transitions.data) return <div className="select-popup status-popup">
    {transitions.error ? <Alert>{message(transitions.error)}</Alert> : <p role="status" className="select-empty">Loading statuses…</p>}
  </div>;
  const { items, statuses, warnings } = transitions.data;
  const warned = warnings.includes("blocked");
  // Huly lists the current status with a check; picking it changes nothing. The others are the allowed transitions.
  const current = statuses.find((status) => status.id === issue.status);
  const rows = [...(current ? [{ id: "", label: current.name, icon: <Category category={current.category} /> }] : []), ...items.map((item) => {
    const to = statuses.find((status) => status.id === item.to);
    return { id: item.id, label: to?.name ?? item.name, icon: to ? <Category category={to.category} /> : undefined };
  })];
  return <div className="status-popup">
    {warned && <div className="status-blockers"><BlockerCheck checked={acknowledge} onChange={setAcknowledge} /></div>}
    <SelectPopup label="Status" items={rows} selected={[""]} empty="No status changes are available to you." disabled={action.busy || (warned && !acknowledge)}
      onPick={(transitionId) => { if (transitionId) void action.run(async () => { await onPick(transitionId, warned); setAcknowledge(false); }); else onClose(); }} />
    <Alert>{action.error}</Alert>
  </div>;
}
