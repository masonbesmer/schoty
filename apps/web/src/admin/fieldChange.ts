import type { SavedView } from "../issues.ts";
import { counted } from "../naming.ts";

/** "This change doesn’t fit 1 stored issue value." (A07-6) */
export function changeSummary(values: number, defaults: number) {
  const parts = [values > 0 && counted(values, "stored issue value"), defaults > 0 && counted(defaults, "default")].filter(Boolean);
  return `This change doesn’t fit ${parts.join(" and ")}.`;
}

/** What turning a field off does to the saved views that use it: filters match nothing, groups and columns go (A07-4, P18-008). */
export function offWarnings(views: Pick<SavedView, "name" | "query" | "display">[], field: string): string[] {
  const say = (used: typeof views, one: string, many: string, then: string) => used.length === 0 ? []
    : [`${used.length === 1 ? "The saved view" : `${String(used.length)} saved views`} ${used.map((view) => `“${view.name}”`).join(", ")} ${used.length === 1 ? one : many}${then}`];
  const until = " until the field is active again.";
  const filters = views.filter((view) => JSON.stringify(view.query ?? {}).includes(field));
  const groups = views.filter((view) => view.display.grouping === "field" && view.display.groupFieldId === field);
  const columns = views.filter((view) => view.display.fieldColumns?.includes(field));
  return [...say(filters, "filters", "filter", ` on it and will show no issues${until}`), ...say(groups, "groups", "group", ` by it and will show ${groups.length === 1 ? "its" : "their"} issues ungrouped${until}`),
    ...say(columns, "shows", "show", ` it and will leave it out${until}`)];
}
