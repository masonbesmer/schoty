import type { components } from "@schoty/sdk";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Fragment, useState, type ReactNode } from "react";
import { announce } from "../announce.tsx";
import { api, data, message, problemCode, versionTag } from "../api.ts";
import { Behind } from "../Conflict.tsx";
import { ask } from "../confirm.tsx";
import { useEdits } from "../edits.ts";
import { focusSoon } from "../focus.ts";
import { Alert, Form, FormError } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useProjectTypes, useScope, useViews, type Project } from "../issues.ts";
import { useLeaveGuard } from "../leave.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { may } from "../may.ts";
import { follow, href, useRoute } from "../route.ts";
import { ruleReasons } from "../rules.ts";
import { TableScroll } from "../Table.tsx";
import { bindingTicks, changedTypes, fieldCount, fieldMarks, marksAfter, mergeMarks, shownFields, tick, typeInput, typesText, withField, type Marks, type Ticks } from "./bindings.ts";
import { ownColumns, sharedStatuses } from "./boardColumns.ts";
import { ConfirmPassword, useAdminAction } from "./common.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { Marker } from "../ux/Marker.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { kindLabel, useConfigRefresh, useFields, useIssueTypes, useWorkflows } from "./Config.tsx";

type ProjectType = components["schemas"]["ProjectIssueType"];
type Definition = components["schemas"]["FieldDefinition"];

/** The version a save made, from its ETag; the server counts a project's versions up by one. */
const versionOf = (response: Response, before: number) => Number(/\d+/u.exec(response.headers.get("ETag") ?? "")?.[0] ?? before + 1);

/** What is stored now and its version, past every cache: for a save that met a newer version. */
async function readTypes(workspace: string, project: string) {
  const result = await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", { params: { path: { workspace, project } } });
  return { configs: data(result).items, version: versionOf(result.response, 0) };
}

/** The issue types of a project with their settings. */
export function useConfiguredTypes(project: Project) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    // The rows stay while the list for a new version loads, with what is ticked in them.
    queryKey: key("project-types", project.id, "admin", project.version), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", {
      params: { path: { workspace, project: project.id } }, signal,
    })).items,
  });
}

/** A link to another part of Settings, inside a sentence. */
function Setting({ section, children }: { section: string; children: ReactNode }) {
  const { workspace } = useScope();
  const to = { workspace, settings: section };
  return <a href={href(to)} onClick={(event) => { follow(event, to); }}>{children}</a>;
}

/**
 * What an editor opened under its row needs: whether it is open, and closing it, which asks first while something is not
 * saved. `button` is the id of the row's button, where focus goes back to.
 */
