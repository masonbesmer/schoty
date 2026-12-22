import type { components } from "@schoty/sdk";

type View = Pick<components["schemas"]["SavedView"], "id" | "name" | "scope" | "scopeId">;
type Scope = components["schemas"]["DashboardScope"];

/**
 * Saved views for a picker, under who shares them: the person's own, the workspace's, then each project's (P05-001). A name that
 * more than one view has (every project has a "Board") carries its group too, since a closed select shows only the chosen option.
 */
export function viewGroups(views: View[], projects: { id: string; name: string }[]): { name: string; views: { id: string; label: string }[] }[] {
  const count = (name: string) => views.filter((view) => view.name === name).length;
  const group = (name: string, own: View[]) => own.length === 0 ? [] : [{ name,
    views: own.map((view) => ({ id: view.id, label: count(view.name) > 1 ? `${view.name} · ${name}` : view.name })) }];
  const known = new Set(projects.map((project) => project.id));
  return [
    ...group("Only me", views.filter((view) => view.scope === "personal")), ...group("Workspace", views.filter((view) => view.scope === "workspace")),
    ...projects.flatMap((project) => group(project.name, views.filter((view) => view.scope === "project" && view.scopeId === project.id))),
    ...group("Another project", views.filter((view) => view.scope === "project" && !known.has(view.scopeId ?? ""))),
  ];
}

/** Whether some people who see a dashboard of this scope cannot see the view one of its widgets shows (P05-011). */
export function narrowerThan(view: View | undefined, scope: Scope, project: string): boolean {
  if (!view || scope === "personal" || view.scope === "workspace") return false;
  return view.scope === "personal" || scope === "workspace" || view.scopeId !== project;
}

/** Widgets as they are read, row by row, each with its place in the stored list: the order on phones and for Tab (P05-008). */
export function inLayoutOrder<T extends { x: number; y: number }>(widgets: T[]): { widget: T; at: number }[] {
  return widgets.map((widget, at) => ({ widget, at })).sort((a, b) => a.widget.y - b.widget.y || a.widget.x - b.widget.x);
}

/** The first days of an agenda, with at most `limit` entries; a day without any counts as one line. */
export function firstEntries<T extends { entries: unknown[] }>(days: T[], limit: number): T[] {
  const kept: T[] = [];
  let left = limit;
  for (const day of days) {
    if (left <= 0) break;
    kept.push({ ...day, entries: day.entries.slice(0, left) });
    left -= Math.max(1, day.entries.length);
  }
  return kept;
}
