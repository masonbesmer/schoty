import type { components } from "@schoty/sdk";
import type { WorkflowStatus } from "../issues.ts";

type Column = Pick<components["schemas"]["BoardColumn"], "name" | "mappings">;

/** The statuses of a project's issue type that share a board column with another of its statuses and are not that column's own (P18-014). */
export function sharedStatuses(columns: Column[], project: string, type: string, statuses: WorkflowStatus[]): WorkflowStatus[] {
  const of = (column: Column) => column.mappings.filter((item) => item.projectId === project && item.type === type);
  return statuses.filter((status) => columns.some((column) => {
    const mine = of(column), own = mine.find((item) => item.status === status.id);
    if (!own || mine.length < 2 || own.default) return false;
    // Where none is the default, the first one is taken for the column's own.
    return mine.some((item) => item.default) || mine[0]?.status !== status.id;
  }));
}

/** The columns with each of `statuses` in one of its own, after the column it shared; a column of the same name takes it instead. */
export function ownColumns(columns: Column[], project: string, type: string, statuses: WorkflowStatus[]): Column[] {
  let out = columns.map(({ name, mappings }) => ({ name, mappings }));
  for (const status of statuses) {
    const at = out.findIndex((column) => column.mappings.some((item) => item.projectId === project && item.type === type && item.status === status.id));
    if (at < 0) continue;
    const mapping = { projectId: project, type, status: status.id, default: false };
    out = out.map((column, index) => index === at ? { ...column, mappings: column.mappings.filter((item) => !(item.projectId === project && item.type === type && item.status === status.id)) } : column);
    const named = out.findIndex((column) => column.name.toLowerCase() === status.name.toLowerCase());
    if (named >= 0) out = out.map((column, index) => index === named ? { ...column, mappings: [...column.mappings, mapping] } : column);
    else out.splice(at + 1, 0, { name: status.name, mappings: [mapping] });
  }
  return out;
}