function useRowEditor(edits: { dirty: boolean; load: () => void }, name: string, button: string, opened = false) {
  const [open, setOpen] = useState(opened);
  const route = useRoute();
  const detail = `Your changes to ${name} are not saved.`;
  useLeaveGuard(edits.dirty, { title: "Leave without saving?", detail },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  const shut = () => { setOpen(false); focusSoon(button); };
  return {
    open, shut,
    close: () => {
      if (!edits.dirty) { shut(); return; }
      ask({ title: "Discard your changes?", detail, action: "Discard changes" }, () => { edits.load(); shut(); });
    },
    show: (first: string) => { setOpen(true); focusSoon(first); },
  };
}

type Tickable = { id: string; name: string; note?: string | undefined; use: string; require: string };

/**
 * The editor under a type's or a field's row: one line for each of `items`, a tick to use it and one to require it. `label`
 * names the group, `children` comes before the lines.
 */
function MarksForm({ id, label, legend, items, marks, onMark, name, action, editable, dirty, behind, onSave, onClose, children }: {
  id: string; label: string; legend: string; items: Tickable[]; marks: Marks; onMark: (column: keyof Marks, id: string, on: boolean) => void; name: string; dirty: boolean;
  action: ReturnType<typeof useAdminAction>; editable: boolean; behind: ReactNode; onSave: (() => void) | undefined; onClose: () => void; children?: ReactNode;
}) {
  // Escape itself would close the question it opens.
  return <Form id={id} className="row-editor" action={action} fieldset={false} submit={() => { onSave?.(); }}
    onKeyDown={(event) => { if (event.key === "Escape" && !action.busy) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    <fieldset disabled={action.busy || !editable} aria-label={label}>
      {children}
      {items.length > 0 && <div><p className="row-editor-legend">{legend}</p>
        <ul className="marks">{items.map((item, at) => <li key={item.id}>
          <label className="check"><input id={at === 0 ? `${id}-first` : undefined} type="checkbox" checked={marks.used.includes(item.id)} aria-label={item.use} onChange={(event) => { onMark("used", item.id, event.target.checked); }} />
            <span>{item.name}{item.note && <span className="muted"> ({item.note})</span>}</span></label>
          <label className="check muted"><input type="checkbox" checked={marks.required.includes(item.id)} aria-label={item.require} onChange={(event) => { onMark("required", item.id, event.target.checked); }} />
            Required</label>
        </li>)}</ul></div>}
      <FormError />
      {behind}
    </fieldset>
    {/* Cancel, then Save last at the end edge as in every dialog (Jakob's law); Save is filled while this editor is in use, and
        "Not saved" says that it holds changes (Von Restorff effect, Zeigarnik effect). */}
    <div className="actions form-actions">
      {dirty && editable && <Marker tone="unsaved">Not saved</Marker>}
      <button type="button" className="secondary" disabled={action.busy} onClick={onClose}>{editable ? "Cancel" : "Close"}<span className="visually-hidden"> {name}</span></button>
      {editable && <button type="submit" className="secondary edit-primary" disabled={action.busy || !onSave}>Save<span className="visually-hidden"> {name}</span></button>}
    </div>
    {action.dialog}
  </Form>;
}

/** A type of the project in one row: its workflow, how many fields it uses, and an editor under it for those. */
function TypeRow({ project, config, configs, version, opened }: { project: Project; config: ProjectType; configs: ProjectType[]; version: number; opened: boolean }) {
  const { workspace, role } = useScope();
  const admin = isWorkspaceAdmin(role);
  const { configure } = may(project);
  const fields = useFields(admin);
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const { key } = config.type;
  const name = config.type.settings.name;
  // Ticks are kept over refetches: saving another type, a field or a grant makes a new version of the project (P18-005). What
  // was ticked meanwhile, in the other table too, joins them.
  const edits = useEdits(version, bindingTicks(config), mergeMarks);
  const editor = useRowEditor(edits, name, `edit-type-${key}`, opened);
  const [bound, setBound] = useState(false);
  // A project manager may not list workspace fields (403): the form then offers the fields the project uses, and while the list
  // loads it shows and sends none, so a save never clears bindings it could not show (A07-1).
  const shown = shownFields(fields.data, !admin || fields.isError, config.fields,
    usedDefinitions(configs).filter((field) => field.definition.active || config.fields.some((item) => item.fieldId === field.id)));
  const put = (at: number, value: Ticks, stored: ProjectType) => api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}", {
    params: { path: { workspace, project: project.id, typeId: key }, header: { "If-Match": versionTag(at) } }, body: typeInput(value, shown, stored.fields),
  });
  // A newer version, often one's own save in another row, is put together with the ticks here and saved once more.
  const save = (from: number) => {
    if (!edits.dirty) { editor.shut(); return; }
    action.run(async () => {
      let at = from, { value } = edits, result = await put(at, value, config);
      if (result.response.status === 412) {
        const now = await readTypes(workspace, project.id);
        const stored = now.configs.find((item) => item.type.key === key);
        const both = stored && mergeMarks(edits.base, value, bindingTicks(stored));
        if (both) { at = now.version; value = both; result = await put(at, value, stored); }
      }
      if (result.response.status === 412) { await refresh(); edits.refused(from, `The ${name} settings`); return; }
      data(result);
      edits.saved(versionOf(result.response, at), value);
      editor.shut();
      announce(`${name} saved.`);
      await refresh();
    });
  };
  const panel = `type-${key}-editor`;
  return <Fragment>
    <tr className={edits.base.active ? undefined : "off"}>
      <td>{name}{!edits.base.active && <> <span className="chip-off">No new issues</span></>}</td>
      <td><TypeWorkflow project={project} config={config} onBound={() => { setBound(true); }} /></td>
      <td>{fieldCount(edits.base)}</td>
      <td><button type="button" id={`edit-type-${key}`} className="quiet" disabled={action.busy && editor.open} aria-expanded={editor.open} aria-controls={editor.open ? panel : undefined}
        onClick={() => { if (editor.open) editor.close(); else editor.show(`type-${key}-active`); }}>{configure ? "Edit" : "View"}<span className="visually-hidden"> {name}</span></button></td>
    </tr>
    {bound && <NewColumns project={project} type={key} name={name} onDone={() => { setBound(false); }} />}
    {editor.open && <tr className="detail-row"><td colSpan={4}>
      <MarksForm id={panel} label={`${name} settings`} name={name} action={action} editable={configure} dirty={edits.dirty} marks={edits.value}
        legend={`Fields that ${name} issues have`}
        items={(shown ?? []).map((field) => ({ id: field.id, name: field.definition.name, note: field.definition.active ? undefined : "inactive",
          use: `Use ${field.definition.name} on ${name}`, require: `Required: ${field.definition.name} on ${name}` }))}
        onMark={(column, id, on) => { edits.set((now) => tick(now, column, id, on)); }}
        behind={!action.busy && <Behind edits={edits} what={`The ${name} settings`} onOverwrite={() => { save(version); }} onLoad={edits.load} />}
        onSave={edits.behind ? undefined : () => { save(edits.version); }} onClose={editor.close}>
        <label className="check"><input id={`type-${key}-active`} type="checkbox" checked={edits.value.active} onChange={(event) => { edits.set((now) => ({ ...now, active: event.target.checked })); }} /> <span>{name} accepts new issues</span></label>
        {shown?.length === 0 && <p className="muted">{admin ? "The workspace has no custom fields yet." : "This project uses no custom fields. Workspace owners and admins add them."}</p>}
      </MarksForm>
    </td></tr>}
  </Fragment>;
}

