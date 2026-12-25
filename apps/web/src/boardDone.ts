import type { components } from "@schoty/sdk";
import { workflowStatus, type Issue, type ProjectIssueType, type WorkflowStatus } from "./issues.ts";

type Column = components["schemas"]["BoardColumn"];

/**
 * Where "Move to Done" takes a card (ADR 0198): the column whose cards of this project and type get a done status. A column of
 * several statuses gives its default one, else the first in the workflow's order, as the server does. Of several done
 * statuses it is the first in the workflow's order that has a column here. Nothing for a card that is done, or on a board
 * without such a column.
 */
export function doneColumn(columns: readonly Column[], types: ProjectIssueType[] | undefined, issue: Issue): { column: string; status: WorkflowStatus } | undefined {
  if (!types || workflowStatus(types, issue)?.category === "done") return undefined;
  const order = types.find((item) => item.type.key === issue.type)?.statuses?.map((status) => status.id) ?? [];
  return columns.flatMap((column) => {
    const own = column.mappings.filter((item) => item.projectId === issue.projectId && item.type === issue.type);
    const landing = own.find((item) => item.default) ?? own.toSorted((a, b) => order.indexOf(a.status) - order.indexOf(b.status))[0];
    const status = landing && workflowStatus(types, landing);
    return status?.category === "done" ? [{ column: column.id, status }] : [];
  }).toSorted((a, b) => order.indexOf(a.status.id) - order.indexOf(b.status.id))[0];
}
