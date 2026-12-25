import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, data, pages, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, fieldError, Form, FormError, val } from "../forms.tsx";
import { announce } from "../announce.tsx";
import { ask } from "../confirm.tsx";
import { useLeaveGuard } from "../leave.ts";
import { follow, href, useRoute } from "../route.ts";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { fromZonedInput, toZonedInput } from "../time.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { TableScroll } from "../Table.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { DownIcon, UpIcon } from "../icons/settings.tsx";
import { cut } from "../tooltip.ts";
import { changeSummary, offWarnings } from "./fieldChange.ts";
import { fieldFacts } from "./fieldFacts.ts";
import { useFirstLoad } from "./firstLoad.ts";

type Field = components["schemas"]["FieldDefinition"];
type FieldInput = components["schemas"]["FieldDefinitionInput"];
type FieldKind = components["schemas"]["FieldKind"];
type Preview = components["schemas"]["FieldMigrationPreview"];

export const fieldKinds: { kind: FieldKind; label: string }[] = [
  { kind: "short-text", label: "Short text" }, { kind: "long-text", label: "Long text" }, { kind: "url", label: "Link" },
  { kind: "integer", label: "Whole number" }, { kind: "decimal", label: "Decimal" }, { kind: "boolean", label: "Yes/no" },
  { kind: "date", label: "Date" }, { kind: "datetime", label: "Date and time" },
  { kind: "single-select", label: "Single choice" }, { kind: "multi-select", label: "Multiple choice" },
  { kind: "user", label: "Person" }, { kind: "multi-user", label: "People" },
];
export const kindLabel = (kind: FieldKind) => fieldKinds.find((item) => item.kind === kind)?.label ?? kind;
const isSelect = (kind: FieldKind) => kind === "single-select" || kind === "multi-select";

/** Workspace field definitions; only owners and admins may list them, so others pass `enabled: false`. */
export function useFields(enabled = true) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "fields"),
    enabled,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/fields", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

export function useWorkflows(enabled = true) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "workflows"),
    enabled,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/workflows", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

/** The issue types of the workspace, used in a project or not. */
export function useIssueTypes() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "issue-types"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issue-types", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

/** Refreshes admin data and every workspace query, since types, fields and workflows change boards and lists. */
export function useConfigRefresh() {
  const client = useQueryClient();
  const { user, workspace } = useScope();
  return () => client.invalidateQueries({ queryKey: ["schoty", user, workspace] });
}

function IssueTypes() {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const types = useIssueTypes();
  return <section className="panel" aria-labelledby="types-admin">
    {action.dialog}
    <h2 id="types-admin">Issue types</h2>
    <p className="instruction">The kinds of issues the workspace has. Which of them a project uses, and with which workflow and fields, is set in <ProjectsLink />.</p>
    {types.error && <LoadFailed what="The issue types" error={types.error} busy={types.isFetching} onRetry={() => types.refetch()} />}
    {types.isPending && <PageLoading>Loading issue types…</PageLoading>}
    {types.data && <>
    {types.data.length === 0 && <p className="muted">No issue types yet.</p>}
    {types.data.length > 0 && <TableScroll label="Issue type list" actions cards><table className="issues setup">
      <thead><tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{[...types.data].sort((a, b) => a.settings.name.localeCompare(b.settings.name)).map((type) => <TypeRow key={type.key} type={type} />)}</tbody>
    </table></TableScroll>}
    <Form className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
      action.run(async () => {
        const name = val(fields, "name").trim();
        const typeKey = val(fields, "key");
        data(await api.POST("/workspaces/{workspace}/issue-types", { params: { path: { workspace } }, body: { key: typeKey, settings: { name, icon: typeKey } } }));
        form.reset();
        await refresh();
        announce(`${name} created. Turn it on per project in Settings › Projects.`);
      });
    }}>
      <label className="field"><span>New type name</span><input name="name" required maxLength={100} /></label>
      <label className="field"><span>Key (permanent)</span><input name="key" required pattern="[a-z][a-z0-9\-]{0,39}" title="Lowercase letters, digits and hyphens" /></label>
      <FormError />
      <button type="submit" className="secondary" disabled={action.busy}>Create type</button>
    </Form>
    </>}
    <Alert>{action.error}</Alert>
  </section>;
}

/** Where projects choose their types and fields. */
function ProjectsLink() {
  const { workspace } = useScope();
  const to = { workspace, settings: "projects" };
  return <a href={href(to)} onClick={(event) => { follow(event, to); }}>Settings › Projects</a>;
}