/** The workflow of a type. Choosing another applies at once, as a role in a list of people does. */
function TypeWorkflow({ project, config, onBound }: { project: Project; config: ProjectType; onBound: () => void }) {
  const { workspace, role } = useScope();
  const admin = isWorkspaceAdmin(role);
  const workflows = useWorkflows(admin);
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const name = config.type.settings.name;
  if (!admin || !may(project).configure) {
    // The names of workflows are for owners and admins.
    const flow = workflows.data?.find((item) => item.id === config.workflow?.workflowId)?.name ?? "Published workflow";
    return config.workflow ? `${flow} (version ${String(config.workflow.version)})` : "Built-in default";
  }
  const current = config.workflow ? `${config.workflow.workflowId}:${String(config.workflow.version)}` : "";
  const flowName = (id: string) => workflows.data?.find((flow) => flow.id === id)?.name ?? "the workflow";
  /** Binds the type to `pick` ("id:version") with the project's version `at`; `undo` goes back to the binding before. */
  const bind = (pick: string, at: number, undo?: () => void) => {
    const [workflowId, version] = pick.split(":");
    if (!workflowId || !version) return;
    action.run(async () => {
      const result = await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}/workflow", {
        params: { path: { workspace, project: project.id, typeId: config.type.key }, header: { "If-Match": versionTag(at) } },
        body: { workflowId, version: Number(version) },
      });
      // A closed workflow takes the type only with issues in statuses the binder could put them in (ADR 0121).
      if (result.error?.code === "binding_status_unreachable") {
        const reasons = ruleReasons(result.error, { approvals: "a transition on the way there needs approvals, which this workflow has not given" });
        throw new Error(`${result.error.detail ?? result.error.title}${reasons ? ` Its rules stop you: ${reasons}.` : ""}`);
      }
      data(result);
      await refresh();
      onBound();
      announce(`${name} now follows ${flowName(workflowId)} (version ${version}).`, { undo });
    });
  };
  const options = [
    ...(!config.workflow ? [{ value: "", label: "Built-in default" }] : []),
    ...(config.workflow && !workflows.data?.some((flow) => `${flow.id}:${String(flow.latestVersion)}` === current)
      ? [{ value: current, label: `${flowName(config.workflow.workflowId)} (version ${String(config.workflow.version)})`, hint: "current binding" }] : []),
    ...(workflows.data ?? []).filter((flow) => flow.latestVersion > 0).map((flow) => ({ value: `${flow.id}:${String(flow.latestVersion)}`, label: `${flow.name} (version ${String(flow.latestVersion)})` })),
  ];
  // Applied on Enter or a click, never on an arrow key (BUG-10). Another binding can be set back, so the toast offers Undo; the
  // built-in default cannot be chosen again, so leaving it asks first, naming that (Tesler's law, cognitive bias).
  return <>
    <SearchSelect aria-label={`Workflow for ${name}`} value={current} disabled={action.busy || !workflows.data} options={options} recentKey={`recent:workflows:${workspace}`}
      onChange={(pick) => {
        const before = current;
        if (!before) {
          const chosen = flowName(pick.split(":")[0] ?? "");
          ask({ title: `Use ${chosen} for ${name}?`, object: `${name} in ${project.name}`, detail: `Its issues keep their statuses. ${name} can’t go back to the built-in default afterwards; you can choose another published workflow at any time.`,
            action: `Use ${chosen}`, tone: "primary" }, () => { bind(pick, project.version); });
          return;
        }
        bind(pick, project.version, () => { void readTypes(workspace, project.id).then((now) => { bind(before, now.version); }); });
      }} />
    <Alert>{action.error}</Alert>
    {action.dialog}
  </>;
}

