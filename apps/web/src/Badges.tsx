import { defaultStatusColor, onColor, PriorityIcon, StatusIcon, TypeIcon } from "@schoty/design-tokens";
import type { CSSProperties } from "react";
import { priorityLabel, typeName, workflowStatus, type Issue, type ProjectIssueType, type WorkflowStatus } from "./issues.ts";

/**
 * A status label with its category icon and colour (ADR 0073). A status on its category's default colour takes the
 * themed category tokens (as does any other category's default); any other workflow colour fills the lozenge, with black or white text.
 */
export function StatusLozenge({ status, children }: { status: WorkflowStatus | undefined; children: string }) {
  if (!status) return <span className="lozenge">{children}</span>;
  // Any server default counts as uncustomised, so a status moved to another category takes that category's colours.
  const custom = !Object.values(defaultStatusColor).includes(status.color.toLowerCase());
  const style = custom ? { "--status-bg": status.color, "--status-fg": onColor(status.color) } as CSSProperties : undefined;
  return <span className={`lozenge status-${status.category}`} style={style}><StatusIcon category={status.category} />{children}</span>;
}

export function IssueStatus({ types, issue }: { types: ProjectIssueType[] | undefined; issue: Pick<Issue, "type" | "status"> }) {
  const status = workflowStatus(types, issue);
  return <StatusLozenge status={status}>{status?.name ?? issue.status}</StatusLozenge>;
}

export const PriorityLabel = ({ priority }: { priority: Issue["priority"] }) =>
  <span className={`priority priority-${priority}`}><PriorityIcon priority={priority} />{priorityLabel[priority]}</span>;

export function TypeLabel({ types, type }: { types: ProjectIssueType[] | undefined; type: string }) {
  const icon = types?.find((item) => item.type.key === type)?.type.settings.icon ?? type;
  return <span className="type"><TypeIcon type={icon} />{typeName(types, type)}</span>;
}
