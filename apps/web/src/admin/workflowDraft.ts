import type { components } from "@schoty/sdk";
import { slugify } from "../naming.ts";

type Definition = components["schemas"]["WorkflowDefinition"];

/**
 * The id a new status gets: its name as a slug starting with a letter (the server's `^[a-z][a-z0-9-]{0,39}$`), made unique
 * with a number when another status has it (A07-5). Empty when the name has nothing to make an id from.
 */
export function newStatusId(name: string, taken: string[]): string {
  const base = slugify(name).replace(/^[^a-z]+/u, "").slice(0, 40).replace(/-+$/u, "");
  if (!base) return "";
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base.slice(0, 40 - String(n).length - 1)}-${String(n)}`;
    if (!taken.includes(id)) return id;
  }
}

/** What stops a draft from saving, named by status and transition (A07-8); the server checks the same. */
export function draftProblems(def: Definition): string[] {
  const problems: string[] = [];
  const names = new Map(def.statuses.map((status) => [status.id, status.name.trim() || status.id]));
  for (const status of def.statuses) if (!status.name.trim()) problems.push(`Status ${status.id} needs a name.`);
  const seen = new Set<string>();
  for (const { name } of def.statuses) {
    const same = name.trim().toLowerCase();
    if (same && seen.has(same)) problems.push(`Two statuses are named “${name.trim()}”. Give each a name of its own.`);
    seen.add(same);
  }
  if (!names.has(def.initialStatus)) problems.push("Choose the status new issues start in.");
  for (const edge of def.transitions) {
    const label = edge.name.trim() ? `Transition “${edge.name.trim()}”` : "A transition";
    if (!edge.name.trim()) problems.push(`A transition from ${names.get(edge.from) ?? edge.from} needs a name.`);
    if (edge.from === edge.to) problems.push(`${label} goes from ${names.get(edge.from) ?? edge.from} to itself; choose another To status.`);
  }
  return problems;
}
