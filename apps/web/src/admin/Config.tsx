import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "../Dialog.tsx";
import { api, data, message, pages, versionTag } from "../api.ts";
import { Alert, focusSoon, val } from "../forms.tsx";
import { announce } from "../announce.tsx";
import { ask } from "../confirm.tsx";
import { href, navigate } from "../route.ts";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { fromZonedInput, toZonedInput } from "../time.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { TableScroll } from "../Table.tsx";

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
const kindLabel = (kind: FieldKind) => fieldKinds.find((item) => item.kind === kind)?.label ?? kind;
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

function useConfigRefresh() {
  const client = useQueryClient();
  const { user, workspace } = useScope();
  return () => client.invalidateQueries({ queryKey: ["schoty", user, workspace] });
}

function IssueTypes() {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const types = useQuery({
    queryKey: key("admin", "issue-types"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issue-types", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  return <section className="panel" aria-labelledby="types-admin">
    {action.dialog}
    <h2 id="types-admin">Issue types</h2>
    {types.error && <Alert>{message(types.error)}</Alert>}
    <ul className="records">{(types.data ?? []).map((type) => <li key={`${type.key}:${String(type.version)}`}>
      <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        action.run(async () => {
          data(await api.PUT("/workspaces/{workspace}/issue-types/{typeId}", {
            params: { path: { workspace, typeId: type.key }, header: { "If-Match": versionTag(type.version) } },
            body: { name: val(fields, "name").trim(), icon: type.settings.icon },
          }));
          await refresh();
        });
      }}>
        <label className="field"><span>Name for <code>{type.key}</code></span><input name="name" defaultValue={type.settings.name} required maxLength={100} /></label>
        <button type="submit" className="secondary" disabled={action.busy}>Rename<span className="visually-hidden"> {type.settings.name}</span></button>
      </form>
    </li>)}</ul>
    <form className="inline-form" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const form = event.currentTarget;
      action.run(async () => {
        const name = val(fields, "name").trim();
        const typeKey = val(fields, "key");
        data(await api.POST("/workspaces/{workspace}/issue-types", { params: { path: { workspace } }, body: { key: typeKey, settings: { name, icon: typeKey } } }));
        form.reset();
        await refresh();
      });
    }}>
      <label className="field"><span>New type name</span><input name="name" required maxLength={100} /></label>
      <label className="field"><span>Key (permanent)</span><input name="key" required pattern="[a-z][a-z0-9\-]{0,39}" title="Lowercase letters, digits and hyphens" /></label>
      <button type="submit" disabled={action.busy}>Add type</button>
    </form>
    <Alert>{action.error}</Alert>
  </section>;
}

function FieldForm({ field, onClose }: { field?: Field | undefined; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const [kind, setKind] = useState<FieldKind>(field?.definition.kind ?? "short-text");
  const [options, setOptions] = useState(field?.definition.options ?? []);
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
    if (!field) announce(`${input.name} created. Turn it on per issue type in Settings › Projects.`);
    focusSoon(field ? `edit-field-${field.id}` : "new-field");
  }

  const bound = (raw: string) => kind === "datetime" && raw ? fromZonedInput(raw) : raw;
  const shownBound = (stored: string | undefined) => kind === "datetime" && stored && field?.definition.kind === "datetime" ? toZonedInput(stored)
    : field?.definition.kind === kind ? stored : undefined;
  return <Dialog title={field ? `Edit ${field.definition.name}` : "New field"} onClose={onClose}>
    {pending ? <div>
      <p role="alert">{changeSummary(pending.preview.issueIds.length, pending.preview.incompatibleDefaults.length)}{" "}
        Applying it clears those values. Nothing changes until you confirm.</p>
      {pending.keys.length > 0 && <p>Issues that lose their value: {pending.keys.join(", ")}
        {pending.preview.issueIds.length > pending.keys.length && ` and ${String(pending.preview.issueIds.length - pending.keys.length)} more (deleted or beyond the first ${String(shownIssues)})`}.</p>}
      <div className="actions">
        <button className="danger-fill" disabled={action.busy} onClick={() => { action.run(() => apply(pending.input, pending.preview)); }}>Clear values and apply</button>
        <button className="secondary" onClick={() => { setPending(undefined); }}>Back</button>
      </div>
      <Alert>{action.error}</Alert>
    </div> : <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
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
      const stored = new Set((field?.definition.options ?? []).map((item) => item.id));
      const blank = options.findIndex((item) => !item.name.trim() && stored.has(item.id));
      action.run(async () => {
        if (blank >= 0) throw new Error(`Choice ${String(blank + 1)} needs a name. To stop offering it, untick Available instead.`);
        // Turning a field off takes it out of filters (ADR 0015): views filtering on it then match nothing, so ask first (A07-4).
        const using = field?.definition.active && !input.active ? await viewsUsing(workspace, field.id) : [];
        if (using.length > 0) {
          ask({ title: `Turn off ${field?.definition.name ?? "this field"}?`,
            detail: `${using.length === 1 ? "The saved view" : `${String(using.length)} saved views`} ${using.join(", ")} ${using.length === 1 ? "filters" : "filter"} on it and will show no issues until the field is active again.`,
            action: "Turn off" }, () => { action.run(() => apply(input)); });
          return;
        }
        await apply(input);
      });
    }}>
      <fieldset disabled={action.busy}>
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
        {isSelect(kind) && <fieldset className="options" aria-label="Choices">
          <legend>Choices</legend>
          {options.map((option, at) => <div key={option.id} className="inline-form">
            <label className="field"><span>Choice {at + 1}</span><input id={`choice-${option.id}`} value={option.name} maxLength={100}
              onChange={(event) => { setOptions(options.map((item) => item.id === option.id ? { ...item, name: event.target.value } : item)); }} /></label>
            <label className="check"><input type="checkbox" checked={option.active}
              onChange={(event) => { setOptions(options.map((item) => item.id === option.id ? { ...item, active: event.target.checked } : item)); }} /> Available</label>
          </div>)}
          <button type="button" className="secondary" onClick={() => {
            const id = crypto.randomUUID();
            setOptions([...options, { id, name: "", active: true }]);
            focusSoon(`choice-${id}`);
          }}>Add choice</button>
        </fieldset>}
        <label className="check"><input type="checkbox" name="active" defaultChecked={field?.definition.active ?? true} /> Active
          <span className="muted"> (an inactive field takes no new values and leaves filters and grouping; issues keep its values)</span></label>
        <Alert>{action.error}</Alert>
        <button type="submit">{field ? "Review and save" : "Create field"}</button>
      </fieldset>
    </form>}
    {action.dialog}
  </Dialog>;
}

