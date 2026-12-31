import { useMilestones } from "./Milestones.tsx";
import { labelOptions } from "./labels.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";
import { TypedDate } from "./DatePicker.tsx";
import { MAX_DAY } from "./fieldErrors.ts";
import { FilterBar, useURLFilter } from "./FilterBar.tsx";
import { ProjectHeader, ReadOnlyNote, ViewOptions } from "./ProjectHeader.tsx";
import { ExportHint, SaveAsView } from "./SaveView.tsx";
import { MAX_VALUES, combine, type IssueFilter } from "./filters.ts";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQueries, useQuery, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "./Dialog.tsx";
import { CreateIssue, setCreated, useCreated } from "./CreateIssue.tsx";
import { focusAfter, focusSoon, nextRow } from "./focus.ts";
import { LoadMore, remaining } from "./LoadMore.tsx";
import { CsvImport } from "./CsvImport.tsx";
import { blockedMessage, blockedText } from "./rules.ts";
import { APIError, api, data, problemCode, problemText, requestKey, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { TransitionChoice } from "./Board.tsx";
import { Alert, useAction } from "./forms.tsx";
import { priorities, priorityLabel, statusesOf, statusName, useAssignable, useKey, useMilestonesOf, useProjectLabels, useProjectTypes, useRefresh, useScope, workflowStatus, type Issue, type Project } from "./issues.ts";
import { shortDate } from "./dates.ts";
import { follow, href, navigate, useRoute, type ProjectTab, type Route } from "./route.ts";
import { useOnce, useStands } from "./settled.ts";
import { Stays, useOnScreen, useStill } from "./keep.tsx";
import { useLeaveGuard } from "./leave.ts";
import { useRestore, useUndoTrash } from "./trash.ts";
import { tip } from "./tooltip.ts";
import { useMedia } from "./swipe.ts";
import { DateText } from "./Badges.tsx";
import { dayIn } from "./time.ts";
import { may } from "./may.ts";
import { ColumnChoices, GroupBy, useNamesSettled } from "./IssueTable.tsx";
import { IssueRows, type BacklogRows } from "./IssueRows.tsx";
import { fieldGone, groupableFields, projectFields, type FieldDefinition } from "./grouping.ts";
import { FieldInput, fieldText } from "./CustomFields.tsx";
import { columnsParam, groupParam, parseColumns, parseFieldColumns, parseFieldSort, parseGroup, parseSort, rowColumns, sortLabel, sortableKinds, sorts } from "./display.ts";
import { issueCount } from "./naming.ts";
import { childrenFirst, readPages } from "./lists.ts";
import { Loading, SkeletonRows } from "./loading.tsx";
import { SkeletonList } from "./ux/Skeleton.tsx";
import { LoadFailed, NamesMissing } from "./LoadFailed.tsx";
import { EmptyState, focusFilter } from "./EmptyState.tsx";

type IssuePage = components["schemas"]["IssueQueryPage"];

/** Issues per page of one status group on the Issues page. */
const groupPage = 50;

/** `values` in runs of at most `size` (the server takes at most 16 children in one and/or node). */
function chunks<T>(values: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, at) => values.slice(at * size, (at + 1) * size));
}
type Transition = components["schemas"]["AvailableTransition"];
type Pending = { issue: Issue; transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined };

type BulkChanges = components["schemas"]["IssueBulkChanges"];
type FieldChange = NonNullable<BulkChanges["customFields"]>[number];
type FieldValue = components["schemas"]["FieldValue"];

/**
 * Sets or clears one custom field on the selected issues (QA A17-4): choose the field, enter a value, then Set; Clear empties it.
 * An issue whose type the field does not apply to fails with the reason.
 */
function BulkField({ fields, people, onSet }: { fields: FieldDefinition[]; people: { id: string; label: string }[]; onSet: (change: FieldChange) => void }) {
  const [id, setId] = useState("");
  const [value, setValue] = useState<FieldValue | null>(null);
  const field = fields.find((item) => item.id === id);
  return <>
    <SearchSelect label="Custom field" value={id} onChange={(next) => { setId(next); setValue(null); }}
      options={fields.map((item) => ({ value: item.id, label: item.definition.name }))} />
    {field && <FieldInput field={field} value={value ?? undefined} required={false} people={people} named={new Map(people.map((person) => [person.id, person.label]))} onChange={setValue}
      keys={{ otherwise: "Set applies it to the selected issues." }} />}
    {field && <button type="button" className="secondary" disabled={!value} onClick={() => { if (value) onSet({ fieldId: field.id, value }); setValue(null); }}>
      Set {field.definition.name}</button>}
    {field && <button type="button" className="secondary" onClick={() => { onSet({ fieldId: field.id }); setValue(null); }}>Clear {field.definition.name}</button>}
  </>;
}
type BulkResult = components["schemas"]["IssueBulkResult"];

/**
 * A bulk date, typed in any common way ("fri", "+3d", "12/31": Postel's law) and taken with Enter once the line under it has
 * said which day that is, never on each keystroke: every selected issue would get each half-typed value.
 */
function BulkDate({ label, onSet }: { label: string; onSet: (day: string) => void }) {
  return <div className="field bulk-typed-date"><span aria-hidden="true">{label}</span><TypedDate label={label} max={MAX_DAY} onPick={onSet} /></div>;
}

/**
 * Changes the selected issues and reports each issue's result. With one issue selected, a pick applies at once; with more,
 * picks are collected and "Apply to n issues" sends them together, so a mis-pick changes nothing (A17-19). Trash always asks.
 */