/** One issue type: its name, the key that never changes, and a form under it for another name (P18-018, ADR 0197). */
function TypeRow({ type }: { type: components["schemas"]["IssueTypeDefinition"] }) {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const route = useRoute();
  const [name, setName] = useState<string>();
  const { name: stored, icon } = type.settings;
  const next = name?.trim();
  const button = `rename-type-${type.key}`, input = `type-name-${type.key}`;
  const dirty = next !== undefined && next !== stored;
  const detail = `The new name of ${stored} is not saved.`;
  useLeaveGuard(dirty, { title: "Leave without saving?", detail }, (to) => to.workspace === route.workspace && to.settings === route.settings);
  const shut = () => { action.clear(); setName(undefined); focusSoon(button); };
  const close = () => { if (dirty) ask({ title: "Discard your changes?", detail, action: "Discard changes" }, shut); else shut(); };
  return <Fragment>
    <tr>
      <td>{stored}</td><td><code>{type.key}</code></td>
      <td><button type="button" id={button} className="quiet" disabled={action.busy} aria-expanded={name !== undefined} aria-controls={name === undefined ? undefined : `${button}-form`}
        onClick={() => { if (name === undefined) { setName(stored); focusSoon(input); } else close(); }}>Rename<span className="visually-hidden"> {stored}</span></button></td>
    </tr>
    {name !== undefined && <tr className="detail-row"><td colSpan={3}>
      <Form id={`${button}-form`} className="row-editor" aria-label={`Rename ${stored}`} action={action} onKeyDown={(event) => { if (event.key === "Escape" && !action.busy) { event.preventDefault(); event.stopPropagation(); close(); } }} submit={() => {
        if (!dirty) { shut(); return; }
        action.run(async () => {
          data(await api.PUT("/workspaces/{workspace}/issue-types/{typeId}", {
            params: { path: { workspace, typeId: type.key }, header: { "If-Match": versionTag(type.version) } }, body: { name: next, icon },
          }));
          await refresh();
          shut();
          announce(`${stored} renamed to ${next}.`);
        });
      }}>
        <label className="field"><span>Name</span><input id={input} name="name" value={name} required maxLength={100} onChange={(event) => { setName(event.target.value); }} /></label>
        <FormError />
        <div className="actions">
          <button type="submit" className="secondary">Save name</button>
          <button type="button" className="secondary" onClick={close}>Cancel</button>
        </div>
      </Form>
      {action.dialog}
    </td></tr>}
  </Fragment>;
}

