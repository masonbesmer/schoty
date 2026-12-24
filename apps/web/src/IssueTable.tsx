import { Fragment } from "react";
import { useIssueMenu } from "./IssueMenu.tsx";
import { Checklist } from "./forms.tsx";
import { Avatars, BlockedBadge, DateText, IssueStatus, LabelChips, PriorityLabel, TypeLabel } from "./Badges.tsx";
import { groupIssues, groupableFields, projectFields, type FieldDefinition, type Grouping, type Names } from "./grouping.ts";
import { fieldText } from "./CustomFields.tsx";
import { cardFieldLabel, columnLabel, defaultColumns, type CardField, type Column } from "./display.ts";
import { statusName, useLabelsOf, usePeople, useScope, useTypesOf, useUnnamed, type Issue, type ProjectIssueType } from "./issues.ts";
import { href, useRoute, follow } from "./route.ts";
import { TableScroll } from "./Table.tsx";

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
 * categories, custom fields) and the labels. Until then a list would be grouped and named by placeholders and rearrange
 * when the names arrive (R02-4, R02-5), so its page keeps the skeleton up. A lookup that failed counts as settled: the
 * list then shows with the fallback names. The queries are the ones `useNames` reads, so nothing is asked twice.
 */
export function useNamesSettled(projects: string[]): boolean {
  const ids = [...new Set(projects)];
  const types = useTypesOf(ids);
  const labels = useLabelsOf(ids);
  return [...types, ...labels].every((query) => !query.isPending);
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

function Cell({ column, issue, names, blocked }: { column: Column; issue: Issue; names: TableNames; blocked: boolean }) {
  const route = useRoute();
  switch (column) {
    case "key": return <td><code>{issue.key}</code></td>;
    case "title": {
      // The issue opens over the page it is listed on (a project list, view, My work…), keeping its filter, sort,
      // grouping and columns, so closing it comes back there (V12-10).
      const target = { ...route, issue: issue.key };
      return <td className="title-cell"><a href={href(target)} onClick={(event) => { follow(event, target); }}>{issue.title}</a> {blocked && issue.blocked && <BlockedBadge />} <Checklist checklist={issue.checklist} /></td>;
    }
    case "type": return <td><TypeLabel types={names.typesOf(issue.projectId)} type={issue.type} /></td>;
    case "status": return <td><IssueStatus types={names.typesOf(issue.projectId)} issue={issue} /></td>;
    case "priority": return <td><PriorityLabel priority={issue.priority} /></td>;
    case "assignees": return <td className="people-cell"><Avatars named names={issue.assigneeIds.map(names.person)} full={issue.assigneeIds.map(names.fullName)} /></td>;
    case "labels": return <td className="labels-cell">{issue.labelIds.length > 0 ? <LabelChips names={issue.labelIds.map(names.label)} /> : "—"}</td>;
    case "start-date": return <td className="date">{issue.startDate ? <DateText value={issue.startDate} /> : "—"}</td>;
    case "due-date": return <td className="date">{issue.dueDate ? <DateText value={issue.dueDate} /> : "—"}</td>;
    case "updated-at": return <td className="date"><DateText value={issue.updatedAt} /></td>;
  }
}

export type Selection = { selected: ReadonlySet<string>; onSelect: (ids: string[], on: boolean) => void };

/** A row, with the issue's actions menu in a column of its own at the end (P15-008) and on right-click or Shift+F10. */
function Row({ issue, columns, fields, names, blocked, selection }: {
  issue: Issue; columns: Column[]; fields: FieldDefinition[]; names: TableNames; blocked: boolean; selection: Selection | undefined;
}) {
  const menu = useIssueMenu(issue);
  return <tr data-issue={issue.id} {...menu.contextProps}>
    {selection && <td><label className="check-target"><input type="checkbox" aria-label={`Select ${issue.key}`} checked={selection.selected.has(issue.id)}
      onChange={(event) => { selection.onSelect([issue.id], event.target.checked); }} /></label></td>}
    {columns.map((c) => <Cell key={c} column={c} issue={issue} names={names} blocked={blocked} />)}
    {fields.map((field) => <td key={field.id}>{fieldValueText(issue, field.id, names) || "—"}</td>)}
    <td className="issue-actions">{menu.trigger}{menu.element}</td>
  </tr>;
}

/**
 * Issues as a table per group, with the chosen columns. Grouping is client-side over the loaded
 * issues; an issue with several values (assignees, labels) is listed under each. `blocked` marks
 * blocked issues beside their title. With `partial` (more pages to load) a group's count reads "n loaded".
 */
export function IssueTable({ issues, columns = defaultColumns, fieldColumns, grouping = "none", groupFieldId, label, selection, blocked = true, partial = false }: {
  issues: Issue[]; columns?: Column[] | undefined; fieldColumns?: string[] | undefined; grouping?: Grouping | undefined; groupFieldId?: string | undefined;
  label?: string | undefined; selection?: Selection | undefined; blocked?: boolean | undefined; partial?: boolean | undefined;
}) {
  const names = useNames(issues);
  const fields = shownFields(fieldColumns, names);
  const groups = groupIssues(issues, grouping, names, names.fields.find((field) => field.id === groupFieldId));
  return groups.map((group) => {
    const all = selection !== undefined && group.issues.every((issue) => selection.selected.has(issue.id));
    // A table with many columns scrolls sideways in its own focusable area rather than past the page (A15-4).
    const table = <TableScroll label={group.label ? `${group.label} table` : `${label ?? "Issues"} table`} actions><table className="issues">
      <thead><tr>
        {selection && <th scope="col"><label className="check-target"><input type="checkbox" aria-label={group.label ? `Select all in ${group.label}` : "Select all issues"} checked={all}
          onChange={(event) => { selection.onSelect(group.issues.map((issue) => issue.id), event.target.checked); }} /></label></th>}
        {columns.map((c) => <th key={c} scope="col" className={c === "title" ? "title-cell" : undefined}>{columnLabel[c]}</th>)}
        {fields.map((field) => <th key={field.id} scope="col">{field.definition.name}</th>)}
        <th scope="col"><span className="visually-hidden">Actions</span></th>
      </tr></thead>
      <tbody>{group.issues.map((issue) => <Row key={issue.id} issue={issue} columns={columns} fields={fields} names={names} blocked={blocked} selection={selection} />)}</tbody>
    </table></TableScroll>;
    if (!group.label && !label) return <Fragment key={group.key}>{table}</Fragment>;
    return <section key={group.key} className="view-group" aria-label={group.label || label}>
      {group.label && <h3 aria-level={2}>{group.label} <span className="muted">{group.issues.length}{partial && " loaded"}</span></h3>}
      {table}
    </section>;
  });
}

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
    {grouping === "field" && <label className={className}><span>Group by field</span>
      <select value={fieldId} required onChange={(event) => { onChange("field", event.target.value); }}>
        {hiddenField && <option value={hiddenField}>{hiddenName ?? "Not available"}</option>}
        {fields.map((field) => <option key={field.id} value={field.id}>{field.definition.name}</option>)}
      </select>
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