function BulkBar({ project, issues, hidden, onAll, outcome, onDone }: {
  project: Project; issues: Issue[]; /** How many of them are in collapsed groups, out of sight. */ hidden: number; onAll?: (() => void) | undefined;
  /** The last bulk edit, while some of its issues failed and are still selected. */
  outcome: ReactNode; onDone: (result?: BulkOutcome) => void;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const types = useProjectTypes(project.id).data;
  const labels = useProjectLabels(project.id).data;
  const milestones = useMilestones(project.id).data?.filter((m) => m.state === "open") ?? [];
  const people = useAssignable(project.id).data ?? [];
  const customFields = projectFields([types]);
  const personNames = people.map((person) => ({ id: person.id, label: person.displayName }));
  const statuses = statusesOf(types?.filter((t) => t.active)).map((s): [string, string] => [s.id, s.name]);
  const [pending, setPending] = useState<BulkChanges>({});
  // What was collected for several issues stays collected when only one of them is left.
  const staged = issues.length > 1 || Object.keys(pending).length > 0;
  // The bottom bar's "More…" sheet (narrow or short screens); it closes once a change is applied, so the result shows.
  const [sheet, setSheet] = useState(false);
  // How many issues the server has answered for while a change is applied (P07-005).
  const [applied, setApplied] = useState(0);
  function apply(changes: BulkChanges, sent: string[]) {
    const from = new Map(issues.map((issue) => [issue.id, statusName(types, issue)]));
    const to = statuses.find(([id]) => id === changes.status)?.[1];
    void action.run(async () => {
      // The server takes at most 100 issues a request (ADR 0036): a larger selection goes in batches, and their results
      // are reported together (A07-3). Each issue still takes all of the changes or none.
      const outcome: BulkResult = { committed: true, results: [] };
      setApplied(0);
      // An issue goes to the trash only after its sub-issues (ADR 0016).
      const ordered = changes.trash ? childrenFirst(issues) : issues;
      for (let at = 0; at < ordered.length; at += BULK_LIMIT) {
        const part = data(await api.POST("/workspaces/{workspace}/issues/bulk", {
          params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
          body: { items: ordered.slice(at, at + BULK_LIMIT).map((issue) => ({ id: issue.id, version: issue.version })), atomic: false, changes },
        }));
        outcome.committed &&= part.committed;
        outcome.results.push(...part.results);
        setApplied(outcome.results.length);
      }
      setPending({});
      setSheet(false);
      await refresh();
      onDone({ result: outcome, changes: sent, from, to });
    });
  }
  const pick = (changes: BulkChanges) => { if (staged) setPending((current) => ({ ...current, ...changes })); else apply(changes, describe(changes)); };
  const name = (list: { id: string; name?: string; displayName?: string }[] | undefined, id: string | undefined) => {
    const found = list?.find((item) => item.id === id);
    return found?.name ?? found?.displayName ?? "";
  };
  const day = (value: string | null | undefined) => value ? shortDate(value).short : "cleared";
  function describe(changes: BulkChanges): string[] {
    return [
      changes.priority && `Priority: ${priorityLabel[changes.priority] ?? changes.priority}`,
      changes.status && `Status: ${statuses.find(([id]) => id === changes.status)?.[1] ?? changes.status}`,
      changes.addLabelIds && `Add label: ${name(labelOptions(labels).map(({ id, label }) => ({ id, name: label })), changes.addLabelIds[0])}`,
      changes.removeLabelIds && `Remove label: ${name(labelOptions(labels).map(({ id, label }) => ({ id, name: label })), changes.removeLabelIds[0])}`,
      changes.milestoneId && `Milestone: ${changes.milestoneId.value === null ? "none" : name(milestones, changes.milestoneId.value)}`,
      changes.addAssigneeIds && `Add assignee: ${name(people, changes.addAssigneeIds[0])}`,
      changes.removeAssigneeIds && `Remove assignee: ${name(people, changes.removeAssigneeIds[0])}`,
      changes.startDate && `Start date: ${day(changes.startDate.value)}`,
      changes.dueDate && `Due date: ${day(changes.dueDate.value)}`,
      ...(changes.customFields ?? []).map((change) => {
        const field = customFields.find((item) => item.id === change.fieldId);
        const label = field?.definition.name ?? "Custom field";
        return `${label}: ${change.value && field ? fieldText(field, change.value, personNames) : "cleared"}`;
      }),
      changes.trash && "Move to trash",
    ].filter((item): item is string => Boolean(item));
  }
  const summary = describe(pending);
  // Staged changes live only in this bar: a reload, or a move to another page, asks first instead of dropping them (A06-4). So
  // does another filter, mode, sort or grouping, which can take the selected issues, and the bar, off the page. Opening an issue does not.
  const route = useRoute();
  const unapplied = summary.join("; ");
  const samePage = (to: Route) => to.workspace === route.workspace && to.project === route.project && to.tab === route.tab && !to.trash && !to.csv && !to.settings && !to.page && !to.view;
  useLeaveGuard(unapplied !== "", (to) => samePage(to)
    ? { title: "Change the list without applying?", detail: `Not applied yet: ${unapplied}. Showing other issues discards these changes.`, action: "Discard and go on", onLeave: () => { setPending({}); } }
    : { title: "Leave without applying?", detail: `Not applied yet: ${unapplied}. Leaving this page discards these changes.` },
    (to) => samePage(to) && (["mode", "sort", "filter", "epic", "group"] as const).every((name) => to[name] === route[name]));
  // Where the bar stays at the top of the window, the page keeps keyboard focus out from under it (A15-12): its height is
  // the page's scroll padding. Where it is fixed to the bottom, its height is the room the page keeps under the last row,
  // and it spans the main column only, so the navigator beside it stays whole.
  const compact = useCompact();
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = bar.current;
    if (!element) return undefined;
    const root = document.documentElement;
    const main = compact ? element.closest(".workspace-main") : null;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--bulk-bar-size", `${String(element.offsetHeight)}px`);
      if (!main) return;
      const box = main.getBoundingClientRect();
      root.style.setProperty("--bulk-dock-start", `${String(Math.max(0, box.left))}px`);
      root.style.setProperty("--bulk-dock-end", `${String(Math.max(0, root.clientWidth - box.right))}px`);
    });
    observer.observe(element);
    if (main) observer.observe(main);
    return () => {
      observer.disconnect();
      for (const name of ["--bulk-bar-size", "--bulk-dock-start", "--bulk-dock-end"]) root.style.removeProperty(name);
    };
  }, [compact]);
  // A select shows the collected value while it waits for Apply; with one issue it resets after each pick.
  const shown = (value: string | null | undefined) => staged ? value ?? "" : "";
  const pendingId = useId();
  // The sheet belongs to the bottom bar: a window that grows past the breakpoint drops it rather than keeping it for later.
  if (!compact && sheet) setSheet(false);
  // The controls are built once and placed by the layout below: in the bar on a wide, tall screen; in the bottom bar's
  // quick picks and the "More…" sheet on a narrow or short one. Every copy calls the same pick, so they stay in step.
  const priority = <label className="field"><span>Set priority</span><select value={shown(pending.priority)} onChange={(e) => { pick({ priority: e.target.value as Issue["priority"] }); }}>
    <option value="" disabled>Choose…</option>{priorities.map((p) => <option key={p} value={p}>{priorityLabel[p]}</option>)}
  </select></label>;
  // Statuses, people, labels and milestones come from the project and can be many: searchable, with the recent picks first
  // (choice overload, working memory). A pick applies only when it is made, never while arrowing through a closed list (BUG-10).
  const statusOptions = statuses.map(([id, name]) => ({ value: id, label: name }));
  const status = <SearchSelect label="Move to status" value={shown(pending.status)} onChange={(value) => { pick({ status: value }); }} options={statusOptions} />;
  const personOptions = people.map((p) => ({ value: p.id, label: p.displayName }));
  const recentPeople = `recent:people:${project.id}`;
  const labelChoices = labelOptions(labels).map(({ id, label }) => ({ value: id, label }));
  // Grouped by how often they are used (Hick's law, Pareto): status, who does it and priority in view; the rarer changes in
  // "More changes", which opens by itself while one of them waits to be applied; Move to trash last, apart (serial position).
  const rareStaged = Boolean(pending.addLabelIds ?? pending.removeLabelIds ?? pending.milestoneId ?? pending.removeAssigneeIds ?? pending.customFields ?? pending.startDate ?? pending.dueDate);
  const addAssignee = people.length > 0 && <SearchSelect label="Add assignee" value={shown(pending.addAssigneeIds?.[0])} recentKey={recentPeople}
    onChange={(value) => { pick({ addAssigneeIds: [value] }); }} options={personOptions} />;
  const controls = <>
    <div className="bulk-main">
    {status}
    {addAssignee}
    {priority}
    </div>
    <details className="folded bulk-more" open={rareStaged || undefined}><summary>More changes</summary><div className="bulk-more-fields">
    <SearchSelect label="Add label" value={shown(pending.addLabelIds?.[0])} recentKey={`recent:labels:${project.id}`}
      onChange={(value) => { pick({ addLabelIds: [value] }); }} options={labelChoices} />
    <SearchSelect label="Remove label" value={shown(pending.removeLabelIds?.[0])} onChange={(value) => { pick({ removeLabelIds: [value] }); }} options={labelChoices} />
    {milestones.length > 0 && <SearchSelect label="Set milestone" value={shown(pending.milestoneId && (pending.milestoneId.value ?? "none"))}
      onChange={(value) => { pick({ milestoneId: { value: value === "none" ? null : value } }); }}
      options={[{ value: "none", label: "No milestone" }, ...milestones.map((m) => ({ value: m.id, label: m.name }))]} />}
    {/* Assignees and start date, as bulk edit defines them (docs/14 V2-3, ADR 0036; A07-5). */}
    {people.length > 0 && <SearchSelect label="Remove assignee" value={shown(pending.removeAssigneeIds?.[0])} onChange={(value) => { pick({ removeAssigneeIds: [value] }); }}
      options={personOptions} />}
    {customFields.length > 0 && <BulkField fields={customFields} people={personNames} onSet={(change) => {
      pick({ customFields: [...(pending.customFields ?? []).filter((item) => item.fieldId !== change.fieldId), change] });
    }} />}
    {/* Each date with its own Clear, so the two never come apart when the controls wrap (P07-014). */}
    <div className="bulk-date"><BulkDate label="Set start date" onSet={(day) => { pick({ startDate: { value: day } }); }} />
      <button type="button" className="secondary" onClick={() => { pick({ startDate: { value: null } }); }}>Clear<span className="visually-hidden"> start date</span></button></div>
    <div className="bulk-date"><BulkDate label="Set due date" onSet={(day) => { pick({ dueDate: { value: day } }); }} />
      <button type="button" className="secondary" onClick={() => { pick({ dueDate: { value: null } }); }}>Clear<span className="visually-hidden"> due date</span></button></div>
    </div></details>
    {/* No confirmation: the trash keeps them, and the toast that follows offers Undo (Tesler's law). The count is in its name. */}
    <button type="button" className="secondary danger bulk-trash" onClick={() => { apply({ trash: true }, describe({ trash: true })); }}>
      Move to trash</button>
  </>;
  const clear = () => { setPending({}); onDone(); };
  const pendingBlock = (id: string, inSheet = false) => {
    if (summary.length === 0) return false;
    // In the sheet (a dialog) Apply is the one filled button; in the bar it is outlined, as the page's New issue is its fill (Von Restorff).
    const send = <button type="button" className={inSheet ? "primary" : "secondary"} disabled={action.busy || issues.length === 0} aria-describedby={id} aria-busy={action.busy || undefined}
      onClick={() => { apply(pending, summary); }}>Apply to {issueCount(issues.length)}</button>;
    const discard = <button type="button" className="secondary" disabled={action.busy} onClick={() => { setPending({}); }}>Discard changes</button>;
    // One order everywhere, the bar and the sheet alike: Discard, then Apply at the end edge (Jakob's law, BUG-07).
    return <div className="bulk-pending">
      <p id={id}>Not applied yet: {summary.join("; ")}.</p>
      <div className={inSheet ? "actions dialog-actions" : "actions bulk-pending-actions"}>{discard}{send}</div>
    </div>;
  };
  const selectAll = onAll && <button type="button" className="link" onClick={onAll}>Select all shown issues</button>;
  const count = `${String(issues.length)} selected`;
  const folded = hidden > 0 && <span className="muted">{hidden === issues.length ? "in collapsed groups" : `${String(hidden)} in collapsed groups`}</span>;
  const progress = <p role="status" className="bulk-progress">{action.busy && issues.length > 0 && `Updating ${issueCount(issues.length)}…${applied > 0 ? ` ${String(applied)} done.` : ""}`}</p>;
  if (!compact) return <section ref={bar} className="bulk-bar" aria-label="Bulk edit">
    {/* Clear selection ends the head row, away from Move to trash, which ends the fields (R02-20). */}
    <p className="bulk-head"><strong>{count}</strong>{folded}{selectAll}<button type="button" className="secondary" disabled={action.busy} onClick={clear}>Clear selection</button></p>
    <fieldset disabled={action.busy || issues.length === 0} className="row">
      {controls}
    </fieldset>
    {pendingBlock("bulk-pending")}
    {progress}
    {outcome}
    <Alert>{action.error}</Alert>
  </section>;
  // On a narrow or short screen (R4) the bar is one slim row fixed to the bottom of the window, so rows selected far down
  // the list can be acted on where they are. It keeps the two picks used most when triaging (status, then who takes the
  // work) and puts every control in a sheet behind "More…". Staged changes and their Apply show above the row.
  const quick = <>
    <SearchSelect aria-label="Move to status" placeholder="Status" value={shown(pending.status)} onChange={(value) => { pick({ status: value }); }} options={statusOptions} />
    {people.length > 0 ? <SearchSelect aria-label="Add assignee" placeholder="Assign" value={shown(pending.addAssigneeIds?.[0])} recentKey={recentPeople}
      onChange={(value) => { pick({ addAssigneeIds: [value] }); }} options={personOptions} /> : <select aria-label="Set priority" value={shown(pending.priority)} onChange={(e) => { pick({ priority: e.target.value as Issue["priority"] }); }}>
      <option value="" disabled>Priority</option>{priorities.map((p) => <option key={p} value={p}>{priorityLabel[p]}</option>)}
    </select>}
  </>;
  return <section ref={bar} className="bulk-bar bulk-dock" aria-label="Bulk edit">
    {!sheet && outcome}
    {!sheet && progress}
    {!sheet && pendingBlock(pendingId)}
    {!sheet && <Alert>{action.error}</Alert>}
    <div className="bulk-dock-row">
      <strong className="bulk-count">{count}</strong>
      <fieldset disabled={action.busy || issues.length === 0} className="bulk-quick">{quick}</fieldset>
      <button type="button" className="secondary" aria-haspopup="dialog" aria-expanded={sheet} onClick={() => { setSheet(true); }}>More…</button>
      <button type="button" className="quiet bulk-clear" aria-label="Clear selection" onClick={clear}>×</button>
    </div>
    {sheet && <Dialog title={`Edit ${issueCount(issues.length)}`} className="bulk-sheet" onClose={() => { setSheet(false); }}>
      {(selectAll || folded) && <p className="bulk-head">{folded}{selectAll}</p>}
      <fieldset disabled={action.busy || issues.length === 0} className="row">{controls}</fieldset>
      {progress}
      {pendingBlock(pendingId, true)}
      <Alert>{action.error}</Alert>
    </Dialog>}
  </section>;
}