function FieldForm({ field, onClose }: { field?: Field | undefined; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const [kind, setKind] = useState<FieldKind>(field?.definition.kind ?? "short-text");
  const [options, setOptions] = useState(field?.definition.options ?? []);
  // A stored choice stays, since issues hold it; one just added can be removed again.
  const stored = new Set((field?.definition.options ?? []).map((item) => item.id));
  const moveOption = (at: number, by: number) => {
    const next = [...options], [moved] = next.splice(at, 1);
    if (moved) next.splice(at + by, 0, moved);
    setOptions(next);
    // The browser drops the focus of a row that is moved in the page.
    if (moved) focusSoon(`choice-${by < 0 ? "up" : "down"}-${moved.id}`);
  };
  const [pending, setPending] = useState<{ input: FieldInput; preview: Preview; keys: string[] }>();

  async function apply(input: FieldInput, preview?: Preview) {
    if (!field) {
      data(await api.POST("/workspaces/{workspace}/fields", { params: { path: { workspace } }, body: input }));
    } else {
      const tag = versionTag(field.version);
      const plan = preview ?? data(await api.POST("/workspaces/{workspace}/fields/{field}/preview", {
        params: { path: { workspace, field: field.id }, header: { "If-Match": tag } }, body: input,
      }));
      if (!preview && (plan.issueIds.length > 0 || plan.incompatibleDefaults.length > 0)) {
        setPending({ input, preview: plan, keys: await issueKeys(workspace, plan.issueIds) });
        return;
      }
      data(await api.PUT("/workspaces/{workspace}/fields/{field}", {
        params: { path: { workspace, field: field.id }, header: { "If-Match": tag } },
        body: { definition: input, previewToken: plan.previewToken,
          mappings: plan.issueIds.map((issueId) => ({ issueId })),
          defaultMappings: plan.incompatibleDefaults.map((item) => ({ projectId: item.projectId, type: item.type })) },
      }));
    }
    await refresh();
    onClose();
    // A new field shows nowhere until a project uses it on a type (A17-5).
    announce(field ? `${input.name} saved.` : `${input.name} created. Turn it on per issue type in Settings › Projects.`);
    focusSoon(field ? `edit-field-${field.id}` : "new-field");
  }

  const bound = (raw: string) => kind === "datetime" && raw ? fromZonedInput(raw) : raw;
  const shownBound = (stored: string | undefined) => kind === "datetime" && stored && field?.definition.kind === "datetime" ? toZonedInput(stored)
    : field?.definition.kind === kind ? stored : undefined;
  return <Dialog title={field ? `Edit ${field.definition.name}` : "New field"} onClose={onClose}>
    {pending && <div>
      <p role="alert">{changeSummary(pending.preview.issueIds.length, pending.preview.incompatibleDefaults.length)}{" "}
        Applying it clears those values. Nothing changes until you confirm.</p>
      {pending.keys.length > 0 && <p>Issues that lose their value: {pending.keys.join(", ")}
        {pending.preview.issueIds.length > pending.keys.length && ` and ${String(pending.preview.issueIds.length - pending.keys.length)} more (deleted or beyond the first ${String(shownIssues)})`}.</p>}
      <div className="actions dialog-actions">
        <button type="button" className="secondary" onClick={() => { setPending(undefined); }}>Back</button>
        <button type="button" className="danger-fill" disabled={action.busy} onClick={() => { action.run(() => apply(pending.input, pending.preview)); }}>Clear values and apply</button>
      </div>
      <Alert>{action.error}</Alert>
    </div>}
    {/* Hidden, not removed, behind the preview: Back returns to what was typed (P18-009). */}
    <Form action={action} hidden={Boolean(pending)} submit={(fields) => {
      const maxLength = val(fields, "maxLength");
      const minimum = bound(val(fields, "minimum")), maximum = bound(val(fields, "maximum"));
      const input: FieldInput = {
        name: val(fields, "name").trim(), kind, active: fields.get("active") === "on",
        ...(maxLength && { maxLength: Number(maxLength) }),
        ...(minimum && { minimum }),
        ...(maximum && { maximum }),
        ...(isSelect(kind) && { options: options.filter((item) => item.name.trim()).map((item) => ({ ...item, name: item.name.trim() })) }),
      };
      // A stored choice keeps its id, so it cannot be dropped by blanking its name (A07-8).
      const blank = isSelect(kind) ? options.find((item) => !item.name.trim()) : undefined;
      const at = blank ? options.indexOf(blank) + 1 : 0;
      const twice = isSelect(kind) ? options.find((item, index) => options.findIndex((other) => other.name.trim().toLowerCase() === item.name.trim().toLowerCase()) < index) : undefined;
      action.run(async () => {
        if (blank) throw fieldError(stored.has(blank.id) ? `Choice ${String(at)} needs a name. To stop offering it, untick Available instead.` : `Choice ${String(at)} needs a name, or remove it.`, `choice-${blank.id}`);
        if (twice) throw fieldError(`Another choice is called “${twice.name.trim()}”. Choices need different names, in any letter case.`, `choice-${twice.id}`);
        // Turning a field off takes it out of filters (ADR 0015): views filtering on it then match nothing, so ask first (A07-4).
        const using = field?.definition.active && !input.active ? offWarnings(await savedViews(workspace), field.id) : [];
        if (using.length > 0) {
          ask({ title: `Turn off ${field?.definition.name ?? "this field"}?`,
            detail: using.join(" "),
            action: "Turn off", tone: "primary" }, () => { action.run(() => apply(input)); });
          return;
        }
        await apply(input);
      });
    }}>
      <label className="field"><span>Field name</span><input name="name" defaultValue={field?.definition.name} required maxLength={100} data-autofocus /></label>
      <label className="field"><span>Kind</span><select value={kind} onChange={(event) => { setKind(event.target.value as FieldKind); }}>
        {fieldKinds.map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)}
      </select></label>
      {(kind === "short-text" || kind === "long-text") && <label className="field"><span>Maximum length</span>
        <input name="maxLength" type="number" min={1} max={16000} defaultValue={field?.definition.maxLength} /></label>}
      {/* Numbers, days and date-times take bounds (A07-4); a date-time bound is entered in the display time zone. */}
      {bounded.includes(kind) && <div className="row" key={kind}>
        <label className="field"><span>Minimum</span><input name="minimum" type={boundInput[kind]} defaultValue={shownBound(field?.definition.minimum)} /></label>
        <label className="field"><span>Maximum</span><input name="maximum" type={boundInput[kind]} defaultValue={shownBound(field?.definition.maximum)} /></label>
      </div>}
      {isSelect(kind) && <fieldset className="options" aria-label="Choices" data-field="options">
        <legend>Choices</legend>
        {options.map((option, at) => <div key={option.id} className="inline-form">
          <label className="field"><span>Choice {at + 1}</span><input id={`choice-${option.id}`} name={`choice-${option.id}`} value={option.name} maxLength={100}
            onChange={(event) => { setOptions(options.map((item) => item.id === option.id ? { ...item, name: event.target.value } : item)); }} /></label>
          <label className="check"><input type="checkbox" checked={option.active}
            onChange={(event) => { setOptions(options.map((item) => item.id === option.id ? { ...item, active: event.target.checked } : item)); }} /> Available</label>
          <span className="option-actions">
            {/* Both on every row, so the rows line up; one that has nowhere to go keeps the focus it has (R07-17). */}
            {([[-1, "up", UpIcon], [1, "down", DownIcon]] as const).map(([by, way, Icon]) =>
              <button key={way} type="button" id={`choice-${way}-${option.id}`} className="quiet icon-only" aria-label={`Move ${option.name.trim() || `choice ${String(at + 1)}`} ${way}`}
                aria-disabled={!options[at + by] || undefined} onClick={() => { if (options[at + by]) moveOption(at, by); }}><Icon /></button>)}
            {!stored.has(option.id) && <button type="button" className="quiet danger" onClick={() => {
              setOptions(options.filter((item) => item.id !== option.id));
              focusSoon(options[at + 1] ? `choice-${options[at + 1]?.id ?? ""}` : "add-choice");
            }}>Remove<span className="visually-hidden"> choice {at + 1}</span></button>}
          </span>
        </div>)}
        <button type="button" id="add-choice" className="secondary" onClick={() => {
          const id = crypto.randomUUID();
          setOptions([...options, { id, name: "", active: true }]);
          focusSoon(`choice-${id}`);
        }}>Add choice</button>
      </fieldset>}
      <label className="check"><input type="checkbox" name="active" defaultChecked={field?.definition.active ?? true} /> Active
        <span className="muted"> (an inactive field takes no new values and leaves filters, grouping and defaults; issues still show a value they have, and it can be cleared)</span></label>
      <FormError />
      <DialogActions><button type="submit">{field ? "Review and save" : "Create field"}</button></DialogActions>
    </Form>
    {action.dialog}
  </Dialog>;
}