const bounded: string[] = ["integer", "decimal", "date", "datetime"];
const boundInput: Record<string, string> = { integer: "text", decimal: "text", date: "date", datetime: "datetime-local" };

const shownIssues = 20;
const count = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/** "This change doesn’t fit 1 stored issue value." (A07-6) */
export function changeSummary(values: number, defaults: number) {
  const parts = [values > 0 && count(values, "stored issue value", "stored issue values"), defaults > 0 && count(defaults, "default", "defaults")].filter(Boolean);
  return `This change doesn’t fit ${parts.join(" and ")}.`;
}

/** Names of the saved views the caller can read whose filter uses the field. */
async function viewsUsing(workspace: string, field: string) {
  const views = await pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/views", { params: { path: { workspace }, query: cursor ? { cursor } : {} } })));
  return views.filter((view) => JSON.stringify(view.query ?? {}).includes(field)).map((view) => `“${view.name}”`);
}

/** The keys of the first issues a field change clears (ADR 0015 lists them by ID); a trashed one may not be readable. */
async function issueKeys(workspace: string, ids: string[]) {
  const found = await Promise.all(ids.slice(0, shownIssues).map(async (issue) => {
    const result = await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue } } });
    return result.data?.key;
  }));
  return found.filter((key): key is string => Boolean(key));
}

function Fields() {
  const { workspace } = useScope();
  const fields = useFields();
  const [editing, setEditing] = useState<Field | "new">();
  return <section className="panel" aria-labelledby="fields-admin">
    <h2 id="fields-admin">Custom fields</h2>
    {/* ADR 0015 keeps fields and their values (A07b-5); names are unique in any letter case (ADR 0122, A07b-2). */}
    <p className="instruction">Field names are unique, in any letter case. A field can’t be deleted, since issues keep its values:
      turn off Active to hide it from new values, filters, grouping and defaults. Issues still show a value they have, and it can be cleared.
      Rename an inactive field to use its name again.</p>
    <p className="instruction">A new field shows on issues once a project uses it: in{" "}
      <a href={href({ workspace, settings: "projects" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "projects" }); }}>Settings › Projects</a>,
      open the project and tick Used for each issue type.</p>
    {fields.error && <Alert>{message(fields.error)}</Alert>}
    <TableScroll label="Field list" actions cards><table className="issues">
      <thead><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">State</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{(fields.data ?? []).map((field) => <tr key={field.id}>
        <td>{field.definition.name}</td><td>{kindLabel(field.definition.kind)}</td>
        <td>{field.definition.active ? "Active" : "Inactive"}</td>
        <td><button id={`edit-field-${field.id}`} className="quiet" onClick={() => { setEditing(field); }}>Edit {field.definition.name}</button></td>
      </tr>)}</tbody>
    </table></TableScroll>
    {fields.data?.length === 0 && <p className="muted">No custom fields yet.</p>}
    <button id="new-field" className="secondary" onClick={() => { setEditing("new"); }}>New field</button>
    {editing && <FieldForm key={editing === "new" ? "new" : editing.id} field={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}

export function TypesAndFields() {
  const { role } = useScope();
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  return <><IssueTypes /><Fields /></>;
}