/**
 * Screens where the whole bar at the top would cover a third of the window or more, tablets and unfolded phones among them
 * (P07-010): there it docks to the bottom as one row.
 */
const useCompact = () => useMedia("(max-width: 900px), (max-height: 700px)");

/** A bulk edit's result with the changes it sent, as the bar described them. */
type BulkOutcome = { result: BulkResult; changes: string[]; /** Each issue's status before, and the one asked for. */ from: Map<string, string>; to: string | undefined };
/** The title link of the first of these issues whose row is in view, else of the first that has a row. */
function rowLink(ids: string[]) {
  const links = ids.flatMap((id) => document.querySelector(`.issue-list [data-issue="${id}"] .row-title a`) ?? []);
  return links.find((link) => { const { top, bottom } = link.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; }) ?? links[0];
}
/** Issues one bulk request may name (ADR 0036). */
const BULK_LIMIT = 100;

/**
 * Outcome of the last bulk edit; failed issues stay selected for another try. Each issue takes all of the changes or
 * none (ADR 0036, ADR 0114), so the summary says which changes the updated issues got and that the failed ones got none (A07-3).
 */
function BulkSummary({ outcome: { result, changes, from, to }, keys }: { outcome: BulkOutcome; keys: Map<string, string> }) {
  // Without a rule to name, no transition leads there: said as the board says it (P18-020).
  const unreachable = (item: BulkResult["results"][number]) => item.problem?.code === "transition_unavailable" && to
    ? `its workflow has no transition from ${from.get(item.id) ?? "its status"} to ${to}. Its Status menu lists where it can go next.` : undefined;
  const failed = result.results.filter((r) => r.outcome === "failed");
  const updated = result.results.filter((r) => r.outcome === "updated").length;
  return <div role="status" id="bulk-result" className="notice">
    <p>Updated {updated} of {result.results.length}.{updated > 0 && changes.length > 0 && <> Applied: {changes.join("; ")}.</>}</p>
    {failed.length > 0 && <>
      <p>{failed.length === 1 ? "This issue got" : "These issues got"} none of the changes{changes.length > 1 ? ", since an issue takes all of them or none" : ""}:</p>
      <ul>{failed.map((r) => <li key={r.id}>{keys.has(r.id) ? <code>{keys.get(r.id)}</code> : "An issue"}: {blockedText(r.problem) ?? unreachable(r) ?? problemText(r.problem) ?? "Not updated"}</li>)}</ul>
      {changes.length > 1 && changes.some((change) => change.startsWith("Status: ")) && <p>Failed issues stay selected: to make the other changes, apply them again without the status.</p>}
    </>}
  </div>;
}

