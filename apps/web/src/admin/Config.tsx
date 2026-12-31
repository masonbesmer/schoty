import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Dialog, DialogActions, FormActions } from "../Dialog.tsx";
import { api, data, message, pages, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, fieldError, Form, FormError, useSuggested, val } from "../forms.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { slugify } from "../naming.ts";
import { zonedInput } from "./zoned.ts";
import { Marker } from "../ux/Marker.tsx";
import { FieldGroup } from "../ux/Layout.tsx";
import { Notice } from "../ux/Notice.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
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

/** A type key from its name (Tesler's law: the permanent key is suggested): lower case, words joined by hyphens, starting with a letter. */
export const typeKeyOf = (name: string) => slugify(name).replace(/^[^a-z]+/u, "").slice(0, 40).replace(/-+$/u, "");

function IssueTypes() {
  const { workspace } = useScope();
  const refresh = useConfigRefresh();
  const action = useAdminAction();
  const types = useIssueTypes();
  const [name, setName] = useState("");
  // The key follows the name until it is edited (Parkinson's law); it is made strict when the field is left (Postel's law).
  const typeKey = useSuggested(typeKeyOf(name));
  return <section className="panel" aria-labelledby="types-admin">
    {action.dialog}
    <h2 id="types-admin">Issue types</h2>
    <p className="instruction">The kinds of issues the workspace has. Which of them a project uses, and with which workflow and fields, is set in <ProjectsLink />.</p>
    {types.error && <LoadFailed what="The issue types" error={types.error} busy={types.isFetching} onRetry={() => types.refetch()} />}
    {types.isPending && <PageLoading shape="table" rows={4}>Loading issue types…</PageLoading>}
    {types.data && <>
    {types.data.length === 0 && <EmptyState icon="issues" title="No issue types yet.">A type is a kind of issue, such as Bug or Task. Name the first one below.</EmptyState>}
    {types.data.length > 0 && <TableScroll label="Issue type list" actions cards><table className="issues setup">
      <thead><tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{[...types.data].sort((a, b) => a.settings.name.localeCompare(b.settings.name)).map((type) => <TypeRow key={type.key} type={type} />)}</tbody>
    </table></TableScroll>}
    <Form className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
      action.run(async () => {
        const typed = val(fields, "name").trim();
        const key = val(fields, "key");
        data(await api.POST("/workspaces/{workspace}/issue-types", { params: { path: { workspace } }, body: { key, settings: { name: typed, icon: key } } }));
        form.reset();
        setName("");
        typeKey.onChange({ target: { value: "" } });
        await refresh();
        announce(`${typed} created. Turn it on per project in Settings › Projects.`);
      });
    }}>
      <label className="field"><span>New type name</span><input name="name" required maxLength={100} value={name} onChange={(event) => { setName(event.target.value); }} /></label>
      <label className="field"><span id="type-key-label">Key (permanent)</span><input name="key" required pattern="[a-z][a-z0-9\-]{0,39}" aria-labelledby="type-key-label" aria-describedby="type-key-hint" spellCheck={false} {...typeKey}
        onBlur={(event) => { const tidy = typeKeyOf(event.target.value); if (tidy && tidy !== event.target.value) typeKey.onChange({ target: { value: tidy } }); }} />
        <span id="type-key-hint" className="hint">Lower-case letters, digits and hyphens, starting with a letter, like “incident”.</span></label>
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
        {/* Cancel, then Save at the end edge, filled while the editor is in use; "Not saved" while it holds a new name (Jakob, Von Restorff, Zeigarnik). */}
        <FormActions onCancel={close} apart={dirty && <Marker tone="unsaved">Not saved</Marker>}>
          <button type="submit" className="secondary edit-primary">Save name</button>
        </FormActions>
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
    // A new field shows nowhere until a project uses it on a type (A17-5). Turned off, it can be turned on again from the toast.
    const off = field?.definition.active === true && !input.active;
    announce(field ? `${input.name} ${off ? "turned off" : "saved"}.` : `${input.name} created. Turn it on per issue type in Settings › Projects.`,
      off ? { undo: () => { void reactivate(workspace, field.id).then(refresh).then(() => { announce(`${input.name} is active again.`); }, (error: unknown) => { announce(message(error), { failure: true }); }); } } : {});
    focusSoon(field ? `edit-field-${field.id}` : "new-field");
  }

  // Warnings for turning the field off are said in the form as soon as Active is unticked (selective attention), not in a dialog.
  const [offing, setOffing] = useState<string[]>([]);
  const watchActive = (on: boolean) => {
    if (!field?.definition.active || on) { setOffing([]); return; }
    void savedViews(workspace).then((views) => { setOffing(offWarnings(views, field.id)); }, () => { setOffing([]); });
  };
  /** A bound as the server takes it: a date-time typed in the display time zone becomes an instant; undefined when it is not one. */
  const bound = (raw: string) => {
    if (kind !== "datetime" || !raw) return raw;
    const zoned = zonedInput(raw);
    return zoned ? fromZonedInput(zoned) : undefined;
  };
  const shownBound = (stored: string | undefined) => kind === "datetime" && stored && field?.definition.kind === "datetime" ? toZonedInput(stored).replace("T", " ")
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
      // A date-time that is not one is said at its field (Postel's law: what it can understand it takes).
      const unclear = minimum === undefined ? "minimum" : maximum === undefined ? "maximum" : undefined;
      if (unclear) { action.fail(`${unclear === "minimum" ? "Minimum" : "Maximum"} needs a date and time, like 2026-12-31 17:00.`, unclear); return; }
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
        // Turning a field off can be undone, so it is not asked about: what it does to saved views is said in the form before
        // saving, and the toast offers Undo (Tesler's law, Flow; ADR 0015, A07-4).
        await apply(input);
      });
    }}>
      {/* What it is, then what it takes (chunking): the kind decides the fields of the second group. */}
      <FieldGroup legend="What it is">
      <label className="field"><span>Field name</span><input name="name" defaultValue={field?.definition.name} required maxLength={100} data-autofocus /></label>
      {/* Twelve kinds: a searchable list, the everyday one recommended (choice overload, Hick's law). */}
      <label className="field"><span>Kind</span><SearchSelect value={kind} onChange={(next) => { setKind(next as FieldKind); }} recommended="short-text"
        options={kindOptions} /></label>
      </FieldGroup>
      {(kind === "short-text" || kind === "long-text") && <label className="field"><span>Maximum length</span>
        <input name="maxLength" type="text" inputMode="numeric" data-normalise="number" min={1} max={16000} defaultValue={field?.definition.maxLength} aria-describedby="max-length-hint" />
        <span id="max-length-hint" className="hint">Up to 16,000 characters. Empty means no limit.</span></label>}
      {/* Numbers, days and date-times take bounds (A07-4), typed as people write them (Postel's law): "1,000", "12/31", "tomorrow",
          "2026-12-31 17:00". A date-time bound is in the display time zone. */}
      {bounded.includes(kind) && <div className="row" key={kind}>
        <label className="field"><span>Minimum</span><input name="minimum" type="text" {...boundProps[kind]} defaultValue={shownBound(field?.definition.minimum)} /></label>
        <label className="field"><span>Maximum</span><input name="maximum" type="text" {...boundProps[kind]} defaultValue={shownBound(field?.definition.maximum)} /></label>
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
      <label className="check"><input type="checkbox" name="active" defaultChecked={field?.definition.active ?? true} onChange={(event) => { watchActive(event.target.checked); }} /> Active
        <span className="muted"> (an inactive field takes no new values and leaves filters, grouping and defaults; issues still show a value they have, and it can be cleared)</span></label>
      {/* What turning it off does to saved views, next to the tick that does it (selective attention, proximity). */}
      {offing.length > 0 && <Notice tone="warn" live>{offing.join(" ")} You can turn it on again at any time.</Notice>}
      <FormError />
      <DialogActions><button type="submit">{field ? "Review and save" : "Create field"}</button></DialogActions>
    </Form>
    {action.dialog}
  </Dialog>;
}

