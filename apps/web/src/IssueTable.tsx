import { groupIssues, groupableFields, projectFields, type FieldDefinition, type Group, type Grouping, type Names } from "./grouping.ts";
import { fieldText } from "./CustomFields.tsx";
import { cardFieldLabel, columnLabel, type CardField, type Column } from "./display.ts";
import { statusName, statusUnread, useAssignableOf, useDirectory, useLabelsOf, usePeople, useScope, useTypesOf, useUnnamed, type Issue, type ProjectIssueType } from "./issues.ts";
import { useLookups } from "./settled.ts";
import { SearchSelect } from "./ux/SearchSelect.tsx";

/** Display names for the issues' projects, types, labels and people, and the fields they can be grouped by. */
export function useNames(issues: Issue[]) {
  const { user, projects } = useScope();
  const ids = [...new Set(issues.map((issue) => issue.projectId))];
  const types = useTypesOf(ids);
  const labels = useLabelsOf(ids);
  const people = usePeople(ids);
  const nameless = useUnnamed(ids[0] ?? "")("Person without access");
  const typesOf = (project: string): ProjectIssueType[] | undefined => types[ids.indexOf(project)]?.data;
  const labelName = new Map(labels.flatMap((q) => q.data ?? []).map((l) => [l.id, l.name]));
  const names: Names = {
    status: (issue) => statusName(typesOf(issue.projectId), issue),
    project: (id) => projects.find((p) => p.id === id)?.name ?? "Project",
    person: (id) => id === user ? "You" : people.get(id) ?? nameless,
    label: (id) => labelName.get(id) ?? "Label",
  };
  const fullName = (id: string) => people.get(id) ?? names.person(id);
  return { ...names, fullName, typesOf, fields: groupableFields(types.map((q) => q.data)), allFields: projectFields(types.map((q) => q.data)) };
}

type TableNames = ReturnType<typeof useNames>;

/**
 * Whether the names a list of these projects' issues is drawn with have settled: the issue types (statuses, their
 * categories, custom fields), the labels and the people. Until then a list would be grouped and named by placeholders and
 * rearrange when the names arrive (R02-4, R02-5), so its page keeps the skeleton up; for how long, and what is `missing`
 * then, is `useLookups`' rule. `projects` is undefined while the issues are not there to name them; `visit` is the list the
 * page shows (its mode, filter and sort): another list may have to wait for the names of other projects.
 * The queries are the ones `useNames` reads, so nothing is asked twice.
 */
export function useNamesSettled(projects: string[] | undefined, visit = "") {
  const ids = [...new Set(projects)];
  // The directory names nobody else to a guest; the assignable people of a project they work in do (ADRs 0059, 0143).
  // The rows read them for everyone, so they are asked for here in any case, together with the rest.
  const assignable = useAssignableOf(ids);
  const people = useScope().role === "guest" ? assignable : [];
  const names = [...["types", "labels", ...people.length > 0 ? ["people"] : []].flatMap((what) => ids.map((id) => `${what} ${id}`)), "directory"];
  return useLookups([...useTypesOf(ids), ...useLabelsOf(ids), ...people, useDirectory()], projects !== undefined, visit, names);
}

/**
 * Groups issues as the view says. By status, the issues of a project whose workflows could not be read stand together at the
 * end, or in no group when that is all of them: their ids would make groups without a name.
 */
export function groupsOf(issues: Issue[], grouping: Grouping, names: TableNames, field?: FieldDefinition): Group[] {
  const unread = grouping === "status" ? issues.filter((issue) => !names.typesOf(issue.projectId)) : [];
  if (unread.length === 0) return groupIssues(issues, grouping, names, field);
  const rest = groupIssues(issues.filter((issue) => names.typesOf(issue.projectId)), grouping, names, field);
  return [...rest, { key: "unread", label: rest.length > 0 ? statusUnread : "", order: "", issues: unread }];
}

/** An issue's value of a custom field as text, "" when it has none (list columns, QA A17-4). */
export function fieldValueText(issue: Issue, fieldId: string, names: TableNames): string {
  const field = names.typesOf(issue.projectId)?.flatMap((type) => type.definitions).find((item) => item.id === fieldId);
  const value = issue.customFields?.find((item) => item.fieldId === fieldId)?.value;
  if (!field || !value) return "";
  return fieldText(field, value, (value.ids ?? []).map((id) => ({ id, label: names.fullName(id) })));
}

