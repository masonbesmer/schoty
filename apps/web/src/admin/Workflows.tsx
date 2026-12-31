import { defaultStatusColor, NavIcon } from "@schoty/design-tokens";
import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { api, data, requestKey, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, CountInput, Form, FormError, val } from "../forms.tsx";
import { byCategory, isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { announce } from "../announce.tsx";
import { changedMeanwhile, useEdits } from "../edits.ts";
import { Picker } from "../Picker.tsx";
import { useKept } from "../keep.tsx";
import { callOff, follow, href, navigate, useRoute } from "../route.ts";
import { EmptyState } from "../EmptyState.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { ask } from "../confirm.tsx";
import { useLeaveGuard } from "../leave.ts";
import { draftProblems, newStatusId } from "./workflowDraft.ts";
import { Forbidden, roleLabel, SaveBar, useAdminAction } from "./common.tsx";
import { Marker } from "../ux/Marker.tsx";
import { Steps } from "../ux/Progress.tsx";
import { useFields, useIssueTypes, useWorkflows } from "./Config.tsx";
import { stillLoading, useFirstLoad } from "./firstLoad.ts";
import { counted, issueCount } from "../naming.ts";
import { Loading, PageLoading } from "../loading.tsx";
import { TableScroll } from "../Table.tsx";
import { LoadFailed } from "../LoadFailed.tsx";

type Workflow = components["schemas"]["Workflow"];
type Definition = components["schemas"]["WorkflowDefinition"];
type Status = components["schemas"]["WorkflowStatus"];
type Transition = components["schemas"]["WorkflowTransition"];
type Rule = components["schemas"]["WorkflowRule"];
type Role = NonNullable<Rule["role"]>;
type Preview = components["schemas"]["WorkflowPreview"];

const categories: { id: Status["category"]; label: string }[] = [
  { id: "backlog", label: "Backlog" }, { id: "todo", label: "To do" },
  { id: "active", label: "In progress" }, { id: "done", label: "Done" },
  { id: "canceled", label: "Canceled" },
];
const approverLabel: Record<string, string> = { contributor: "Contributors or managers", manager: "Managers" };
const ruleRoles: Role[] = ["owner", "admin", "manager", "contributor", "viewer", "guest"];

function starter(): Definition {
  const edge = (name: string, from: string, to: string): Transition => ({ id: crypto.randomUUID(), name, from, to });
  return {
    initialStatus: "backlog",
    statuses: categories.map((item) => ({ id: item.id, name: item.label, category: item.id, color: defaultStatusColor[item.id] })),
    transitions: [edge("Plan", "backlog", "todo"), edge("Start", "todo", "active"), edge("Complete", "active", "done"),
      edge("Cancel", "active", "canceled"), edge("Reopen", "done", "todo")],
  };
}

const noDraft: Definition = { initialStatus: "", statuses: [], transitions: [] };

/** A transition with a condition or validator: it guards only its own from→to pair (ADR 0097). */
function hasRules(def: Definition | undefined): boolean {
  return def?.transitions.some((edge) => edge.condition !== undefined || edge.validator !== undefined) ?? false;
}

/** Some status has no defined transition to some other status: the transitions restrict moves only while open transitions are off. */
function restricts(def: Definition | undefined): boolean {
  return def?.statuses.some((from) => def.statuses.some((to) => to.id !== from.id
    && !def.transitions.some((edge) => edge.from === from.id && edge.to === to.id))) ?? false;
}

/** Roles allowed by a condition, or undefined when the rule is not a plain role list. */
function conditionRoles(rule: Rule | undefined): Role[] | undefined {
  if (!rule) return [];
  if (rule.kind === "role" && rule.role) return [rule.role];
  if (rule.kind === "or" && rule.rules?.every((item) => item.kind === "role" && item.role)) return rule.rules.map((item) => item.role as Role);
  return undefined;
}

function rolesRule(roles: Role[]): Rule | undefined {
  if (roles.length === 0) return undefined;
  const rules = roles.map((role): Rule => ({ kind: "role", role }));
  return rules.length === 1 ? rules[0] : { kind: "or", rules };
}

type Approvers = NonNullable<Rule["role"]> & ("manager" | "contributor");
type Checks = { fields: string[]; children: boolean; blockers: boolean; ci: boolean; pr: Rule["prState"]; approvals: { count: number; role: Approvers } | undefined };

/** Validator checks, or undefined when the rule uses features this editor does not show. */
function validatorChecks(rule: Rule | undefined): Checks | undefined {
  const checks: Checks = { fields: [], children: false, blockers: false, ci: false, pr: undefined, approvals: undefined };
  if (!rule) return checks;
  const leaves = rule.kind === "and" ? rule.rules ?? [] : [rule];
  for (const leaf of leaves) {
    if (leaf.kind === "field-required" && leaf.fieldId) checks.fields.push(leaf.fieldId);
    else if (leaf.kind === "children-complete") checks.children = true;
    else if (leaf.kind === "no-open-blockers") checks.blockers = true;
    else if (leaf.kind === "git-ci-passing") checks.ci = true;
    else if (leaf.kind === "git-pull-request" && leaf.prState && !checks.pr) checks.pr = leaf.prState;
    else if (leaf.kind === "approvals" && leaf.count && !checks.approvals && (leaf.role ?? "contributor") in approverLabel) {
      checks.approvals = { count: leaf.count, role: leaf.role === "manager" ? "manager" : "contributor" };
    }
    else return undefined;
  }
  return checks;
}

function checksRule(checks: Checks): Rule | undefined {
  const rules: Rule[] = [...checks.fields.map((fieldId): Rule => ({ kind: "field-required", fieldId })),
    ...(checks.children ? [{ kind: "children-complete" } as Rule] : []), ...(checks.blockers ? [{ kind: "no-open-blockers" } as Rule] : []),
    ...(checks.pr ? [{ kind: "git-pull-request", prState: checks.pr } as Rule] : []), ...(checks.ci ? [{ kind: "git-ci-passing" } as Rule] : []),
    ...(checks.approvals ? [{ kind: "approvals", count: checks.approvals.count, role: checks.approvals.role } as Rule] : [])];
  if (rules.length === 0) return undefined;
  return rules.length === 1 ? rules[0] : { kind: "and", rules };
}

/** The ids of the fields a definition's rules read. */
function ruleFields(def: Definition): string[] {
  const ids = new Set<string>();
  const visit = (rule: Rule | undefined) => {
    if (!rule) return;
    if (rule.fieldId) ids.add(rule.fieldId);
    rule.rules?.forEach(visit);
  };
  def.transitions.forEach((edge) => { visit(edge.condition); visit(edge.validator); });
  return [...ids];
}

/** A transition's rules in words, for a published version (A07b-4); "" when it has none. */
function ruleText(edge: Transition, fieldName: (id: string) => string): string {
  const roles = conditionRoles(edge.condition);
  const checks = validatorChecks(edge.validator);
  const parts = [
    ...(roles === undefined ? ["a custom condition"] : roles.length > 0 ? [`only ${roles.map((role) => roleLabel[role] ?? role).join(" or ")}`] : []),
    ...(checks === undefined ? ["a custom validator"] : [
      ...checks.fields.map((id) => `${fieldName(id)} is filled in`),
      ...(checks.children ? ["sub-issues done or canceled"] : []), ...(checks.blockers ? ["no open blockers"] : []),
      ...(checks.pr ? [`a ${checks.pr} pull request`] : []), ...(checks.ci ? ["CI passes"] : []),
      ...(checks.approvals ? [`${String(checks.approvals.count)} approval${checks.approvals.count === 1 ? "" : "s"} from ${approverLabel[checks.approvals.role]?.toLowerCase() ?? ""}`] : []),
    ]),
  ];
  return parts.join("; ");
}

/** A published version, read-only, with a choice of earlier versions (ADR 0017, A07b-4). */
function PublishedVersion({ id, latest }: { id: string; latest: number }) {
  const { workspace } = useScope();
  const key = useKey();
  const fields = useFields();
  const [shown, setShown] = useState(latest);
  const version = useQuery({
    queryKey: key("admin", "workflow", id, "version", shown),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/workflows/{workflow}/versions", {
      params: { path: { workspace, workflow: id }, query: { afterVersion: shown - 1, limit: 1 } }, signal,
    })).items[0]?.definition,
  });
  const def = version.data;
  const statusName = (status: string) => def?.statuses.find((item) => item.id === status)?.name ?? status;
  const fieldName = (field: string) => fields.data?.find((item) => item.id === field)?.definition.name ?? "A field";
  return <section className="panel" aria-labelledby="version-title">
    <h3 id="version-title">Version {shown}{shown === latest ? " (in use)" : ""}</h3>
    {/* Versions only grow: a searchable list, the one in use first and tagged (choice overload). */}
    {latest > 1 && <label className="field"><span>Show version</span><SearchSelect value={String(shown)} onChange={(next) => { setShown(Number(next)); }} recommended={String(latest)}
      options={Array.from({ length: latest }, (_, index) => latest - index).map((number) => ({ value: String(number), label: `Version ${String(number)}`, ...(number === latest && { hint: "in use" }) }))} /></label>}
    {version.error && <LoadFailed inline what={`Version ${String(shown)}`} error={version.error} busy={version.isFetching} onRetry={() => version.refetch()} />}
    {!def ? !version.error && <Loading shape="table" rows={5}>Loading version…</Loading> : <>
      <TableScroll label="Statuses of this version"><table className="issues">
        <thead><tr><th scope="col">Status</th><th scope="col">Category</th></tr></thead>
        <tbody>{def.statuses.map((status) => <tr key={status.id}>
          <td>{status.name}{status.id === def.initialStatus && <span className="muted"> (new issues start here)</span>}</td>
          <td>{categories.find((item) => item.id === status.category)?.label ?? status.category}</td>
        </tr>)}</tbody>
      </table></TableScroll>
      <h4>Transitions</h4>
      {def.transitions.length === 0 ? <p className="muted">No transitions.</p> : <ul className="records">{def.transitions.map((edge) => {
        const rules = ruleText(edge, fieldName);
        return <li key={edge.id}><strong>{edge.name}</strong>: {statusName(edge.from)} → {statusName(edge.to)}{rules && <span className="muted"> · {rules}</span>}</li>;
      })}</ul>}
    </>}
  </section>;
}