const bounded: string[] = ["integer", "decimal", "date", "datetime"];
/** How a bound is typed: numbers and days are made strict by the form (Postel's law); a date-time by `zonedInput`. */
const boundProps: Record<string, { inputMode?: "numeric" | "decimal"; "data-normalise"?: "number" | "date"; placeholder?: string; autoComplete: string }> = {
  integer: { inputMode: "numeric", "data-normalise": "number", autoComplete: "off" }, decimal: { inputMode: "decimal", "data-normalise": "number", autoComplete: "off" },
  date: { "data-normalise": "date", placeholder: "e.g. 2026-12-31 or 12/31", autoComplete: "off" }, datetime: { placeholder: "e.g. 2026-12-31 17:00", autoComplete: "off" },
};

/** Field kinds in groups, so twelve read as five (chunking). */
const kindGroups: Record<string, string> = { "short-text": "Text", "long-text": "Text", url: "Text", integer: "Numbers", decimal: "Numbers", date: "Dates", datetime: "Dates",
  boolean: "Choices", "single-select": "Choices", "multi-select": "Choices", user: "People", "multi-user": "People" };
const kindGroup = (kind: FieldKind) => kindGroups[kind] ?? "Other";
const groupOrder = ["Text", "Numbers", "Dates", "Choices", "People"];
const kindOptions = [...fieldKinds].sort((a, b) => groupOrder.indexOf(kindGroup(a.kind)) - groupOrder.indexOf(kindGroup(b.kind)))
  .map((item) => ({ value: item.kind, label: item.label, group: kindGroup(item.kind) }));

/** Turns a field on again, past its newer version: the undo of turning it off. */
async function reactivate(workspace: string, id: string) {
  const path = { workspace, field: id };
  const now = data(await api.GET("/workspaces/{workspace}/fields/{field}", { params: { path } }));
  const input: FieldInput = { ...now.definition, active: true };
  const tag = versionTag(now.version);
  const plan = data(await api.POST("/workspaces/{workspace}/fields/{field}/preview", { params: { path, header: { "If-Match": tag } }, body: input }));
  data(await api.PUT("/workspaces/{workspace}/fields/{field}", { params: { path, header: { "If-Match": tag } }, body: { definition: input, previewToken: plan.previewToken, mappings: [], defaultMappings: [] } }));
}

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
    {fields.isPending && <PageLoading shape="table" rows={4}>Loading fields…</PageLoading>}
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
    {fields.data?.length === 0 && <EmptyState icon="settings" title="No custom fields yet.">A field adds a value of your own to issues, such as Points, Customer or Due quarter. Make one with New field.</EmptyState>}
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
  return waits ? <PageLoading shape="table" rows={6}>Loading types and fields…</PageLoading> : <><IssueTypes /><Fields /></>;
}
