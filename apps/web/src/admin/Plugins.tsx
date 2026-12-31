import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { announce } from "../announce.tsx";
import { APIError, api, check, data, pages, versionTag } from "../api.ts";
import { focusNext, focusSoon } from "../focus.ts";
import { Alert, CopyButton, Form, FormError, TextAreaField, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { Steps } from "../ux/Progress.tsx";

const installSteps = ["Paste the manifest", "Review and choose projects", "Keep its secrets"];
import { ShownOnce } from "../ShownOnce.tsx";
import { follow, href, navigate, useRoute } from "../route.ts";
import { EmptyState } from "../EmptyState.tsx";
import { InfoTip } from "../Tip.tsx";
import { buttonClass } from "../ux/Button.tsx";
import { Forbidden, StoredSearchSelect, useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { TableScroll } from "../Table.tsx";

type Install = components["schemas"]["PluginInstall"];
type Review = components["schemas"]["PluginReview"];
type Manifest = components["schemas"]["PluginManifest"];
type ConfigSchema = components["schemas"]["PluginConfigSchema"];
type Grant = components["schemas"]["PluginGrant"];
type FieldErrors = Record<string, string>;

const scopeLabel: Record<string, string> = {
  "issues:read": "Read issues, projects and comments", "issues:write": "Create and edit issues, transitions and comments",
  agent: "Agent protocol", mcp: "MCP server",
};
const eventLabel: Record<string, string> = {
  "issue.created": "Issue created", "issue.updated": "Issue updated", "issue.transitioned": "Issue status changed",
  "issue.deleted": "Issue deleted or trashed", "comment.created": "Comment added", "plugin.ping": "Ping",
};
// Refusal codes in words (A10-8); the server's own message wins when it sends one.
const fieldErrorText: Record<string, string> = { required: "Required.", invalid: "Not a valid value for this field.", unknown: "Not a field of this plugin.",
  https_url_required: "Must be an https:// address, without a user name, a password or a “#” part.", not_allowed: "Is a private or loopback address, which Schoty does not send webhooks to.",
  unsupported: "Is not a value this Schoty supports.", unknown_or_duplicate: "Lists something this Schoty does not know, or one thing twice.",
  unknown_field: "Is not something a manifest can have. Remove it, or check its spelling and letter case.", wrong_type: "Has the wrong type, such as text where a number belongs.",
  too_large: "Is too large.", too_long: "Is too long.", too_many: "Has too many entries.", reverse_dns_required: "Must be a reverse domain name in lower case, like com.example.my-plugin.",
  other_origin: "Must be on the same host as the endpoint.", object_required: "Must be “object”.", invalid_name: "Has a name that is not a letter followed by letters, digits or underscores.",
  keyword_not_allowed: "Has a limit that does not go with its type: lengths and choices are for text, minimum and maximum for numbers.",
  invalid_length: "Has lengths outside 0 to 10,000, or a minimum above the maximum.", invalid_range: "Has a minimum above its maximum." };
/** What a refusal means for one field, where the general words would not help. */
const manifestErrorText: Record<string, string> = {
  "apiVersion unsupported": "Is not a plugin API version this Schoty supports. It must be 4.", "manifestVersion unsupported": "Must be 1.",
  "version invalid": "Must be three numbers, like 1.4.0.", "description too_long": "Is longer than 1,000 characters.", "manifest too_large": "Is larger than 64 KiB.",
  "links too_many": "Has more than 5 entries.", "configSchema.properties too_many": "Has more than 50 settings.",
  "scopes unknown_or_duplicate": "Must list one or more of issues:read, issues:write, agent and mcp, each once.",
  "events unknown_or_duplicate": "Lists an event this Schoty does not know, or one twice.",
  "configSchema.required unknown_or_duplicate": "Lists a setting that is not in properties, or one twice." };
const manifestFieldLabel: Record<string, string> = { endpoint: "Endpoint", apiVersion: "API version", manifestVersion: "Manifest version", id: "Plugin id", scopes: "Scopes", events: "Events",
  manifest: "Manifest", name: "Name", publisher: "Publisher", version: "Version", description: "Description", links: "Issue links", configSchema: "Settings" };

/** A refused place of the manifest in words, with its path when it is inside something: "Issue link 1, url (links[0].url)". */
export function manifestPlace(path: string): string {
  if (manifestFieldLabel[path]) return manifestFieldLabel[path];
  const link = /^links\[(\d+)\](?:\.(.+))?$/u.exec(path);
  if (link) return `Issue link ${String(Number(link[1]) + 1)}${link[2] ? `, ${link[2]}` : ""} (${path})`;
  const setting = /^configSchema\.properties\.([^.]+)(?:\.(.+))?$/u.exec(path);
  if (setting) return `Setting “${setting[1] ?? ""}”${setting[2] ? `, ${setting[2]}` : ""} (${path})`;
  return path.startsWith("configSchema.") ? `Settings, ${path.slice("configSchema.".length)} (${path})` : `“${path}”`;
}

/** Everything a review refused, one sentence each. */
export const manifestProblems = (errors: { field: string; code: string; message?: string | undefined }[]) => errors.map((item) => {
  const text = manifestErrorText[`${item.field} ${item.code}`] ?? fieldErrorText[item.code] ?? item.message ?? `Is not valid (${item.code}).`;
  return `${manifestPlace(item.field)}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
});
/** A refusal of a whole project list empty or not: installing with no project means the plugin reads and receives nothing (A10-7). */
const noProjectQuestion = (name: string, action: string) => ({ title: `${action} with no project?`,
  detail: `${name} will not be able to read any project, and no events will be sent to it, until you give it a project.`, action, tone: "primary" as const });

/** Field errors of a 422 answer, keyed by field (`config.name`, `projects`, `grant`, `endpoint`, …). */
function fieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof APIError)) return {};
  return Object.fromEntries((error.problem?.fieldErrors ?? []).map((item) => [item.field, fieldErrorText[item.code] ?? item.message ?? item.code]));
}

/** Whether the forms show all of these at their own fields, so no message of the whole form repeats them (P22-007). */
const shownAtFields = (errors: FieldErrors) => Object.keys(errors).length > 0
  && Object.keys(errors).every((field) => field.startsWith("config.") || field === "projects" || field === "grant");
const firstInvalid = () => document.querySelector("form [aria-invalid=true], form fieldset[aria-describedby] input");

/** Moves focus to a region that replaces the control the user just used. */
function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return ref;
}

const host = (manifest: Manifest) => { try { return new URL(manifest.endpoint).host; } catch { return manifest.endpoint; } };

/** Values of the generated configuration fields; empty optional text and numbers are left out. */
function readConfig(schema: ConfigSchema, fields: FormData): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(schema.properties)) {
    const raw = val(fields, `config:${name}`);
    if (property.type === "boolean") config[name] = fields.get(`config:${name}`) === "on";
    else if (raw === "" && !schema.required?.includes(name)) continue;
    else config[name] = property.type === "number" ? Number(raw) : raw;
  }
  return config;
}

/** A form section generated from a plugin's configSchema (string, number, boolean, enum). */
function ConfigFields({ schema, values, errors }: { schema: ConfigSchema; values: Record<string, unknown>; errors: FieldErrors }) {
  const id = useId();
  const entries = Object.entries(schema.properties);
  if (entries.length === 0) return <p className="muted">This plugin has no settings.</p>;
  return <fieldset>
    <legend>Plugin settings</legend>
    {entries.map(([name, property]) => {
      const fieldId = `${id}-${name}`;
      const error = errors[`config.${name}`];
      const required = schema.required?.includes(name) ?? false;
      const current = values[name];
      const describedBy = [property.description && `${fieldId}-hint`, error && `${fieldId}-error`].filter(Boolean).join(" ") || undefined;
      const common = { id: fieldId, name: `config:${name}`, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined };
      let input;
      if (property.type === "boolean") {
        input = <label className="check"><input type="checkbox" {...common} defaultChecked={current === true} /> {property.title}</label>;
      } else {
        // The help sits in the label's grid, close under the control; the name comes from the title alone.
        const named = { ...common, "aria-labelledby": `${fieldId}-label` };
        const control = property.enum
          // The plugin's own list, so it may be long: searchable (choice overload). An optional one can be cleared ("Not set").
          ? <StoredSearchSelect {...named} required={required} defaultValue={typeof current === "string" ? current : ""} placeholder={required ? "Choose…" : "Not set"}
            options={[...(required ? [] : [{ value: "", label: "Not set" }]), ...property.enum.map((option) => ({ value: option, label: option }))]} />
          : property.type === "number"
            // "1,000" and "1.5" are understood; the form holds it to the plugin's minimum and maximum (Postel's law).
            ? <input {...named} type="text" inputMode="decimal" data-normalise="number" autoComplete="off" required={required} min={property.minimum} max={property.maximum}
              defaultValue={typeof current === "number" ? current : ""} />
            : <input {...named} required={required} minLength={property.minLength} maxLength={property.maxLength ?? 1000}
              defaultValue={typeof current === "string" ? current : ""} />;
        input = <label className="field"><span id={`${fieldId}-label`}>{property.title}{required ? "" : " (optional)"}</span>{control}
          {property.description && <span id={`${fieldId}-hint`} className="hint">{property.description}</span>}</label>;
      }
      return <div key={name}>
        {input}
        {property.type === "boolean" && property.description && <p id={`${fieldId}-hint`} className="hint">{property.description}</p>}
        {error && <p id={`${fieldId}-error`} className="notice error">{error}</p>}
      </div>;
    })}
  </fieldset>;
}

function ProjectPicker({ projects, chosen, grant, errors }: {
  projects: { id: string; key: string; name: string }[]; chosen: string[]; grant: Grant; errors: FieldErrors;
}) {
  const id = useId();
  const projectError = errors.projects;
  // A long list of projects can be narrowed by typing (choice overload); the ones filtered out keep their ticks.
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const shows = (project: { key: string; name: string }) => !wanted || `${project.key} ${project.name}`.toLowerCase().includes(wanted);
  return <>
    <fieldset aria-describedby={projectError ? `${id}-projects` : undefined}>
      <legend>Projects the plugin can access</legend>
      {projects.length === 0 && <p className="muted">No projects can be granted.</p>}
      {projects.length > 7 && <label className="field table-filter"><span>Filter projects</span><input type="search" autoComplete="off" value={filter}
        onChange={(event) => { setFilter(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} /></label>}
      <div className="check-row">{projects.map((project) => <label key={project.id} className="check" hidden={!shows(project)}>
        <input type="checkbox" name="project" value={project.id} defaultChecked={chosen.includes(project.id)} /> <code>{project.key}</code> {project.name}
      </label>)}</div>
      {wanted && !projects.some(shows) && <p className="muted">No project matches “{filter.trim()}”.</p>}
      {projectError && <p id={`${id}-projects`} className="notice error">{projectError}</p>}
    </fieldset>
    <fieldset aria-describedby={errors.grant ? `${id}-grant` : undefined}>
      <legend>Access in those projects</legend>
      <label className="check"><input type="radio" name="grant" value="viewer" defaultChecked={grant === "viewer"} /> Viewer: read only</label>
      <label className="check"><input type="radio" name="grant" value="contributor" defaultChecked={grant === "contributor"} /> Contributor: may also change issues within its scopes</label>
      {errors.grant && <p id={`${id}-grant`} className="notice error">{errors.grant}</p>}
    </fieldset>
  </>;
}

const chosenProjects = (fields: FormData) => fields.getAll("project").filter((v): v is string => typeof v === "string");
const chosenGrant = (fields: FormData): Grant => val(fields, "grant") === "contributor" ? "contributor" : "viewer";

function Secret({ label, value }: { label: string; value: string }) {
  return <div>
    <p><strong>{label}</strong></p>
    <code className="one-time">{value}</code>
    <div className="actions"><CopyButton text={value}>Copy {label.replace("Webhook", "webhook")}</CopyButton></div>
  </div>;
}

/** One-time secrets after install or rotation. */
function Secrets({ token, secret, onDone }: { token?: string | undefined; secret: string; onDone: () => void }) {
  return <ShownOnce key={secret} says={<><strong>Copy {token ? "these secrets" : "this secret"} into the plugin’s configuration now. {token ? "They" : "It"} won’t be shown again.</strong> Anyone who has {token ? "them" : "it"} can act as this plugin.</>}>
    {token && <Secret label="API token" value={token} />}
    <Secret label="Webhook secret" value={secret} />
    <div className="actions"><button type="button" className="secondary" onClick={onDone}>Done, I stored {token ? "them" : "it"}</button></div>
  </ShownOnce>;
}

function ManifestFacts({ manifest, endpointHost }: { manifest: Manifest; endpointHost: string }) {
  return <dl className="facts plugin-facts">
    <div><dt>Name</dt><dd>{manifest.name}</dd></div>
    <div><dt>Publisher</dt><dd>{manifest.publisher}</dd></div>
    <div><dt>Plugin id and version</dt><dd><code>{manifest.id}</code> {manifest.version}</dd></div>
    {manifest.description && <div><dt>Description</dt><dd>{manifest.description}</dd></div>}
    <div><dt>Sends data to</dt><dd><code>{endpointHost}</code></dd></div>
    <div><dt>Scopes</dt><dd><ul>{manifest.scopes.map((scope) => <li key={scope}>{scopeLabel[scope] ?? scope} (<code>{scope}</code>)</li>)}</ul></dd></div>
    <div><dt>Events</dt><dd>{manifest.events.length === 0 ? "None" : <ul>{manifest.events.map((event) => <li key={event}>{eventLabel[event] ?? event} (<code>{event}</code>)</li>)}</ul>}</dd></div>
    <div><dt>Issue links</dt><dd>{manifest.links.length === 0 ? "None" : <ul>{manifest.links.map((link) => <li key={link.url}>{link.label}: <code>{link.url}</code></li>)}</ul>}</dd></div>
  </dl>;
}

/** Workspace settings › Plugins (ADR 0053): review and install manifests, manage installs. */
export function Plugins() {
  const { workspace, role } = useScope();
  const route = useRoute();
  const key = useKey()("admin", "plugins");
  const client = useQueryClient();
  const action = useAdminAction();
  const installing = useAdminAction();
  const [pasted, setPasted] = useState<{ manifest: Record<string, unknown>; review: Review }>();
  const [pasteError, setPasteError] = useState<{ text: string; problems: string[] }>({ text: "", problems: [] });
  const [installed, setInstalled] = useState<components["schemas"]["PluginInstallCreated"]>();
  const [errors, setErrors] = useState<FieldErrors>({});
  const list = useQuery({
    queryKey: key,
    enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/plugins", { params: { path: { workspace } }, signal })).items,
  });
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const selected = list.data?.find((item) => item.id === route.item);

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="plugins-title">
      <h2 id="plugins-title" tabIndex={-1}>Plugins</h2>
      <p className="muted">Plugins are external services. Each install gets its own service identity and API token, limited to the scopes and projects you approve, and receives signed webhooks with ids only.</p>
      {list.isPending && <PageLoading shape="table" rows={2}>Loading plugins…</PageLoading>}
      {list.error && <LoadFailed inline what="The plugins" error={list.error} busy={list.isFetching} onRetry={() => list.refetch()} />}
      {installed && <Steps label="Installing a plugin" steps={installSteps} current={2} />}
      {installed && <Secrets token={installed.token} secret={installed.webhookSecret} onDone={() => {
        navigate({ workspace, settings: "plugins", item: installed.install.id });
        setInstalled(undefined);
        focusSoon("plugin-detail-title");
      }} />}
      {list.data?.length === 0 && <EmptyState icon="settings" title="No plugins installed.">Paste a plugin’s manifest below to see what it asks for before anything is installed.</EmptyState>}
      {list.data && list.data.length > 0 && <TableScroll label="Installed" actions cards><table className="issues">
        <caption className="visually-hidden">Installed plugins</caption>
        <thead><tr><th scope="col">Plugin</th><th scope="col">Publisher</th><th scope="col">Sends data to</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{list.data.map((item) => <tr key={item.id}>
          <td>{item.manifest.name} <span className="muted">{item.manifest.version}</span></td>
          <td>{item.manifest.publisher}</td>
          <td><code>{host(item.manifest)}</code></td>
          <td>{item.enabled ? "Enabled" : "Disabled"}</td>
          {/* A thing to open is a link (Jakob's law): a new tab works, and the open one is the current page. */}
          <td><a className={buttonClass("secondary")} href={href({ workspace, settings: "plugins", item: item.id })} aria-current={item.id === route.item ? "page" : undefined}
            onClick={(event) => { if (follow(event, { workspace, settings: "plugins", item: item.id })) focusSoon("plugin-detail-title"); }}>Manage<span className="visually-hidden"> {item.manifest.name}</span></a></td>
        </tr>)}</tbody>
      </table></TableScroll>}
      {/* One thing to finish at a time (R07b-9): an open plugin's settings are the page's forms, not the install. */}
      {selected && !pasted && !installed && <button type="button" className="secondary" onClick={() => { navigate({ workspace, settings: "plugins" }); focusSoon("plugin-manifest"); }}>Install a plugin</button>}
    </section>
    {/* Hidden, not gone, so that a pasted manifest is still there after a look at a plugin or a cancelled review (REV1-4). */}
    {list.data && !installed && <section hidden={Boolean(selected ?? pasted)} className="panel" aria-labelledby="plugin-install-title">
      <h3 id="plugin-install-title">Install a plugin</h3>
      {/* Paste, review, keep the secrets: where the install is (goal-gradient effect). */}
      <Steps label="Installing a plugin" steps={installSteps} current={0} />
      <Form action={action} submit={(fields) => {
        const text = val(fields, "manifest");
        let manifest: unknown;
        try { manifest = JSON.parse(text); } catch { setPasteError({ text: "The manifest is not valid JSON.", problems: [] }); return; }
        if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) { setPasteError({ text: "The manifest must be a JSON object.", problems: [] }); return; }
        const object = manifest as Record<string, unknown>;
        setPasteError({ text: "", problems: [] });
        action.run(async () => {
          try {
            const review = data(await api.POST("/workspaces/{workspace}/plugins/review", { params: { path: { workspace } }, body: { manifest: object } }));
            setErrors({});
            setPasted({ manifest: object, review });
          } catch (error) {
            const problems = error instanceof APIError ? manifestProblems(error.problem?.fieldErrors ?? []) : [];
            if (problems.length === 0) throw error;
            setPasteError({ text: "Schoty can’t install this manifest:", problems });
          }
        });
      }}>
        <TextAreaField label="Plugin manifest (JSON)" submit="reviews the plugin" id="plugin-manifest" name="manifest" rows={10} required spellCheck={false}
          aria-invalid={pasteError.text ? true : undefined}
          hint="Paste the manifest the plugin’s publisher gives you. Schoty does not fetch it and never runs plugin code; you review what it asks for before installing." />
        {pasteError.text && <div className="notice error" role="alert"><p>{pasteError.text}</p>
          {pasteError.problems.length > 0 && <ul>{pasteError.problems.map((text) => <li key={text}>{text}</li>)}</ul>}</div>}
        <FormError />
        <button type="submit">Review plugin</button>
      </Form>
    </section>}
    {pasted && <section className="panel" aria-labelledby="plugin-review-title">
      <ReviewHeading name={pasted.review.manifest.name} />
      <Steps label="Installing a plugin" steps={installSteps} current={1} />
      <p>Check what this plugin asks for. Installing gives it an API token with these scopes in the projects you choose, and sends the chosen events to its endpoint.</p>
      <ManifestFacts manifest={pasted.review.manifest} endpointHost={pasted.review.endpointHost} />
      {/* Operator configuration stays out of the sentence (cognitive load): the server setting is in the help mark, for the person who asks the operator. */}
      {pasted.review.endpointWarning && <p className="notice warning"><strong>Deliveries would fail.</strong> {pasted.review.endpointWarning === "private_address"
        ? <><code>{pasted.review.endpointHost}</code> leads to a private address, which Schoty does not send webhooks to unless your server operator allows that host.{" "}
          <InfoTip label="What to ask the server operator" text="Ask them to add the host to SCHOTY_PLUGIN_PRIVATE_HOSTS in the server’s settings." /></>
        : <>Schoty finds no address for <code>{pasted.review.endpointHost}</code>. Check it with the plugin’s publisher.</>} You can still install the plugin.</p>}
      {/* Its own action: Cancel drops the review and its error with it (A10-9). */}
      {installing.dialog}
      <Form action={installing} onChange={() => { setErrors({}); }} submit={(fields) => {
        const { manifest, review } = pasted;
        const install = () => { installing.run(async () => {
          try {
            const created = data(await api.POST("/workspaces/{workspace}/plugins", {
              params: { path: { workspace } },
              body: { manifest, scopes: review.manifest.scopes, events: review.manifest.events, projects: chosenProjects(fields), grant: chosenGrant(fields),
                config: readConfig(review.manifest.configSchema, fields) },
            }));
            setPasted(undefined);
            setErrors({});
            setInstalled(created);
            announce(`${review.manifest.name} installed.`);
            await refresh();
          } catch (error) {
            const refused = fieldErrors(error);
            setErrors(refused);
            if (!shownAtFields(refused)) throw error;
            focusNext(firstInvalid)();
          }
        }); };
        if (chosenProjects(fields).length === 0) ask(noProjectQuestion(review.manifest.name, "Install"), install); else install();
      }}>
        <ProjectPicker projects={pasted.review.projects} chosen={[]} grant="viewer" errors={errors} />
        <ConfigFields schema={pasted.review.manifest.configSchema} values={{}} errors={errors} />
        <FormError />
        {/* Cancel first, the one primary at the end (Jakob's law). */}
        <div className="actions">
          <button type="button" className="secondary" onClick={() => { setPasted(undefined); setErrors({}); focusSoon("plugin-manifest"); }}>Cancel</button>
          <button type="submit">Install {pasted.review.manifest.name}</button>
        </div>
      </Form>
    </section>}
    {selected && <PluginDetail key={selected.id} install={selected} onChanged={refresh} />}
  </>;
}

type Delivery = components["schemas"]["PluginDelivery"];
const deliveryStatus: Record<Delivery["status"], string> = { pending: "Waiting", retrying: "Trying again", delivered: "Delivered", failed: "Failed", dropped: "Dropped", skipped: "Skipped" };
const dropped: Record<NonNullable<Delivery["dropReason"]>, string> = {
  backlog_full: "1,000 deliveries were already waiting.", endpoint_not_allowed: "The endpoint has a private address that this server does not allow.",
  endpoint_refused: "The endpoint refused it.",
};
const noAnswer: Record<NonNullable<Delivery["lastError"]>, string> = {
  host_not_found: "The endpoint’s host has no address.", tls: "The endpoint’s certificate is not trusted.", timeout: "The endpoint did not answer in time.", unreachable: "The endpoint could not be reached.",
};
/** Why a delivery is where it is, in words; empty when its status says it all (P22-005). */
export const deliveryReason = (item: Pick<Delivery, "status" | "dropReason" | "lastError">) =>
  item.dropReason ? dropped[item.dropReason] : item.lastError ? noAnswer[item.lastError]
    : item.status === "skipped" ? "The plugin was disabled or may no longer read this." : "";

function ReviewHeading({ name }: { name: string }) {
  const ref = useFocusOnMount<HTMLHeadingElement>();
  return <h3 id="plugin-review-title" tabIndex={-1} ref={ref}>Review {name}</h3>;
}

function PluginDetail({ install, onChanged }: { install: Install; onChanged: () => Promise<void> }) {
  const { workspace } = useScope();
  const key = useKey();
  const action = useAdminAction();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [secret, setSecret] = useState<string>();
  const [notice, setNotice] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const name = install.manifest.name;
  const params = { path: { workspace, install: install.id }, header: { "If-Match": versionTag(install.version) } };
  const projects = useQuery({
    queryKey: key("admin", "plugin-projects"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  const deliveries = useQuery({
    queryKey: key("admin", "plugin-deliveries", install.id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/plugins/{install}/deliveries", { params: { path: { workspace, install: install.id } }, signal })).items,
  });
  // Projects granted earlier stay listed even if the caller cannot see them in the project list.
  // In the review's order, by key (P22-016).
  const grantable = [...install.projects, ...(projects.data ?? []).filter((p) => !p.archivedAt && !install.projects.some((g) => g.id === p.id))]
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  // A refused save fetches what the plugin has now (P22-010). The forms keep what was typed until the user loads that.
  const [stale, setStale] = useState(false);
  const [round, setRound] = useState(0);
  const refused = async (result: { response: Response }) => {
    if (result.response.status !== 412) return;
    await onChanged();
    setStale(true);
    throw new Error(`${name} was changed in another tab or by someone else, so nothing was done. Check it and try again.`);
  };
  const configurable = Object.keys(install.manifest.configSchema.properties).length > 0;
  const patch = (body: components["schemas"]["PluginInstallPatch"], done: string) => {
    setNotice("");
    action.run(async () => {
      try {
        const result = await api.PATCH("/workspaces/{workspace}/plugins/{install}", { params, body });
        await refused(result);
        data(result);
      } catch (error) {
        const fields = fieldErrors(error);
        setErrors(fields);
        if (!shownAtFields(fields)) throw error;
        focusNext(firstInvalid)();
        return;
      }
      setErrors({});
      setStale(false);
      setNotice(done);
      await onChanged();
    });
  };

  return <section className="panel" aria-labelledby="plugin-detail-title">
    <h3 id="plugin-detail-title" tabIndex={-1}>{name}</h3>
    <ManifestFacts manifest={install.manifest} endpointHost={host(install.manifest)} />
    <p>{install.enabled ? "Enabled" : "Disabled: no webhooks are sent and its token is suspended."}</p>
    <p className="muted">API token <code>{install.tokenPrefix}…</code></p>
    <Alert>{action.error}</Alert>
    {stale && <p className="notice">The settings and projects below are as you had them. <button type="button" className="secondary" onClick={() => { setRound(round + 1); setStale(false); action.clear(); }}>Show what {name} has now</button></p>}
    {notice && <p role="status">{notice}</p>}
    {secret && <Secrets secret={secret} onDone={() => { setSecret(undefined); focusSoon("plugin-rotate"); }} />}
    {/* The everyday check first, the destructive switch last and apart (serial position, Von Restorff effect). */}
    <div className="actions">
      <button className="secondary" disabled={action.busy || !install.enabled} aria-describedby={install.enabled ? undefined : "plugin-ping-hint"} onClick={() => {
        setNotice("");
        action.run(async () => {
          check(await api.POST("/workspaces/{workspace}/plugins/{install}/ping", { params: { path: { workspace, install: install.id } } }));
          setNotice("Ping queued. Its delivery appears below.");
          await deliveries.refetch();
        });
      }}>Send ping</button>
      <button id="plugin-rotate" className="secondary" disabled={action.busy} onClick={() => {
        ask({ title: `Rotate the webhook secret of ${name}?`, detail: "Webhooks are signed with the new secret from now on.", action: "Rotate secret" }, () => {
          setNotice("");
          action.run(async () => {
            const result = await api.POST("/workspaces/{workspace}/plugins/{install}/rotate-secret", { params });
            await refused(result);
            const rotated = data(result);
            setSecret(rotated.webhookSecret);
            await onChanged();
          });
        });
      }}>Rotate webhook secret</button>
      <button className={install.enabled ? "secondary danger push-end" : "secondary push-end"} disabled={action.busy} onClick={() => {
        patch({ enabled: !install.enabled }, install.enabled ? `${name} is disabled.` : `${name} is enabled.`);
      }}>{install.enabled ? "Disable" : "Enable"} {name}</button>
    </div>
    {!install.enabled && <p id="plugin-ping-hint" className="hint">Enable {name} to send a ping.</p>}
    <Form key={`settings-${String(round)}`} action={action} onChange={() => { setErrors({}); }} submit={(fields) => {
      patch({ config: readConfig(install.manifest.configSchema, fields) }, "Settings saved.");
    }}>
      <ConfigFields schema={install.manifest.configSchema} values={install.config} errors={errors} />
      <FormError />
      {configurable && <button type="submit" className="secondary">Save settings</button>}
    </Form>
    <Form key={`projects-${String(round)}`} action={action} submit={(fields) => {
      const save = () => { patch({ projects: chosenProjects(fields), grant: chosenGrant(fields) }, "Project access saved."); };
      if (chosenProjects(fields).length === 0) ask(noProjectQuestion(name, "Save project access"), save); else save();
    }}>
      {projects.error && <LoadFailed inline what="The projects" error={projects.error} busy={projects.isFetching} onRetry={() => projects.refetch()} />}
      <ProjectPicker projects={grantable} chosen={install.projects.map((p) => p.id)} grant={install.grant} errors={errors} />
      <FormError />
      <button type="submit" className={configurable ? "secondary" : undefined}>Save project access</button>
    </Form>
    <h4>Recent deliveries</h4>
    {deliveries.error && <LoadFailed inline what="The recent deliveries" error={deliveries.error} busy={deliveries.isFetching} onRetry={() => deliveries.refetch()} />}
    {deliveries.data?.length === 0 && <EmptyState className="compact" icon="clock" title="No deliveries yet.">Each event sent to {name} is listed here, with its answer; Send ping above sends one to try.</EmptyState>}
    {deliveries.data && deliveries.data.length > 0 && <TableScroll label="Deliveries" cards><table className="issues">
      <caption className="visually-hidden">Recent deliveries of {name}</caption>
      <thead><tr><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Response</th><th scope="col">Updated</th></tr></thead>
      <tbody>{deliveries.data.map((item) => <tr key={item.id}>
        <td>{eventLabel[item.eventType] ?? item.eventType}</td><td><span>{deliveryStatus[item.status]}{deliveryReason(item) && <><br /><span className="muted">{deliveryReason(item)}</span></>}</span></td><td>{item.attempts}</td>
        <td>{item.responseCode}</td><td><time dateTime={item.updatedAt}>{formatDateTime(item.updatedAt)}</time></td>
      </tr>)}</tbody>
    </table></TableScroll>}
    <button className="secondary" disabled={deliveries.isFetching} onClick={() => void deliveries.refetch()}>Refresh deliveries</button>
    <Form className="danger-zone" action={action} submit={() => {
      if (confirmName !== name) return;
      action.run(async () => {
        const result = await api.DELETE("/workspaces/{workspace}/plugins/{install}", { params });
        await refused(result);
        check(result);
        navigate({ workspace, settings: "plugins" });
        await onChanged();
        focusSoon("plugins-title");
      });
    }}>
      <legend>Uninstall</legend>
      <p>Uninstalling revokes the plugin’s token, removes its project access, settings and webhook secret, and deletes its delivery log.</p>
      <label className="field"><span>Type <code>{name}</code> to confirm</span>
        <input value={confirmName} autoComplete="off" onChange={(event) => { setConfirmName(event.target.value); }} /></label>
      <FormError />
      <button type="submit" className="secondary danger" disabled={confirmName !== name}>Uninstall {name}</button>
    </Form>
  </section>;
}