const bounded: string[] = ["integer", "decimal", "date", "datetime"];
const boundInput: Record<string, string> = { integer: "text", decimal: "text", date: "date", datetime: "datetime-local" };

const shownIssues = 20;

/** The saved views the caller can read. */
const savedViews = (workspace: string) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/views", { params: { path: { workspace }, query: cursor ? { cursor } : {} } })));

/** The keys of the first issues a field change clears (ADR 0015 lists them by ID); a trashed one may not be readable. */
async function issueKeys(workspace: string, ids: string[]) {
  const found = await Promise.all(ids.slice(0, shownIssues).map(async (issue) => {
    const result = await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue } } });
    return result.data?.key;
  }));
  return found.filter((key): key is string => Boolean(key));
}

function Fields() {
  const fields = useFields();
  const [editing, setEditing] = useState<Field | "new">();
  return <section className="panel" aria-labelledby="fields-admin">
    <h2 id="fields-admin">Custom fields</h2>
    {/* ADR 0015 keeps fields and their values (A07b-5); names are unique in any letter case (ADR 0122, A07b-2). */}
    <p className="instruction">A new field shows on issues once a project uses it: open the project in <ProjectsLink /> and choose its issue types.
      A field can’t be deleted, since issues keep its values: edit it and turn off Active to stop offering it. Names are unique, in any letter case; rename an inactive field to use its name again.</p>
    {fields.error && <LoadFailed what="The fields" error={fields.error} busy={fields.isFetching} onRetry={() => fields.refetch()} />}
    {fields.isPending && <PageLoading>Loading fields…</PageLoading>}
    {fields.data && fields.data.length > 0 && <TableScroll label="Field list" actions cards><table className="issues setup">
      <thead><tr><th scope="col">Name</th><th scope="col" className="kind">Kind</th><th scope="col">Takes</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{fields.data.map((field) => {
        const facts = fieldFacts(field.definition);
        return <tr key={field.id} className={field.definition.active ? undefined : "off"}>
          <td>{field.definition.name}{!field.definition.active && <> <span className="chip-off">Inactive</span></>}</td><td>{kindLabel(field.definition.kind)}</td>
          <td>{facts && <span className="setup-facts" {...cut(facts)}>{facts}</span>}</td>
          <td><button id={`edit-field-${field.id}`} className="quiet" onClick={() => { setEditing(field); }}>Edit<span className="visually-hidden"> {field.definition.name}</span></button></td>
        </tr>;
      })}</tbody>
    </table></TableScroll>}
    {fields.data?.length === 0 && <p className="muted">No custom fields yet.</p>}
    {fields.data && <button id="new-field" className="secondary" onClick={() => { setEditing("new"); }}>New field</button>}
    {editing && <FieldForm key={editing === "new" ? "new" : editing.id} field={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}

export function TypesAndFields() {
  const { role } = useScope();
  const admin = isWorkspaceAdmin(role);
  // One loader for the page: a list that arrives after the other would push it down (ADR 0185, R07-3).
  const waits = useFirstLoad(useIssueTypes(), useFields(admin));
  if (!admin) return <Forbidden />;
  return waits ? <PageLoading>Loading types and fields…</PageLoading> : <><IssueTypes /><Fields /></>;
}