function Trash({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const restore = useRestore();
  const action = useAction();
  const list = useInfiniteQuery({
    queryKey: key("trash", project.id, "pages"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: components["schemas"]["IssuePage"]) => page.nextCursor,
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/issues", {
      params: { path: { workspace }, query: { projectId: project.id, trashed: true, limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  if (list.error && !list.data) return <LoadFailed what="The trash" error={list.error} onRetry={() => list.refetch()} busy={list.isFetching} />;
  if (!list.data) return <SkeletonList label="Loading trash…" rows={5} tall />;
  const trashed = list.data.pages.flatMap((page) => page.items);
  if (trashed.length === 0) return <EmptyState id="trash-empty" icon="issues" title="Trash is empty.">Issues moved to the trash wait here and can be restored.</EmptyState>;
  return <>
    {list.error && <LoadFailed what="The trash" error={list.error} onRetry={() => list.refetch()} busy={list.isFetching} />}
    <Alert>{action.error}</Alert>
    <ul className="records">{trashed.map((issue) => {
      // A sub-issue whose parent is in the trash too waits for its parent (ADR 0016); the row and the refusal name it (A04-4).
      const parent = trashed.find((item) => item.id === issue.parentId);
      return <li key={issue.id} className="trash-row">
        <span className="trash-issue"><a className="key-title" href={href({ ...route, issue: issue.key })} onClick={(event) => { follow(event, { ...route, issue: issue.key }); }}><code>{issue.key}</code> {issue.title}</a>
          <span className="muted">{issue.deletedAt && <>Trashed <DateText value={dayIn(issue.deletedAt)} /></>}{parent && ` · sub-issue of ${parent.key}`}</span></span>
        <button className="secondary" disabled={action.busy} onClick={(event) => { const next = nextRow(event.currentTarget, "li", "button"); void action.run(async () => {
          // The row goes also when someone else was first: the list is refreshed either way.
          try { await restore(issue, parent); } finally { focusAfter(next, "trash-empty"); }
        }); }}>Restore {issue.key}</button>
      </li>;
    })}</ul>
    {/* "Show n more" with the server's count of the trash (ADR 0210). */}
    <LoadMore query={list} rows=".trash-row a" left={remaining(list.data.pages[0]?.total, trashed.length, 50)} />
  </>;
}

/**
 * The pages of a project (V12-10, ADR 0083, ADR 0084): Board, Issues (with its Backlog mode), Epics and Milestones. Trash and
 * Import CSV are in the project's "…" menu. Each page's region is labelled by its tab (`tab-<id>`), so no heading repeats it.
 */
/** A project page's header without tools (Epics, Milestones and loading pages; ADR 0091). */
export const ProjectTabs = ({ project, current }: { project: Project; current: ProjectTab | "trash" | "csv" }) => <ProjectHeader project={project} current={current} />;

export type Mode = "all" | "active" | "backlog";
const modes: { id: Mode; label: string }[] = [{ id: "all", label: "All" }, { id: "active", label: "Active" }, { id: "backlog", label: "Backlog" }];
export const modeFilter: Record<Mode, IssueFilter | undefined> = {
  all: undefined,
  active: { kind: "or", children: [{ kind: "status-category", value: "todo" }, { kind: "status-category", value: "active" }] },
  backlog: { kind: "status-category", value: "backlog" },
};

/** All · Active · Backlog (ADR 0084): native radio buttons, so the arrow keys move between the modes. */
export function ModeSwitch({ mode }: { mode: Mode }) {
  const route = useRoute();
  const box = useRef<HTMLFieldSetElement>(null);
  const placed = useRef<{ mode: Mode; left: number; rest?: boolean }>(undefined);
  // On a phone the switches scroll sideways, so the page would not say which mode it is in when that one starts out of view.
  // Placed again as the row fills, until the person scrolls it. A page that opens in the default mode stays at the row's
  // start, so the view switch, View options and Filter are in reach before any chips (R02b-13); once the mode changes, it is followed.
  const on = useOnScreen();
  useLayoutEffect(() => {
    const row = box.current?.closest(".view-head-row");
    if (!row || !on) return;
    if (!placed.current && mode === "all") { placed.current = { mode, left: row.scrollLeft, rest: true }; return; }
    if (placed.current?.mode === mode && (placed.current.rest || placed.current.left !== row.scrollLeft)) return;
    // Only the row moves: scrollIntoView would scroll the page too, away from what the person reads.
    const label = box.current?.querySelector("label:has(:checked)")?.getBoundingClientRect();
    if (label) {
      const { left, right } = row.getBoundingClientRect();
      if (label.left < left) row.scrollLeft -= Math.ceil(left - label.left);
      else if (label.right > right) row.scrollLeft += Math.ceil(Math.min(label.right - right, label.left - left));
    }
    placed.current = { mode, left: row.scrollLeft };
  });
  return <fieldset ref={box} className="mode-switch">
    <legend className="visually-hidden">Show</legend>
    {modes.map((item) => <label key={item.id}><input type="radio" name="issues-mode" checked={item.id === mode}
      onChange={() => { navigate({ ...route, mode: item.id === "all" ? undefined : item.id }); }} />{item.label}</label>)}
  </fieldset>;
}

/** Backlog rank and Move to board (ADR 0083): `reorder` puts an issue at a position of the loaded backlog. */
function useBacklogActions(project: Project, items: Issue[], onMoved?: () => void, more = false) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [pending, setPending] = useState<Pending>();
  const [acknowledged, setAcknowledged] = useState(false);

  function reorder(id: string, to: number) {
    const issue = items.find((item) => item.id === id);
    if (!issue) return;
    // The first and the last say that they are, instead of nothing (P07-022).
    if (to < 0) { announce(`${issue.key} is already first in the backlog.`); return; }
    if (to >= items.length) { announce(more ? `${issue.key} is the last loaded issue. Load more to move it further down.` : `${issue.key} is already last in the backlog.`); return; }
    const rest = items.filter((item) => item.id !== id);
    const previous = rest[to - 1];
    const next = rest[to];
    void action.run(async () => {
      try {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/backlog/reorder", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
          body: { issueId: id, ...(previous && { previousId: previous.id }), ...(next && { nextId: next.id }) },
        }));
        announce(`Moved ${issue.key} to position ${String(to + 1)} of ${String(items.length)}.`);
      } catch (error) {
        const code = problemCode(error);
        if (code === "stale_board" || code === "stale_version") {
          throw new Error("The backlog changed while you were moving the issue. It has been refreshed; try again.", { cause: error });
        }
        throw error;
      } finally {
        await refresh();
      }
    });
  }

  function move(next: Pending, warned = acknowledged) {
    // The row leaves the backlog; keyboard focus then goes to the row that takes its place (A06-1).
    const at = items.findIndex((item) => item.id === next.issue.id);
    const neighbour = items[at + 1] ?? items[at - 1];
    let moved = false;
    void action.run(async () => {
      try {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/backlog/move-to-board", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(next.issue.version), "Idempotency-Key": requestKey() } },
          body: { issueId: next.issue.id, ...(next.transitionId && { transitionId: next.transitionId }), ...(warned && { acknowledgedWarnings: ["blocked"] }) },
        }));
        setPending(undefined);
        setAcknowledged(false);
        announce(`Moved ${next.issue.key} to the board.`);
        moved = true;
        onMoved?.();
      } catch (error) {
        const code = problemCode(error);
        if (code === "transition_choice_required" && error instanceof APIError) {
          setPending({ ...next, transitions: error.problem?.transitions ?? [] });
          return;
        }
        if (code === "transition_warning") { setPending({ ...next, warning: true }); return; }
        setPending(undefined);
        setAcknowledged(false);
        const blocked = blockedMessage(error);
        if (blocked) throw new Error(blocked, { cause: error });
        if (code === "transition_unavailable") {
          throw new Error(`${next.issue.key} can’t move to the board: its workflow has no transition from its status to the board’s first To do column.`, { cause: error });
        }
        if (code === "board_column_missing") {
          throw new Error(`${next.issue.key} can’t move to the board: no board column takes a To do status of its type. Edit the board’s columns first.`, { cause: error });
        }
        throw error;
      } finally {
        await refresh();
        if (moved) focusAfter(neighbour && (() => document.querySelector(`[data-issue="${neighbour.id}"] .row-title a`)));
      }
    });
  }

  const choice = pending && (pending.transitions || pending.warning) && <TransitionChoice pending={pending} target="the board" onClose={() => { setPending(undefined); }}
    returnFocus={() => document.querySelector(`[data-issue="${pending.issue.id}"] .row-move`)}
    onChoose={(next) => { const warned = acknowledged || Boolean(pending.warning); setAcknowledged(warned); move(next, warned); }} />;
  return { reorder, move: (issue: Issue) => { move({ issue }, false); }, choice, error: action.error, busy: action.busy };
}