/** A field of the workspace in one row: the project's types that use and require it, and an editor under it for those. */
function FieldRow({ project, field, configs, version }: { project: Project; field: Definition; configs: ProjectType[]; version: number }) {
  const { workspace } = useScope();
  const { configure } = may(project);
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const { id } = field;
  const { name, kind, active } = field.definition;
  const edits = useEdits(version, fieldMarks(configs, id), mergeMarks);
  const editor = useRowEditor(edits, name, `edit-use-${id}`);
  const types = configs.map((config) => ({ key: config.type.key, name: config.type.settings.name }));
  // One request a type, one after the other, since each makes a new version of the project. Asked for the password again, it goes
  // on where it stopped; refused half way, it says which types have it and keeps the ticks of the others.
  const save = (from: number) => {
    if (!edits.dirty) { editor.shut(); return; }
    const { base } = edits;
    let at = from, { value } = edits, left = changedTypes(configs, id, value), again = false;
    const done: ProjectType[] = [];
    const saved = () => marksAfter(base, value, done.map((config) => config.type.key));
    action.run(async () => {
      try {
        for (let config = left[0]; config; config = left[0]) {
          const result = await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}", {
            params: { path: { workspace, project: project.id, typeId: config.type.key }, header: { "If-Match": versionTag(at) } }, body: withField(config, id, value),
          });
          if (result.response.status === 412 && !again) {
            again = true;
            const now = await readTypes(workspace, project.id);
            const both = mergeMarks(saved(), value, fieldMarks(now.configs, id));
            if (both) { at = now.version; value = both; left = changedTypes(now.configs, id, value); continue; }
          }
          if (result.response.status === 412 && done.length === 0) { await refresh(); edits.refused(from, `The use of ${name}`); return; }
          data(result);
          at = versionOf(result.response, at);
          done.push(config);
          left.shift();
        }
      } catch (error) {
        if (done.length === 0 || error instanceof ConfirmPassword || problemCode(error) === "recent_auth_required") throw error;
        edits.saved(at, saved());
        edits.set(value);
        await refresh();
        const named = (list: ProjectType[]) => list.map((config) => config.type.settings.name).join(", ");
        throw new Error(`Saved for ${named(done)}, but not for ${named(left)}: ${message(error)}`, { cause: error });
      }
      edits.saved(at, value);
      editor.shut();
      announce(`${name} saved.`);
      await refresh();
    });
  };
  // An inactive field can be taken off a type but not put on one.
  const panel = `use-${id}-editor`;
  const used = typesText(types, edits.base.used);
  return <Fragment>
    <tr className={edits.base.used.length > 0 ? undefined : "off"}>
      <td>{name}{!active && <> <span className="chip-off">Inactive</span></>}</td>
      <td>{kindLabel(kind)}</td>
      <td>{used || "Not used"}</td>
      <td>{typesText(types, edits.base.required) || "None"}</td>
      {/* Read-only, the row says it all. */}
      <td>{configure && <button type="button" id={`edit-use-${id}`} className="quiet" disabled={action.busy && editor.open} aria-expanded={editor.open} aria-controls={editor.open ? panel : undefined}
        onClick={() => { if (editor.open) editor.close(); else editor.show(`${panel}-first`); }}>Edit<span className="visually-hidden"> {name}</span></button>}</td>
    </tr>
    {editor.open && <tr className="detail-row"><td colSpan={5}>
      <MarksForm id={panel} label={`Use of ${name}`} name={name} action={action} editable dirty={edits.dirty} marks={edits.value} legend={`Issue types that have ${name}`}
        items={types.filter((type) => active || edits.base.used.includes(type.key)).map((type) => ({ id: type.key, name: type.name, use: `Use ${name} on ${type.name}`, require: `Required: ${name} on ${type.name}` }))}
        onMark={(column, type, on) => { edits.set((now) => tick(now, column, type, on)); }}
        behind={!action.busy && <Behind edits={edits} what={`The use of ${name}`} onOverwrite={() => { save(version); }} onLoad={edits.load} />}
        onSave={edits.behind ? undefined : () => { save(edits.version); }} onClose={editor.close} />
    </td></tr>}
  </Fragment>;
}