/** Statuses as choices, under their category's name. */
const statusOptions = (statuses: Status[]) => statuses.map((status) => ({ value: status.id, label: status.name, group: categories.find((item) => item.id === status.category)?.label }));

function TransitionRow({ edge, statuses, onChange, onRemove }: {
  edge: Transition; statuses: Status[]; onChange: (edge: Transition) => void; onRemove: () => void;
}) {
  const fields = useFields();
  const fieldName = (field: string) => fields.data?.find((item) => item.id === field)?.definition.name ?? "A field";
  const roles = conditionRoles(edge.condition);
  const checks = validatorChecks(edge.validator);
  const set = (patch: Partial<Transition>) => { onChange({ ...edge, ...patch }); };
  const toggleRole = (role: Role, on: boolean) => {
    const next = on ? [...(roles ?? []), role] : (roles ?? []).filter((item) => item !== role);
    const condition = rolesRule(next);
    const changed: Transition = { ...edge };
    if (condition) changed.condition = condition; else delete changed.condition;
    onChange(changed);
  };
  const setChecks = (next: Checks) => {
    const validator = checksRule(next);
    const changed: Transition = { ...edge };
    if (validator) changed.validator = validator; else delete changed.validator;
    onChange(changed);
  };
  return <li className="transition">
    <div className="row">
      <label className="field"><span>Transition name</span><input value={edge.name} required maxLength={100} onChange={(event) => { set({ name: event.target.value }); }} /></label>
      {/* A workflow's statuses are data and can be many: searchable lists, grouped by category (choice overload, chunking). */}
      <label className="field"><span>From</span><SearchSelect aria-label={`From status for ${edge.name}`} value={edge.from} onChange={(from) => { set({ from }); }} options={statusOptions(statuses)} /></label>
      <label className="field"><span>To</span><SearchSelect aria-label={`To status for ${edge.name}`} value={edge.to} onChange={(to) => { set({ to }); }} options={statusOptions(statuses)} /></label>
    </div>
    <details className="folded">
      <summary><NavIcon name="expand" /><span>Rules for {edge.name || "this transition"}<span className="muted">: {ruleText(edge, fieldName) || "none"}</span></span></summary>
      {roles ? <fieldset className="checks"><legend>Who may use it</legend>
        <p className="hint">With none ticked, everyone who can edit the issue may.</p>
        {ruleRoles.map((role) => <label key={role} className="check"><input type="checkbox" checked={roles.includes(role)}
          onChange={(event) => { toggleRole(role, event.target.checked); }} /> {roleLabel[role]}</label>)}
      </fieldset> : <p className="muted">This transition has a custom condition. It is kept as is.</p>}
      {checks ? <fieldset className="checks"><legend>Before moving</legend>
        <label className="check"><input type="checkbox" checked={checks.children} onChange={(event) => { setChecks({ ...checks, children: event.target.checked }); }} /> Sub-issues must be done or canceled</label>
        <label className="check"><input type="checkbox" checked={checks.blockers} onChange={(event) => { setChecks({ ...checks, blockers: event.target.checked }); }} /> No open blockers</label>
        <label className="field"><span>Linked pull request</span><select value={checks.pr ?? ""} onChange={(event) => {
          setChecks({ ...checks, pr: event.target.value === "open" || event.target.value === "merged" ? event.target.value : undefined });
        }}>
          <option value="">Not required</option><option value="open">At least one open (drafts count)</option><option value="merged">At least one merged</option>
        </select></label>
        <label className="check"><input type="checkbox" checked={checks.ci} onChange={(event) => { setChecks({ ...checks, ci: event.target.checked }); }} /> CI passes on every linked pull request</label>
        <div className="row">
          <label className="field"><span>Approvals needed from others</span><CountInput min={0} max={10} value={checks.approvals?.count ?? 0} onCount={(count) => {
            setChecks({ ...checks, approvals: count > 0 ? { count, role: checks.approvals?.role ?? "contributor" } : undefined });
          }} /></label>
          {checks.approvals && <label className="field"><span>Approvers</span><select value={checks.approvals.role} onChange={(event) => {
            if (checks.approvals) setChecks({ ...checks, approvals: { ...checks.approvals, role: event.target.value === "manager" ? "manager" : "contributor" } });
          }}>{Object.entries(approverLabel).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>}
        </div>
        {/* One field that lists them, not a checkbox for every field of the workspace on every transition (P18-013). */}
        {(checks.fields.length > 0 || Boolean(fields.data?.some((field) => field.definition.active))) && <Picker label="Fields that must be filled in" selected={checks.fields} nameOf={fieldName}
          options={(fields.data ?? []).filter((field) => field.definition.active || checks.fields.includes(field.id)).map((field) => ({ id: field.id, label: field.definition.name }))}
          onChange={(ids) => { setChecks({ ...checks, fields: ids }); }} />}
      </fieldset> : <p className="muted">This transition has a custom validator. It is kept as is.</p>}
    </details>
    <button type="button" className="quiet danger" onClick={onRemove}>Remove transition<span className="visually-hidden"> {edge.name}</span></button>
  </li>;
}

/** `draft` is undefined once it was published or discarded elsewhere: the editor then stays with the changes nobody saved. */
function DraftEditor({ workflow, draft, publishing, onSaved, onDirty }: {
  workflow: Workflow; draft: Definition | undefined; publishing: boolean; onSaved: () => Promise<void>; onDirty: (dirty: boolean) => void;
}) {
  const { workspace } = useScope();
  const route = useRoute();
  const action = useAdminAction();
  // A refetch (another admin or tab saved) does not replace unsaved edits (A07-6): an untouched form takes the new draft, an
  // edited one says so. Open transitions raise the revision too, but leave the draft as it is, so the edits go on (REV3-2).
  // Without a draft there is no newer one to take in.
  const edits = useEdits(draft ? workflow.revision : 0, { name: workflow.name, def: draft ?? noDraft });
  const { dirty } = edits;
  const { name, def } = edits.value;
  const setName = (next: string) => { edits.set((now) => ({ ...now, name: next })); };
  const setDef = (next: Definition) => { edits.set((now) => ({ ...now, def: next })); };
  const [newStatus, setNewStatus] = useState("");
  useEffect(() => { onDirty(dirty); return () => { onDirty(false); }; }, [dirty, onDirty]);
  useLeaveGuard(dirty, { title: "Leave without saving the draft?", detail: "Your changes to this workflow draft are not saved." },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  const tag = versionTag(edits.version);
  const setStatus = (id: string, patch: Partial<Status>) => { setDef({ ...def, statuses: def.statuses.map((item) => item.id === id ? { ...item, ...patch } : item) }); };
  const removeStatus = (id: string) => {
    const statuses = def.statuses.filter((item) => item.id !== id);
    // The initial status moves to the first one left, so a row is always marked (A07-8).
    setDef({ ...def, statuses, initialStatus: def.initialStatus === id ? statuses[0]?.id ?? "" : def.initialStatus,
      transitions: def.transitions.filter((edge) => edge.from !== id && edge.to !== id) });
  };
  const statusId = newStatusId(newStatus, def.statuses.map((item) => item.id));
  return <Form action={action} fieldset={false} submit={() => {
    action.run(async () => {
      const problems = draftProblems(def);
      if (problems.length > 0) throw new Error(problems.join(" "));
      const result = await api.PUT("/workspaces/{workspace}/workflows/{workflow}/draft", {
        params: { path: { workspace, workflow: workflow.id }, header: { "If-Match": tag } }, body: { name: name.trim(), definition: def },
      });
      if (result.error?.code === "stale_version") {
        await onSaved();
        // Nothing typed, nothing lost: the newer draft is in the form by now (REV3-1).
        if (dirty) edits.refused(edits.version, "This workflow");
        return;
      }
      const saved = data(result);
      edits.saved(saved.revision, { name: saved.name, def: saved.draft ?? def });
      await onSaved();
      announce(`Draft of ${name.trim()} saved.`);
    });
  }}>
    <fieldset disabled={action.busy}>
      {!draft && <div className="notice error" role="alert">
        <p>This draft was published or discarded elsewhere while you were editing it{workflow.latestVersion > 0 && `; version ${String(workflow.latestVersion)} is in use`}. Your changes were not saved and are not part of it.
          They stay here so that you can copy them: discard them, then edit a new draft.</p>
        <button type="button" className="secondary" onClick={() => { ask({ title: "Discard your changes?", detail: "Your unsaved changes to this workflow are dropped.", action: "Discard changes" }, () => { edits.set(edits.base); }); }}>Discard my changes</button>
      </div>}
      {draft && edits.behind && <div className="notice" role="status">
        <p>This draft was saved elsewhere (revision {workflow.revision}) while you were editing it. Your changes are kept here, so that you can copy them, and are not saved: load the newer draft to go on from it.</p>
        <button type="button" className="secondary" onClick={() => { ask({ title: "Load the newer draft?", detail: "Your unsaved changes here are dropped.", action: "Load newer draft" }, edits.load); }}>Load newer draft</button>
      </div>}
      {draft && !edits.behind && edits.missed && <Alert>{changedMeanwhile("This workflow")}</Alert>}
      <div className="section-head"><h3 id="draft-title">Draft</h3>
        {draft && workflow.latestVersion > 0 && <button type="button" className="secondary danger" onClick={() => {
          ask({ title: `Discard the draft of ${workflow.name}?`, detail: `Everything changed in it since version ${String(workflow.latestVersion)} is lost. Version ${String(workflow.latestVersion)} stays in use, and so does the workflow’s name.`, action: "Discard draft" }, () => {
            action.run(async () => {
              const result = await api.DELETE("/workspaces/{workspace}/workflows/{workflow}/draft", { params: { path: { workspace, workflow: workflow.id }, header: { "If-Match": versionTag(workflow.revision) } } });
              if (result.response.status === 412) { await onSaved(); throw new Error("This draft was changed meanwhile, so it was not discarded. Look at it again first."); }
              data(result);
              edits.set(edits.base);
              await onSaved();
              announce("Draft discarded.");
              focusSoon("workflow-title");
            });
          });
        }}>Discard draft</button>}</div>
      <p className="hint">{workflow.latestVersion > 0 ? `Nothing here is in use until you publish it; version ${String(workflow.latestVersion)} is.` : "Nothing here is in use until you publish it."}</p>
      <label className="field"><span>Workflow name</span><input value={name} required maxLength={100} onChange={(event) => { setName(event.target.value); }} /></label>
      <h3>Statuses</h3>
      <TableScroll label="Draft statuses" actions cards><table className="issues">
        <thead><tr><th scope="col">Name</th><th scope="col">Category</th><th scope="col">Initial</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        {/* People see statuses by name and place; the ids the API and imports use are under "Technical details" (cognitive load). */}
        <tbody>{def.statuses.map((status, index) => <tr key={status.id}>
          <td><input aria-label={`Name of status ${String(index + 1)}`} value={status.name} required maxLength={100}
            onChange={(event) => { setStatus(status.id, { name: event.target.value }); }} /></td>
          <td><select aria-label={`Category of ${status.name}`} value={status.category}
            onChange={(event) => {
              const category = event.target.value as Status["category"];
              // A status still on its old category's default colour takes the new category's default.
              setStatus(status.id, status.color === defaultStatusColor[status.category] ? { category, color: defaultStatusColor[category] } : { category });
            }}>
            {categories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></td>
          <td><label className="check-target"><input type="radio" name="initial" aria-label={`Start new issues in ${status.name}`} checked={def.initialStatus === status.id}
            onChange={() => { setDef({ ...def, initialStatus: status.id }); }} /></label></td>
          <td>{def.statuses.length > 1 && <button type="button" className="quiet danger" onClick={() => { removeStatus(status.id); }}>Remove<span className="visually-hidden"> {status.name}</span></button>}</td>
        </tr>)}</tbody>
      </table></TableScroll>
      <details className="folded"><summary><NavIcon name="expand" />Technical details</summary>
        <p className="hint">The ids the API, imports and exports use for these statuses. An id is set when the status is added and never changes.</p>
        <dl className="facts status-ids">{def.statuses.map((status) => <Fragment key={status.id}><dt>{status.name || "Unnamed status"}</dt><dd><code>{status.id}</code></dd></Fragment>)}</dl>
      </details>
      <div className="inline-form">
        <label className="field"><span>New status</span><input value={newStatus} maxLength={100} onChange={(event) => { setNewStatus(event.target.value); }} /></label>
        <button type="button" className="secondary" disabled={!statusId} onClick={() => {
          setDef({ ...def, statuses: [...def.statuses, { id: statusId, name: newStatus.trim(), category: "active", color: defaultStatusColor.active }] });
          setNewStatus("");
        }}>Add status</button>
      </div>
      <h3>Transitions</h3>
      <ul className="records">{def.transitions.map((edge) => <TransitionRow key={edge.id} edge={edge} statuses={byCategory(def.statuses)}
        onChange={(next) => { setDef({ ...def, transitions: def.transitions.map((item) => item.id === edge.id ? next : item) }); }}
        onRemove={() => { setDef({ ...def, transitions: def.transitions.filter((item) => item.id !== edge.id) }); }} />)}</ul>
      <button type="button" className="secondary" onClick={() => {
        const first = def.statuses[0]?.id ?? "";
        setDef({ ...def, transitions: [...def.transitions, { id: crypto.randomUUID(), name: "New transition", from: first, to: def.statuses[1]?.id ?? first }] });
      }}>Add transition</button>
      <FormError />
      {/* One filled button: publishing, once its preview is open. While the draft holds changes the bar stays in reach and says so. */}
      <SaveBar dirty={dirty && !edits.behind}><button type="submit" className={publishing ? "secondary" : undefined} disabled={!draft || edits.behind}>Save draft</button></SaveBar>
    </fieldset>
    {action.dialog}
  </Form>;
}

function Publication({ workflow, statuses, live, dirty, onPreview, onPublished }: {
  workflow: Workflow; statuses: Status[]; live: Status[]; dirty: boolean; onPreview: (open: boolean) => void; onPublished: (published: Workflow) => void;
}) {
  const { workspace, projects } = useScope();
  const fields = useFields();
  const types = useIssueTypes();
  const fieldNames = (ids: string[]) => ids.map((id) => fields.data?.find((item) => item.id === id)?.definition.name ?? "an unknown field").join(", ");
  // A removed status is not in the draft any more; the live version names it.
  const nameOf = (status: string) => live.find((item) => item.id === status)?.name ?? status;
  const action = useAdminAction();
  const client = useQueryClient();
  const { user } = useScope();
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [disabled, setDisabled] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  // A changed choice keeps the table so the next one can be made; Publish waits for one refresh (A07-9).
  const [stale, setStale] = useState(false);
  const open = preview !== undefined;
  useEffect(() => { onPreview(open); return () => { onPreview(false); }; }, [open, onPreview]);
  const tag = versionTag(workflow.revision);
  const body = () => ({
    mappings: Object.entries(mappings).filter(([, to]) => to).map(([from, to]) => ({ from, to })),
    ...(disabled.length > 0 && { disableBoardMappings: disabled }),
  });
  const run = () => {
    action.run(async () => {
      setPreview(data(await api.POST("/workspaces/{workspace}/workflows/{workflow}/preview", { params: { path: { workspace, workflow: workflow.id }, header: { "If-Match": tag } }, body: body() })));
      setStale(false);
    });
  };
  const blocked = preview && (preview.missingMappings.length > 0 || preview.missingBoardMappings.length > 0 || preview.incompatibleBindings.length > 0);
  return <section className="panel" aria-labelledby="publish-title">
    {action.dialog}
    <h3 id="publish-title">Preview and publish</h3>
    {/* Draft, preview, publish: where the workflow is on the way to being in use (goal-gradient effect, uniform connectedness). */}
    <Steps label="Publishing this workflow" steps={["Save the draft", "Preview the changes", "Publish"]} current={dirty ? 0 : preview ? 2 : 1} />
    <p className="instruction">Publishing applies the draft to every project that uses this workflow, moves issues out of removed statuses, and updates board columns, all at once.</p>
    {/* The saved draft is what gets published, and publishing ends it (as in Automations). */}
    {dirty && <p className="muted" role="status"><Marker tone="unsaved">Not saved</Marker> Save the draft first; previewing and publishing use the saved draft.</p>}
    <button className="secondary" disabled={action.busy || dirty} onClick={run}>{preview ? "Refresh preview" : "Preview changes"}</button>
    {preview && <div className="preview" role="region" aria-label="Publication preview">
      <p>Used by {counted(preview.bindingCount, "project issue type")} and {issueCount(preview.issueCount)}.</p>
      {preview.removedStatuses.length > 0 && <TableScroll label="Statuses being removed" cards><table className="issues">
        <thead><tr><th scope="col">Removed status</th><th scope="col">Issues</th><th scope="col">Board mappings</th><th scope="col">Move issues to</th><th scope="col">On boards</th></tr></thead>
        <tbody>{preview.removedStatuses.map((removed) => {
          const boards = preview.boardMappings.find((item) => item.status === removed.status)?.count ?? 0;
          return <tr key={removed.status}>
            <td>{nameOf(removed.status)}</td><td>{removed.count}</td><td>{boards}</td>
            <td><SearchSelect aria-label={`Move issues from ${nameOf(removed.status)} to`} value={mappings[removed.status] ?? ""}
              placeholder={removed.count > 0 || boards > 0 ? "Choose a status" : "No mapping needed"}
              onChange={(to) => { setMappings({ ...mappings, [removed.status]: to }); setStale(true); }}
              options={statusOptions(byCategory(statuses))} /></td>
            <td>{boards > 0 && <label className="check"><input type="checkbox" checked={disabled.includes(removed.status)} onChange={(event) => {
              setDisabled(event.target.checked ? [...disabled, removed.status] : disabled.filter((item) => item !== removed.status));
              setStale(true);
            }} /> Remove from boards</label>}</td>
          </tr>;
        })}</tbody>
      </table></TableScroll>}
      {/* What is left to do before publishing, not an error: this is how a preview with removed statuses starts (P18-011). */}
      {preview.missingMappings.length > 0 && <p className="notice">Choose where issues in {preview.missingMappings.map(nameOf).join(", ")} should go.</p>}
      {preview.missingBoardMappings.length > 0 && <p className="notice">Boards show {preview.missingBoardMappings.map(nameOf).join(", ")}. Choose a status to move issues to, or remove {preview.missingBoardMappings.length === 1 ? "it" : "them"} from boards.</p>}
      {/* A07b-3: name the project types and the fields, which the preview returns. */}
      {preview.incompatibleBindings.length > 0 && workflow.draft && <div className="notice error">
        <p>{preview.incompatibleBindings.length === 1 ? "This project type doesn’t" : `These ${String(preview.incompatibleBindings.length)} project types don’t`} use
          every field these rules read ({fieldNames(ruleFields(workflow.draft))}):</p>
        <ul>{preview.incompatibleBindings.map((binding) => <li key={`${binding.projectId}:${binding.type}`}>
          {projects.find((item) => item.id === binding.projectId)?.name ?? "A project you can’t see"}, type {types.data?.find((item) => item.key === binding.type)?.settings.name ?? binding.type}</li>)}</ul>
        <p>Use the fields on these types in <ProjectsLink />, or change the rules.</p>
      </div>}
      {preview.changedRequiredFields.length > 0 && <p className="muted">Required-field rules change for {fieldNames(preview.changedRequiredFields)}.</p>}
      {stale && <p className="muted" role="status">Your choices changed. Refresh the preview to check them before publishing.</p>}
      <button className={dirty ? "secondary" : undefined} disabled={action.busy || dirty || blocked || stale} onClick={() => {
        action.run(async () => {
          const published = data(await api.POST("/workspaces/{workspace}/workflows/{workflow}/publish", {
            params: { path: { workspace, workflow: workflow.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } },
            body: { ...body(), previewToken: preview.previewToken },
          }));
          setPreview(undefined);
          onPublished(published);
          await client.invalidateQueries({ queryKey: ["schoty", user, workspace] });
          // The draft and this button are gone: the page goes on from the workflow's name (R07b-1).
          announce(`Version ${String(published.latestVersion)} of ${published.name} published.`);
          focusSoon("workflow-title");
        });
      }}>Publish version {workflow.latestVersion + 1}</button>
    </div>}
    <Alert>{action.error}</Alert>
  </section>;
}

function useWorkflow(id: string | undefined, enabled: boolean) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "workflow", id ?? ""),
    enabled: enabled && Boolean(id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/workflows/{workflow}", { params: { path: { workspace, workflow: id ?? "" } }, signal })),
  });
}