/** The custom fields of `ids` this reader knows, in order; a field it cannot see or no longer active is left out. */
export const shownFields = (ids: string[] | undefined, names: TableNames): FieldDefinition[] =>
  (ids ?? []).flatMap((id) => names.allFields.filter((field) => field.id === id));

export type Selection = { selected: ReadonlySet<string>; onSelect: (ids: string[], on: boolean) => void };

/** The grouping choice of a list; `hiddenField` keeps a stored field the reader cannot use selectable. */
export function GroupBy({ grouping, fieldId, fields, withProject, hiddenField, hiddenName, className = "field", onChange }: {
  className?: string | undefined; grouping: Grouping; fieldId: string; fields: FieldDefinition[]; withProject?: boolean | undefined; hiddenField?: string | undefined; hiddenName?: string | undefined;
  onChange: (grouping: Grouping, fieldId: string) => void;
}) {
  return <>
    <label className={className}><span>Group by</span><select value={grouping} onChange={(event) => {
      const next = event.target.value as Grouping;
      onChange(next, next === "field" ? fieldId || hiddenField || (fields[0]?.id ?? "") : fieldId);
    }}>
      <option value="none">No grouping</option><option value="status">Status</option><option value="assignee">Assignee</option>
      <option value="priority">Priority</option>{withProject && <option value="project">Project</option>}<option value="label">Label</option>
      {(fields.length > 0 || hiddenField) && <option value="field">Custom field</option>}
    </select></label>
    {/* The custom fields come from the project and can be many: searchable (choice overload). */}
    {grouping === "field" && <label className={className}><span>Group by field</span>
      <SearchSelect value={fieldId} required onChange={(value) => { onChange("field", value); }}
        options={[...hiddenField ? [{ value: hiddenField, label: hiddenName ?? "Not available" }] : [], ...fields.map((field) => ({ value: field.id, label: field.definition.name }))]} />
    </label>}
  </>;
}

/**
 * Checkboxes for a list's visible columns (a newly shown column goes last) and its blocker mark. Rows always show the
 * key and title, so their display properties leave them out (`fixed`).
 */
export function ColumnChoices({ columns, onChange, blocked, onBlocked, legend = "Columns", fixed = [], fields = [], fieldColumns = [], onFields }: {
  columns: Column[]; onChange: (columns: Column[]) => void; blocked: boolean; onBlocked: (blocked: boolean) => void; legend?: string; fixed?: Column[];
  fields?: FieldDefinition[]; fieldColumns?: string[]; onFields?: ((ids: string[]) => void) | undefined;
}) {
  return <><fieldset className="choices"><legend>{legend}</legend>{(Object.keys(columnLabel) as Column[]).filter((c) => !fixed.includes(c)).map((c) =>
    <label key={c}><input type="checkbox" checked={columns.includes(c)} onChange={(event) => {
      onChange(event.target.checked ? [...columns, c] : columns.filter((x) => x !== c));
    }} /> {columnLabel[c]}</label>)}
    {/* Custom fields as columns (QA A17-4), after the built-in ones; at most 10. */}
    {onFields && fields.map((field) => <label key={field.id}><input type="checkbox" checked={fieldColumns.includes(field.id)}
      disabled={!fieldColumns.includes(field.id) && fieldColumns.length >= 10} onChange={(event) => {
        onFields(event.target.checked ? [...fieldColumns, field.id] : fieldColumns.filter((x) => x !== field.id));
      }} /> {field.definition.name}</label>)}</fieldset>
    <label className="check"><input type="checkbox" checked={blocked} onChange={(event) => { onBlocked(event.target.checked); }} /> Mark blocked issues</label>
  </>;
}

/** Checkboxes for what a board's cards show besides the key and title. */
export function CardFieldChoices({ fields, onChange }: { fields: CardField[]; onChange: (fields: CardField[]) => void }) {
  return <fieldset className="choices"><legend>Card fields</legend>{(Object.keys(cardFieldLabel) as CardField[]).map((f) =>
    <label key={f}><input type="checkbox" checked={fields.includes(f)} onChange={(event) => {
      onChange(event.target.checked ? [...fields, f] : fields.filter((x) => x !== f));
    }} /> {cardFieldLabel[f]}</label>)}</fieldset>;
}