/** The fields any of the types uses, each once: all that someone who may not list the workspace's can choose from. */
const usedDefinitions = (configs: ProjectType[]): Definition[] => [...new Map(configs.flatMap((config) => config.definitions).map((field) => [field.id, field])).values()];

/** A type of the workspace that the project has no settings for yet (A07-3). */
function UnusedType({ project, type, onAdded }: { project: Project; type: components["schemas"]["IssueTypeDefinition"]; onAdded: () => void }) {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const { name } = type.settings;
  return <tr className="off">
    <td>{name} <span className="chip-off">Not used here</span><Alert>{action.error}</Alert>{action.dialog}</td><td /><td />
    <td>{may(project).configure && <button type="button" className="secondary" disabled={action.busy} onClick={() => {
      action.run(async () => {
        data(await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}", {
          params: { path: { workspace, project: project.id, typeId: type.key }, header: { "If-Match": versionTag(project.version) } },
          body: { active: true, fields: [] },
        }));
        onAdded();
        announce(`${name} added to ${project.name}.`);
        await refresh();
        focusSoon(`type-${type.key}-active`);
      });
    }}>Add<span className="visually-hidden"> {name} to {project.name}</span></button>}</td>
  </tr>;
}

/**
 * After a type got another workflow: statuses that share a column of the project's board with another one, which looks the same
 * there and takes no cards of its own, and a way to give each its column (P18-014). A row of its own under the type's.
 */
function NewColumns({ project, type, name, onDone }: { project: Project; type: string; name: string; onDone: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const view = useViews().data?.find((item) => item.projectDefault && item.scopeId === project.id);
  const board = useQuery({
    queryKey: key("board", view?.id ?? "", "columns"), enabled: Boolean(view),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/views/{view}/columns", { params: { path: { workspace, view: view?.id ?? "" } }, signal })),
  });
  const statuses = useProjectTypes(project.id).data?.find((item) => item.type.key === type)?.statuses ?? [];
  const shared = board.data?.canEdit ? sharedStatuses(board.data.columns, project.id, type, statuses) : [];
  if (!view || !board.data || shared.length === 0) return null;
  const { columns, viewVersion } = board.data;
  const names = shared.map((status) => status.name).join(shared.length === 2 ? " and " : ", ");
  return <tr className="detail-row"><td colSpan={4}><div className="notice" role="status">
    <p>On the board of {project.name}, {name} issues in {names} stand in the column of another status, so you can’t move a card there.</p>
    <div className="actions">
      <button type="button" className="secondary" disabled={action.busy} onClick={() => {
        action.run(async () => {
          data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
            params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(viewVersion) } }, body: { columns: ownColumns(columns, project.id, type, shared) },
          }));
          await refresh();
          announce(`Added ${shared.length === 1 ? "a column" : "columns"} for ${names} to the board.`);
          onDone();
        });
      }}>Add {shared.length === 1 ? "a column" : "columns"} for {names}</button>
      <button type="button" className="quiet" onClick={onDone}>Leave the board as it is</button>
    </div>
    <Alert>{action.error}</Alert>{action.dialog}
  </div></td></tr>;
}

/**
 * Settings › Projects › Issue types and Fields (ADR 0197): what is set up in two tables, one row a type and one row a field. The
 * two show the same settings from both sides, and what changes them opens under the row.
 */
