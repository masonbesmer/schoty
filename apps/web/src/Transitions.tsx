import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, type Issue } from "./issues.ts";
import { blockedMessage } from "./rules.ts";

/** The issue's valid workflow transitions (only those the server offers), with the open-blocker acknowledgement. */
export function Transitions({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
  const { workspace } = useScope();
  const key = useKey();
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useQuery({
    queryKey: key("issue", issue.id, "transitions", issue.version),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id } }, signal })),
  });
  if (!transitions.data) return transitions.error ? <Alert>{message(transitions.error)}</Alert> : null;
  const warned = transitions.data.warnings.includes("blocked");
  return <div className="transitions">
    {transitions.data.items.length === 0 ? <p className="muted">No transitions are available to you.</p> :
      <div className="actions">{transitions.data.items.map((item) => <button key={item.id} className="secondary" disabled={action.busy || (warned && !acknowledge)}
        onClick={() => void action.run(async () => {
          try {
            data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
              params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
              body: { transitionId: item.id, ...(warned && { acknowledgedWarnings: ["blocked"] }) },
            }));
          } catch (error) {
            const blocked = blockedMessage(error);
            if (blocked) throw new Error(blocked, { cause: error });
            if (problemCode(error) === "stale_version") throw new Error(`${issue.key} changed since it was shown. Reopen it to see the change.`, { cause: error });
            throw error;
          }
          setAcknowledge(false);
          await onChanged();
        })}>{item.name}</button>)}</div>}
    {warned && <label className="check"><input type="checkbox" checked={acknowledge} onChange={(event) => { setAcknowledge(event.target.checked); }} />
      This issue has open blockers. Change its status anyway.</label>}
    <Alert>{action.error}</Alert>
  </div>;
}