/** `shown`: it stands under the list; until then it is only read, unseen. `onReady` says that all of it, or why there is none, can be drawn. */
function WorkflowDetail({ id, shown, onReady }: { id: string; shown: boolean; onReady: () => void }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAdminAction();
  const [closedByPublication, setClosedByPublication] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const onDirty = useCallback((now: boolean) => { setDirty(now); }, []);
  const workflow = useWorkflow(id, true);
  const latest = workflow.data?.latestVersion ?? 0;
  const published = useQuery({
    queryKey: key("admin", "workflow", id, "version", latest),
    enabled: latest > 0,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/workflows/{workflow}/versions", {
      params: { path: { workspace, workflow: id }, query: { afterVersion: latest - 1, limit: 1 } }, signal,
    })).items[0]?.definition,
  });
  const refresh = () => client.invalidateQueries({ queryKey: key("admin") });
  const current = workflow.data;
  // The version in use and the fields decide which notes and rules stand above and inside the draft: all of it comes at once.
  const waits = useFirstLoad(workflow, published, useFields());
  // A failed refetch keeps what is on screen, and what is typed in it.
  const failed = workflow.error && <LoadFailed what="This workflow" error={workflow.error} busy={workflow.isFetching} onRetry={() => workflow.refetch()} />;
  const ready = useEffectEvent(onReady);
  const answered = current ? !waits : Boolean(failed);
  useLayoutEffect(() => { if (answered) ready(); }, [answered]);
  if (!shown) return null;
  if (!current || waits) return failed ?? <PageLoading held shape="form" rows={6}>Loading workflow…</PageLoading>;
  const publishedRules = hasRules(published.data);
  /**
   * The switch works in every project at once, and can be thrown back: it changes at once, and the toast says where it applies
   * and offers Undo (Tesler's law, Flow) instead of a question first.
   */
  const toggleOpen = (openTransitions: boolean) => {
    const set = (on: boolean, revision: number, undo?: () => void) => {
      setClosedByPublication(false);
      action.run(async () => {
        // Taken in at once: a draft saved before the refetch is not refused for this change.
        const saved = data(await api.PUT("/workspaces/{workspace}/workflows/{workflow}/settings", {
          params: { path: { workspace, workflow: current.id }, header: { "If-Match": versionTag(revision) } }, body: { openTransitions: on },
        }));
        client.setQueryData(key("admin", "workflow", current.id), saved);
        await refresh();
        const uses = (await Promise.all(projects.map(async (project) => {
          const types = data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", { params: { path: { workspace, project: project.id } } })).items;
          return { project: project.name, types: types.filter((type) => type.workflow?.workflowId === current.id).map((type) => type.type.settings.name) };
        }))).filter((use) => use.types.length > 0);
        const where = uses.length > 0 ? ` This applies now to ${uses.map((use) => `${use.types.join(", ")} in ${use.project}`).join("; ")}.` : "";
        announce(`Open transitions are ${on ? "on: issues can move between any statuses" : "off: issues move only along the transitions"}.${where}`, { undo });
      });
    };
    set(openTransitions, current.revision, () => {
      void api.GET("/workspaces/{workspace}/workflows/{workflow}", { params: { path: { workspace, workflow: current.id } } })
        .then((result) => { set(!openTransitions, data(result).revision); });
    });
  };
  return <section aria-labelledby="workflow-title">
    {action.dialog}
    <h2 id="workflow-title">{current.name}</h2>
    {failed}
    <p className="muted">Published version {current.latestVersion || "none"} · draft revision {current.revision}</p>
    {/* ADR 0093: applies at once to every project and type bound to any version, so it stands apart from the draft (P18-012). */}
    <section className="live-settings" aria-labelledby="live-title">
    <h3 id="live-title">Applies at once</h3>
    <label className="check"><input type="checkbox" checked={current.openTransitions} disabled={action.busy} onChange={(event) => { toggleOpen(event.target.checked); }} /> Open transitions: issues can move from any status to any other status. Where a transition below joins two statuses, its rules still apply.</label>
    {closedByPublication && <p className="notice" role="status">Open transitions were turned off: this version’s transitions have
      rules, and a rule guards only its own from→to move. Turn them on again if issues may still move between any statuses.</p>}
    {current.openTransitions && publishedRules && <p className="notice" role="note">
      This workflow has rules and open transitions. A rule guards only its own from→to move: an issue can still reach the
      same status from another status, or through another status, without meeting it. Turn open transitions off to make the rules hold.
    </p>}
    {/* A13-1: migration 00064 opened rule-free workflows, and 00067 closed only those with rules (ADR 0097). */}
    {current.openTransitions && !publishedRules && restricts(published.data) && <p className="notice" role="note">
      Open transitions are on, so issues can also move between statuses that no transition below joins. Turn open transitions
      off if issues may only move along these transitions.
    </p>}
    {current.openTransitions && !publishedRules && hasRules(current.draft) && <p className="muted">
      This draft adds rules. Publishing it turns open transitions off, since a rule guards only its own from→to move; you can turn them on again afterwards.
    </p>}
    </section>
    {(current.draft ?? dirty) && <DraftEditor key={current.id} workflow={current} draft={current.draft} publishing={previewing && !dirty} onSaved={refresh} onDirty={onDirty} />}
    {current.draft
      ? <Publication key={`p${String(current.revision)}`} workflow={current} statuses={current.draft.statuses} live={published.data?.statuses ?? []} dirty={dirty} onPreview={setPreviewing}
        onPublished={(published) => { setClosedByPublication(current.openTransitions && !published.openTransitions); }} />
      : !dirty && <button disabled={action.busy} onClick={() => {
        action.run(async () => {
          data(await api.POST("/workspaces/{workspace}/workflows/{workflow}/draft", {
            params: { path: { workspace, workflow: current.id }, header: { "If-Match": versionTag(current.revision), "Idempotency-Key": requestKey() } }, body: {},
          }));
          await refresh();
        });
      }}>Edit a new draft</button>}
    {current.latestVersion > 0 && (current.draft
      ? <details className="compare-version folded"><summary><NavIcon name="expand" />Compare with version {current.latestVersion}, which is in use</summary><PublishedVersion key={current.latestVersion} id={current.id} latest={current.latestVersion} /></details>
      : <PublishedVersion key={current.latestVersion} id={current.id} latest={current.latestVersion} />)}
    <Alert>{action.error}</Alert>
  </section>;
}