export function ProjectTypes({ project }: { project: Project }) {
  const { role, workspace } = useScope();
  const admin = isWorkspaceAdmin(role);
  const { configure } = may(project);
  const types = useConfiguredTypes(project);
  // Types added under Types and fields after the project was made have no project setting yet (A07-3).
  const all = useIssueTypes();
  // What the editors choose from. Without it the rows still show and keep what is set, so only this part says what is missing.
  const fields = useFields(admin), workflows = useWorkflows(admin);
  const missing = [all, fields, workflows].filter((query) => query.error);
  // The version the list was read at: while a newer one loads, the rows still show the old one's settings.
  const [version, setVersion] = useState(project.version);
  if (!types.isPlaceholderData && types.data && version !== project.version) setVersion(project.version);
  const [added, setAdded] = useState<string[]>([]);
  const configs = types.data ?? [];
  const configured = new Set(configs.map((config) => config.type.key));
  const unused = types.data ? (all.data ?? []).filter((type) => !configured.has(type.key)) : [];
  const listed = types.data && shownFields(fields.data, !admin || fields.isError, configs.flatMap((config) => config.fields), usedDefinitions(configs));
  return <>
    <section className="panel" aria-labelledby="types-title">
      <h3 id="types-title">Issue types</h3>
      <p className="instruction">The kinds of issues people create in {project.name}. {admin && configure && <><span id="workflow-hint">A workflow you choose applies at once.</span>{" "}</>}The built-in default lets issues
        move between any statuses; to restrict moves, use a published workflow whose open transitions are turned off in {admin ? <Setting section="workflows">Settings › Workflows</Setting> : "Settings › Workflows"}.
        {!admin && " Workspace owners and admins choose workflows."}</p>
      {types.error && <LoadFailed what="The issue types" error={types.error} busy={types.isFetching} onRetry={() => types.refetch()} />}
      {types.isPending && <PageLoading shape="table" rows={4}>Loading issue types…</PageLoading>}
      {types.data && missing[0] && <LoadFailed inline what="The types, fields and workflows to choose from" error={missing[0].error} busy={missing.some((query) => query.isFetching)}
        onRetry={() => Promise.all(missing.map((query) => query.refetch()))} />}
      {types.data && configs.length + unused.length === 0 && <EmptyState icon="issues" title="No issue types yet."
        action={admin ? <a className="button secondary" href={href({ workspace, settings: "fields" })} onClick={(event) => { follow(event, { workspace, settings: "fields" }); }}>Create a type</a> : undefined}>
        A type is a kind of issue, such as Bug or Task. {admin ? "Types are made for the whole workspace, then turned on here." : "Workspace owners and admins make them."}</EmptyState>}
      {configs.length + unused.length > 0 && <TableScroll label={`Issue types of ${project.name}`} actions cards><table className="issues setup">
        <thead><tr><th scope="col">Type</th><th scope="col">Workflow</th><th scope="col">Fields</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>
          {configs.map((config) => <TypeRow key={config.type.key} project={project} config={config} configs={configs} version={version} opened={added.includes(config.type.key)} />)}
          {unused.map((type) => <UnusedType key={type.key} project={project} type={type} onAdded={() => { setAdded((now) => [...now, type.key]); }} />)}
        </tbody>
      </table></TableScroll>}
    </section>
    {/* There from the start, so that the link to it does not join the others later. Without the types it has nothing to say. */}
    {(types.data ?? !types.error) && <section className="panel" aria-labelledby="project-fields-title">
      <h3 id="project-fields-title">Fields</h3>
      <p className="instruction">Which issue types of {project.name} have which custom fields. A required one must be filled in when an issue is created. {admin
        ? <>The fields themselves, their names and choices, are the workspace’s: see <Setting section="fields">Settings › Types and fields</Setting>.</>
        : "Workspace owners and admins make fields and add others to the project."}</p>
      {!listed && <PageLoading shape="table" rows={3}>Loading fields…</PageLoading>}
      {listed?.length === 0 && <EmptyState icon="settings" title={admin ? "No custom fields yet." : "This project uses no custom fields yet."}
        action={admin ? <a className="button secondary" href={href({ workspace, settings: "fields" })} onClick={(event) => { follow(event, { workspace, settings: "fields" }); }}>Create a field</a> : undefined}>
        A field adds a value of your own to issues, such as Points or Customer.</EmptyState>}
      {listed && listed.length > 0 && <TableScroll label={`Fields of ${project.name}`} actions cards><table className="issues setup">
        <thead><tr><th scope="col">Field</th><th scope="col" className="kind">Kind</th><th scope="col">Used on</th><th scope="col">Required on</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{listed.map((field) => <FieldRow key={field.id} project={project} field={field} configs={configs} version={version} />)}</tbody>
      </table></TableScroll>}
    </section>}
  </>;
}