/**
 * Under the project Board page's header after New issue created an issue there (A17-17): new issues start in the backlog,
 * which the default board leaves out, so this says where it went and offers the backlog's Move to board. It goes once the
 * issue leaves the backlog, is moved or dismissed, or another issue is created.
 */
export function CreatedNotice({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const latest = useCreated();
  const mine = latest?.project === project.id ? latest : undefined;
  const types = useProjectTypes(project.id).data;
  const issue = useQuery({
    queryKey: key("issue", mine?.id ?? ""), enabled: Boolean(mine),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: mine?.id ?? "" } }, signal })),
  });
  const shown = mine && issue.data?.id === mine.id && workflowStatus(types, issue.data)?.category === "backlog" ? issue.data : undefined;
  const actions = useBacklogActions(project, shown ? [shown] : [], () => { setCreated(undefined); });
  if (!shown) return actions.error ? <Alert>{actions.error}</Alert> : null;
  return <div className="notice created-notice">
    <p role="status">Created <a href={href({ workspace, project: project.id, issue: shown.key })}
      onClick={(event) => { follow(event, { workspace, project: project.id, issue: shown.key }); }}>{shown.key}</a> in {statusName(types, shown)}.</p>
    {project.capabilities.mutateIssues && <button type="button" className="secondary" disabled={actions.busy} onClick={() => { actions.move(shown); }}>Move to board</button>}
    <button type="button" className="quiet icon-only" aria-label={`Dismiss the note about ${shown.key}`} {...tip("Dismiss")} onClick={() => { setCreated(undefined); }}>×</button>
    {actions.choice}
    <Alert>{actions.error}</Alert>
  </div>;
}

/**
 * The Issues page (ADR 0084) in three modes: All, grouped by status with Backlog, Done and Canceled collapsed at first;
 * Active, the To do and In progress categories; and Backlog, one group in backlog rank that can be reordered while no
 * other filter or sort is set, with Move to board in each row's actions.
 */