export function Workflows() {
  const { workspace, role } = useScope();
  const route = useRoute();
  const workflows = useWorkflows(isWorkspaceAdmin(role));
  const client = useQueryClient();
  const key = useKey();
  const action = useAdminAction();
  // Asked for along with the list, though shown under it: the open workflow comes once nothing above it moves any more (ADR 0185).
  useWorkflow(route.item, isWorkspaceAdmin(role));
  // The one that is open stays until the next can be drawn, or for HOLD_MS (ADR 0188 §3).
  const { shown: item, opening, show } = useKept(route.item, route.item ?? "none", { hold: () => route.item !== undefined && workflows.data !== undefined, callOff: (id) => callOff({ ...route, item: id }) });
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  return <>
    <section className="panel" aria-labelledby="workflows-title">
      {/* One thing to finish at a time, and the way to a new one at the heading's end, as in Settings › Projects (R07b-9, REV2-13). */}
      <div className="section-head"><h2 id="workflows-title">Workflows</h2>
        {workflows.data && item && <button type="button" className="secondary with-icon"
          onClick={() => { navigate({ workspace, settings: "workflows" }); focusSoon("new-workflow-name"); }}><NavIcon name="plus" />New workflow</button>}</div>
      <p className="instruction">Issue types without a workflow of their own use the built-in workflow (Backlog, To do, In progress, Done,
        Canceled), where issues can move between any statuses; it cannot be restricted. To restrict moves, create and publish a
        workflow here, choose it for each issue type in <ProjectsLink />, and turn off its open transitions.</p>
      {workflows.error && <LoadFailed what="The workflows" error={workflows.error} busy={workflows.isFetching} onRetry={() => workflows.refetch()} />}
      {workflows.isPending && <PageLoading shape="list" rows={2}>Loading workflows…</PageLoading>}
      {workflows.data?.length === 0 && <EmptyState icon="boards" title="No workflows yet.">A workflow is a set of statuses and the moves between them. Name one below; it starts with the usual five statuses.</EmptyState>}
      {/* Things to open are links (Jakob's law): a new tab works, and the open one is marked as the current page. */}
      {workflows.data && workflows.data.length > 0 && <nav className="chips" aria-label="Workflows">{workflows.data.map((flow) => {
        const to = { workspace, settings: "workflows", item: flow.id };
        return <a key={flow.id} className="button secondary" href={href(to)} aria-current={flow.id === route.item ? "page" : undefined}
          onClick={(event) => { follow(event, to); }}>{flow.name}</a>;
      })}</nav>}
      {/* Hidden, not gone: what was typed in it is still there afterwards (REV1-4). */}
      {workflows.data && <Form hidden={Boolean(item)} className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
        action.run(async () => {
          const flow = data(await api.POST("/workspaces/{workspace}/workflows", {
            params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { name: val(fields, "name").trim(), definition: starter() },
          }));
          form.reset();
          await client.invalidateQueries({ queryKey: key("admin") });
          navigate({ workspace, settings: "workflows", item: flow.id });
          focusSoon("workflow-title");
        });
      }}>
        <label className="field"><span>New workflow name</span><input id="new-workflow-name" name="name" required maxLength={100} /></label>
        <FormError />
        <button type="submit" disabled={action.busy}>Create workflow</button>
      </Form>}
      <Alert>{action.error}</Alert>
      {action.dialog}
    </section>
    {!stillLoading([workflows]) && [item, opening].map((id) => id && <WorkflowDetail key={id} id={id} shown={id === item} onReady={() => { if (id === opening) show(); }} />)}
  </>;
}

/** The plain-text pointer to Settings › Projects as a link (IA-02). */
function ProjectsLink() {
  const { workspace } = useScope();
  return <a href={href({ workspace, settings: "projects" })}
    onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "projects" }); }}>Settings › Projects</a>;
}