export function ProjectIssues({ project, trash, csv }: { project: Project; trash: boolean; csv: boolean }) {
  const { workspace } = useScope();
  const key = useKey();
  // Sort, grouping and display properties live in the URL next to the filter chips, so a reload or a shared link keeps them (docs/06).
  // Without `group=` the list is grouped by status (ADR 0084); `group=none` turns grouping off.
  const route = useRoute();
  const mode: Mode = route.mode ?? "all";
  const backlogMode = mode === "backlog";
  // Without `sort=` the backlog is in backlog rank and the other modes newest first.
  const sortKey = parseSort(route.sort);
  // A custom field sort (QA A17-4) is `sort=field:<id>` or `field:<id>:desc`.
  const fieldSort = parseFieldSort(route.sort);
  const sorted = Boolean(sortKey ?? fieldSort);
  const sort = sortKey ?? "created";
  const sortBody = fieldSort ?? sorts[sort];
  const { grouping, fieldId = "" } = route.group === undefined ? { grouping: "status" as const } : parseGroup(route.group);
  const properties = parseColumns(route.columns, rowColumns);
  const fieldColumns = parseFieldColumns(route.columns);
  const show = (next: Partial<Route>) => { navigate({ ...route, ...next }, true); };
  const { chips, usable, filter, setChips } = useURLFilter([project.id], true);
  // The ranked backlog comes from the backlog endpoint, which narrows only by epic; other chips and sorts go through the issue query.
  const ranked = backlogMode && !sorted && usable.every((chip) => chip.field === "epic");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<BulkOutcome>();
  // The issues whose rows are on the page now, not folded away in a collapsed group.
  const [shownIds, setShownIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  // The bulk bar comes and goes above the list on a wide, tall window (R02-3): the row the person is on is held where it
  // is by scrolling the page as far as the list moved. Its place is noted before the selection changes and compared after
  // the bar is laid out, and once more a frame later, in case the browser's own scroll anchoring has already made up for it. At the top of a list too
  // short to scroll, and where the bar is docked to the bottom, nothing can or need be done. Once focus has gone elsewhere
  // since the note, the page has scrolled to what has it, which is no move to make up for (E1-2).
  const compact = useCompact();
  const hold = useRef<{ row: Element; top: number; focus: Element | null }>(undefined);
  const keepPlace = () => {
    const floor = document.querySelector(".bulk-bar:not(.bulk-dock)")?.getBoundingClientRect().bottom ?? 0;
    const row = document.activeElement?.closest(".issue-list .issue-row, .issue-list .group-head")
      ?? [...document.querySelectorAll(".issue-list .issue-row[data-issue]")].find((item) => item.getBoundingClientRect().top >= floor);
    hold.current = row ? { row, top: row.getBoundingClientRect().top, focus: document.activeElement } : undefined;
  };
  const barShown = selected.size > 0;
  useLayoutEffect(() => {
    const held = hold.current;
    if (!held || compact) return undefined;
    const settle = () => {
      const focus = document.activeElement;
      if (!held.row.isConnected || (focus !== held.focus && focus !== document.body)) return;
      const moved = held.row.getBoundingClientRect().top - held.top;
      if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: "instant" });
    };
    settle();
    const frame = requestAnimationFrame(settle);
    return () => { cancelAnimationFrame(frame); };
  }, [barShown, compact]);
  // A place noted for a change that did not show or hide the bar is forgotten.
  useEffect(() => { hold.current = undefined; });
  const select = (ids: string[], on: boolean) => {
    keepPlace();
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  };
  const types = useProjectTypes(project.id).data;
  // Rows are drawn once the names they are grouped and labelled by are known, so nothing is renamed or re-sorted after (R02-4).
  const visit = JSON.stringify([project.id, mode, route.sort, route.group, filter]);
  const { settled, missing } = useNamesSettled([project.id], visit);
  // The rows name milestones and would ask for them once they are drawn: a round trip more.
  useMilestonesOf([project.id]);
  // Grouped by status, each status group pages on its own and has its own "Show more" at its foot, so a long Backlog never
  // hides the In progress issues behind one Load more at the bottom of the page. Statuses no active type's workflow names
  // (an issue left on a retired workflow) share one more query; their last group has its "Show more" (P18-017).
  const byStatus = !backlogMode && grouping === "status";
  const scope = combine(combine({ kind: "project", id: project.id }, modeFilter[mode]), filter);
  const modeStatuses = byStatus && types ? [...new Map(types.filter((type) => type.active).flatMap((type) => type.statuses ?? [])
    .filter((status) => mode === "all" || status.category === "todo" || status.category === "active").map((status) => [status.id, status])).values()] : [];
  const buckets: { id: string; filter: IssueFilter }[] = modeStatuses.length === 0 ? [] : [
    ...modeStatuses.map((status) => ({ id: status.id, filter: { kind: "status" as const, value: status.id } })),
    { id: "other", filter: { kind: "and", children: chunks(modeStatuses.map((status) => status.id), MAX_VALUES)
      .map((ids) => ({ kind: "not", children: [{ kind: "or", children: ids.map((id) => ({ kind: "status", value: id })) }] })) } },
  ];
  // A group is one query of all its loaded pages, read one after another: a page starts where the one before it ends now, so
  // an issue that moves in or out of the group never falls between two pages.
  const [wanted] = useState(() => new Map<string, number>());
  const groupKey = (id: string) => key("issues", project.id, mode, route.sort ?? sort, filter, "status", id);
  // The trash and the import show no list, so none is read for them.
  const listing = !trash && !csv;
  const groupLists = useQueries({ queries: buckets.map((bucket) => ({
    queryKey: groupKey(bucket.id), enabled: listing,
    queryFn: ({ signal, client, queryKey }: { signal: AbortSignal; client: QueryClient; queryKey: QueryKey }) => {
      const drawn = client.getQueryData<IssuePage[]>(queryKey)?.length ?? 1;
      return readPages(() => Math.max(drawn, wanted.get(JSON.stringify(queryKey)) ?? 1), async (cursor) => data(await api.POST("/workspaces/{workspace}/issues/query", {
        params: { path: { workspace }, query: { limit: groupPage, childCounts: true, ...(cursor && { cursor }) } }, signal,
        body: { filter: combine(scope, bucket.filter), sort: sortBody },
      })));
    },
  })) });
  // Without the issue types there are no groups to ask for: the issues show as one list. When the types do come (a later try, a
  // refresh), that list stays until every group has its issues, so nothing is taken away for a loader (REV1-3).
  const grouped = types !== undefined && groupLists.every((group) => group.data);
  const [asOne, setAsOne] = useState(false);
  const typesMissing = settled && types === undefined;
  if (typesMissing && !asOne) setAsOne(true);
  if (asOne && grouped) setAsOne(false);
  const perStatus = byStatus && !typesMissing && (!asOne || grouped);
  const [growing, setGrowing] = useState<string[]>([]);
  const bucketState = buckets.map((bucket, at) => {
    const pages = groupLists[at]?.data ?? [];
    return { bucket, pages, total: pages[0]?.total, next: pages.at(-1)?.nextCursor, busy: growing.includes(bucket.id), refetch: groupLists[at]?.refetch };
  });
  const loadGroup = ({ bucket: { id }, pages, refetch }: typeof bucketState[number]) => {
    wanted.set(JSON.stringify(groupKey(id)), pages.length + 1);
    setGrowing((current) => [...current, id]);
    // A refetch already running reads the page too, since it looks up how many are wanted after each one.
    void refetch?.({ cancelRefetch: false }).finally(() => { setGrowing((current) => current.filter((item) => item !== id)); });
  };
  const issues = useInfiniteQuery({
    enabled: !perStatus && listing,
    queryKey: ranked ? key("backlog", project.id, route.epic ?? "") : key("issues", project.id, mode, route.sort ?? sort, filter),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => ranked
      ? data(await api.GET("/workspaces/{workspace}/projects/{project}/backlog", {
        params: { path: { workspace, project: project.id }, query: { limit: 100, ...(route.epic && { epic: route.epic }), ...(pageParam && { cursor: pageParam }) } }, signal,
      }))
      : data(await api.POST("/workspaces/{workspace}/issues/query", {
        params: { path: { workspace }, query: { limit: 50, childCounts: true, ...(pageParam && { cursor: pageParam }) } }, signal,
        body: { filter: combine(combine({ kind: "project", id: project.id }, modeFilter[mode]), filter), sort: sortBody },
      })),
  });
  const list = perStatus ? {
    ready: grouped,
    error: groupLists.find((group) => group.error)?.error ?? null,
    items: [...new Map(bucketState.flatMap((state) => state.pages.flatMap((page) => page.items)).map((issue) => [issue.id, issue])).values()],
    total: bucketState.reduce((sum, state) => sum + (state.total ?? 0), 0),
    more: bucketState.some((state) => state.next),
  } : {
    ready: issues.data !== undefined,
    error: issues.error,
    items: issues.data?.pages.flatMap((page) => page.items) ?? [],
    total: issues.data?.pages[0]?.total ?? 0,
    more: issues.hasNextPage,
  };
  const { items, total } = list;
  // Under the header: the skeleton until the list and its names are known, then the rows. A failure takes the skeleton's place.
  // Once drawn it stays: a status added to the workflow brings a group that has yet to load, which must not take the others away.
  const drawn = useOnce(list.ready && settled, visit);
  const waiting = !list.error && !drawn;
  // Rows that are there stay while another mode, sort, filter or grouping is read: the skeleton is for a list that shows nothing yet.
  const stands = useStands(drawn, list.error !== null);
  const retry = () => {
    for (const group of groupLists) if (group.isError) void group.refetch();
    if (issues.isError) void issues.refetch();
  };
  const clearFilters = () => { setChips([]); focusFilter(); };
  const retrying = groupLists.some((group) => group.isFetching) || issues.isFetching;
  // The page's own Load more: every page of an ungrouped or otherwise grouped list.
  const other = bucketState.find((state) => state.bucket.id === "other");
  const retired = (other?.pages ?? []).flatMap((page) => page.items).map((issue) => `${project.id}:${issue.status}`);
  const retiredNotes = Object.fromEntries(retired.map((group) => [group, "not in the current workflow"]));
  const groupMore = Object.fromEntries(bucketState.flatMap((state) => state.total === undefined ? [] : [[state.bucket.id === "other" ? retired.at(-1) ?? "" : `${project.id}:${state.bucket.id}`, {
    remaining: state.next ? Math.max(1, state.total - state.pages.reduce((sum, page) => sum + page.items.length, 0)) : 0,
    page: groupPage,
    busy: state.busy,
    load: () => { loadGroup(state); },
  }]]));
  // An issue a group's "+" adds is sorted past the loaded pages of a long list (oldest first): until "Load more" reaches it,
  // it shows at the end of its group, read afresh like any issue, while it still fits the mode and no filter is set (A14-1).
  const [added, setAdded] = useState<string[]>([]);
  const unloaded = list.more && !filter ? added.filter((id) => !items.some((issue) => issue.id === id)) : [];
  const extra = useQueries({ queries: unloaded.map((id) => ({
    queryKey: key("issue", id),
    queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: id } }, signal })),
  })) }).flatMap((query) => {
    const issue = query.data;
    const category = issue && workflowStatus(types, issue)?.category;
    return issue && issue.projectId === project.id && category && (mode === "all" || (mode === "backlog" ? category === "backlog" : category === "todo" || category === "active")) ? [issue] : [];
  });
  const listed = extra.length > 0 ? [...items, ...extra] : items;
  const chosen = listed.filter((issue) => selected.has(issue.id));
  // Issues that left the list (another mode or filter, a live change) leave the selection too: a bar for issues nobody can
  // see could neither change nor clear them (P07-003).
  if (list.ready && chosen.length < selected.size) setSelected(new Set(chosen.map((issue) => issue.id)));
  const fields = groupableFields([types]);
  const customFields = projectFields([types]);
  const sortFields = customFields.filter((field) => sortableKinds.has(field.definition.kind));
  const fieldSorts = sortFields.flatMap((field) => [[`field:${field.id}`, `${field.definition.name} (ascending)`], [`field:${field.id}:desc`, `${field.definition.name} (descending)`]]);
  const sortOptions = [...backlogMode ? [{ value: "", label: "Backlog order" }] : [], ...Object.entries(sortLabel).map(([value, label]) => ({ value, label })),
    ...fieldSorts.map(([value = "", label = ""]) => ({ value, label, group: "Custom fields" }))];
  const sortValue = backlogMode ? sorted ? route.sort ?? "" : "" : fieldSort ? route.sort ?? "" : sort;
  const pickSort = (value: string) => { show({ sort: backlogMode ? value || undefined : value === "created" ? undefined : value }); };
  const editable = may(project).edit;
  const groupGone = !backlogMode && grouping === "field" ? fieldGone([types], fieldId) : undefined;
  const taskStatuses = types?.find((type) => type.active && type.type.key === "task")?.statuses;
  // Empty status groups of the default type's workflow keep a "+" for every status of the mode while nothing is filtered out.
  const statuses = editable && !filter ? taskStatuses?.filter((status) => mode === "all" || status.category === "todo" || status.category === "active") : undefined;
  // Each status group's header counts its full total, from the first page of its own query; the Backlog mode's one group
  // shows the backlog's total.
  const counts = backlogMode ? { [`backlog:${project.id}`]: total } : Object.fromEntries([
    ...bucketState.flatMap((state) => state.total === undefined || state.bucket.id === "other" ? [] : [[`${project.id}:${state.bucket.id}`, state.total] as const]),
    // Retired statuses share one query, so each one's count is known once all of it has loaded.
    ...(other && !other.next ? [...new Set(retired)].map((group) => [group, retired.filter((item) => item === group).length] as const) : []),
  ]);
  const actions = useBacklogActions(project, items, undefined, list.more);
  const undoTrash = useUndoTrash();
  const backlog: BacklogRows = {
    status: taskStatuses?.find((status) => status.category === "backlog"),
    reorder: editable && ranked && !route.epic ? actions.reorder : undefined,
    move: editable ? actions.move : undefined,
    busy: actions.busy,
  };
  const reorderOff = editable && backlogMode && !backlog.reorder && (filter && sorted ? "Filtered and sorted: clear the filters and choose Backlog order to reorder."
    : filter ? "Filtered: clear the filters to reorder the backlog." : "Sorted: choose Backlog order to reorder the backlog.");
  const keys = new Map(items.map((issue) => [issue.id, issue.key]));
  // The tab names the page; the project name is the page heading (V12-10). Trash and Import CSV have their own heading.
  // `data-list` puts the header and the list in the table's page column from the first frame, whatever is under the header (lists.css).
  return <section aria-labelledby={trash ? "trash-title" : csv ? "import-title" : "tab-issues"} data-list="table" {...useStill(waiting && stands)}>
    {trash || csv ? <ProjectTabs project={project} current={trash ? "trash" : "csv"} /> : <ProjectHeader project={project} current="issues"
      tools={<>
        <ViewOptions>
          {/* A plain list of the fixed orders; with the project's custom fields added it grows past seven and becomes searchable,
              the fields apart (choice overload, chunking). */}
          <label className="field"><span>Sort</span>
            {sortOptions.length > 7
              ? <SearchSelect value={sortValue} onChange={pickSort} options={sortOptions} />
              : <select value={sortValue} onChange={(event) => { pickSort(event.target.value); }}>
                {sortOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>}
          </label>
          {!backlogMode && <GroupBy grouping={grouping} fieldId={fieldId} fields={fields}
            hiddenName={fieldGone([types], fieldId)} hiddenField={types && grouping === "field" && fieldId && !fields.some((field) => field.id === fieldId) ? fieldId : undefined}
            onChange={(next, field) => { show({ group: next === "status" ? undefined : next === "none" ? "none" : groupParam(next, field) }); }} />}
          <ColumnChoices legend="Display properties" fixed={["key", "title"]} columns={properties} onChange={(next) => { show({ columns: columnsParam(next, rowColumns, fieldColumns) }); }}
            fields={customFields} fieldColumns={fieldColumns} onFields={(ids) => { show({ columns: columnsParam(properties, rowColumns, ids) }); }}
            blocked={route.blocked !== "hide"} onBlocked={(on) => { show({ blocked: on ? undefined : "hide" }); }} />
          <ExportHint />
          {/* A list view of what the page shows now: mode, filter, Epic chip, sort, grouping and properties (V21-9). */}
          {/* Its own block, so the popover can keep it in view under the long list of properties (R02b-27). */}
          <div className="view-options-foot"><SaveAsView project={project.id} save={async (target) => data(await api.POST("/workspaces/{workspace}/views", {
            params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
            body: { ...target,
              query: { filter: combine(combine({ kind: "project", id: project.id }, modeFilter[mode]), filter), ...(!(backlogMode && !sorted) && { sort: sortBody }) },
              display: { layout: "list", grouping: backlogMode ? "status" : grouping, ...(grouping === "field" && !backlogMode && { groupFieldId: fieldId }),
                columns: columnsParam(properties, rowColumns) ? properties : [], ...(fieldColumns.length > 0 && { fieldColumns }) } },
          }))} /></div>
        </ViewOptions>
      </>}
      actions={editable && <button type="button" className="primary head-primary" {...tip("Create an issue", "C")} onClick={() => { setCreating(true); }}>New issue</button>}>
      <FilterBar chips={chips} onChange={setChips} base={{ kind: "project", id: project.id }} projects={[project.id]} epics={project.id}
        sort={route.sort ? { label: (sortKey ? sortLabel[sortKey] : fieldSorts.find(([value]) => value === route.sort)?.[1]) ?? "Custom field", clear: () => { show({ sort: undefined }); } } : undefined} />
      <Stays ready={!waiting || !stands}>{drawn && <span className="muted view-count">{/* Grouped by status, each group counts and loads its own; the page says how many there are (P07-013). */}
        {!perStatus && items.length < total ? `Showing ${String(items.length)} of ${String(total)} issues` : issueCount(total)}</span>}</Stays>
      <ModeSwitch mode={mode} />
    </ProjectHeader>}
    {csv ? editable ? <CsvImport project={project} /> : <><h2 id="import-title" className="visually-hidden">Import CSV</h2><ReadOnlyNote project={project} /></>
      : trash ? <><h2 id="trash-title" className="visually-hidden">Trash</h2>{editable ? <Trash project={project} /> : <p className="notice">Only people who can change issues in {project.name} see its trash and restore from it.{project.archivedAt && " An archived project has to be restored first."}</p>}</> : <>
      {/* The group heads are its h3. Not "Issues": the header's page name says that already (R10-2). */}
      <h2 className="visually-hidden">Issue list</h2>
      <ReadOnlyNote project={project} />
      <Stays ready={!waiting || !stands}>
      {reorderOff && <p className="muted view-note">{reorderOff}</p>}
      {groupGone && <p className="muted view-note">Not grouped: this page groups by {groupGone}.</p>}
      {/* Said for sighted readers too (R02b-11), where there is something to reorder and a mouse or keys to do it with (lists.css);
          the rows' titles are described by it. */}
      {backlog.reorder && !(drawn && listed.length === 0) && <p id="backlog-help" className="muted view-note">Drag a row to reorder the backlog, or press Alt+Up or Alt+Down on it.</p>}
      {drawn && <NamesMissing missing={missing} />}
      </Stays>
      {list.error && <LoadFailed what="The issues" error={list.error} onRetry={retry} busy={retrying} />}
      <Alert>{actions.error}</Alert>
      {waiting && (stands ? <Loading className="visually-hidden">Loading issues…</Loading> : <SkeletonRows label="Loading issues…" table grouped={backlogMode || grouping !== "none"} />)}
      {/* The bar goes with the rows it counts: over rows that stay it would count those that have come so far (Y3-C5). */}
      <Stays ready={!waiting || !stands}>
      {bulk && selected.size === 0 && <BulkSummary outcome={bulk} keys={keys} />}
      {selected.size > 0 && <BulkBar project={project} issues={chosen} hidden={list.ready ? chosen.filter((issue) => !shownIds.includes(issue.id)).length : 0}
        onAll={shownIds.some((id) => !selected.has(id)) ? () => { select(shownIds, true); } : undefined}
        outcome={bulk && <BulkSummary outcome={bulk} keys={keys} />}
        onDone={(outcome) => {
          const results = outcome?.result.results ?? [];
          const failed = results.filter((r) => r.outcome === "failed").map((r) => r.id);
          keepPlace();
          setSelected(new Set(failed));
          setBulk(failed.length > 0 ? outcome : undefined);
          if (!outcome) { focusAfter(() => rowLink(chosen.map((issue) => issue.id))); return; }
          // The bar keeps the outcome while something failed; else it is gone, so the result shows as a toast and focus goes to
          // a changed row, one in view if there is any (P07-004).
          if (failed.length > 0) { focusSoon("bulk-result"); return; }
          // A move to the trash takes no confirmation: Undo restores them, parents first (Tesler's law).
          const trashed = outcome.changes.join() === "Move to trash";
          const versions = new Map(chosen.map((issue) => [issue.id, issue]));
          announce(trashed ? `Moved ${issueCount(results.length)} to the trash.` : `Updated ${String(results.length)} of ${String(results.length)}. Applied: ${outcome.changes.join("; ")}.`,
            trashed ? { undo: () => {
              void undoTrash(results.map((r) => {
                const was = versions.get(r.id);
                return { id: r.id, key: r.issue?.key ?? keys.get(r.id) ?? "", parentId: r.issue?.parentId ?? was?.parentId, tag: versionTag(r.issue?.version ?? (was?.version ?? 0) + 1) };
              }));
            } } : undefined);
          focusAfter(() => rowLink(results.map((r) => r.id)));
        }} />}
      {/* One empty state for every mode and grouping (R02b-5); the empty groups of a status grouping stay under it, with their "+". */}
      {drawn && !list.error && listed.length === 0 && (filter
        ? <EmptyState icon="issues" title="No issues match these filters." action={<button type="button" className="secondary" onClick={clearFilters}>Clear filters</button>}>
          Change the filters, or clear them to see every issue.</EmptyState>
        : mode === "active" ? <EmptyState icon="issues" title="No active issues.">Issues in a To do or In progress status show here.</EmptyState>
        : mode === "backlog" ? <EmptyState icon="backlog" title="The backlog is empty.">New issues wait here until they are moved to the board.</EmptyState>
        : <EmptyState icon="issues" title="No issues yet." action={editable && <button type="button" className="secondary" onClick={() => { setCreating(true); }}>New issue</button>}>
          Issues are the tasks, bugs and stories this project tracks.</EmptyState>)}
      {drawn && (backlogMode || listed.length > 0 || (statuses && grouping === "status")) && <IssueRows layout="table" issues={listed} properties={properties} fieldColumns={fieldColumns}
        grouping={backlogMode ? "status" : grouping} groupFieldId={fieldId} selection={editable ? { selected, onSelect: select } : undefined} onShown={setShownIds} blocked={route.blocked !== "hide"}
        project={editable ? project : undefined} statuses={statuses} closed={["backlog", "done", "canceled"]} backlog={backlogMode ? backlog : undefined} counts={counts}
        more={perStatus ? groupMore : undefined} notes={retiredNotes} partial={list.more} onCreated={(issue) => { setAdded((current) => [...current, issue.id]); }} />}
      {!perStatus && drawn && <LoadMore query={issues} rows=".issue-rows .row-title > a" left={Math.min(ranked ? 100 : 50, Math.max(0, total - items.length))} />}
      </Stays>
      {creating && <CreateIssue project={project} onClose={() => { setCreating(false); }} />}
      {actions.choice}
    </>}
  </section>;
}
