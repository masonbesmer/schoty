import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { APIError, api, check, data, message, pages, versionTag } from "../api.ts";
import { focusNext, focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { navigate, useRoute } from "../route.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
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
  https_url_required: "Must be an https:// address.", not_allowed: "Is a private or loopback address, which Schoty does not send webhooks to.",
  unsupported: "Is not a plugin API version this Schoty supports.", unknown_or_duplicate: "Lists a scope or event this Schoty does not know, or one twice." };
const manifestFieldLabel: Record<string, string> = { endpoint: "Endpoint", apiVersion: "API version", scopes: "Scopes", events: "Events", manifest: "Manifest",
  name: "Name", publisher: "Publisher", version: "Version", configSchema: "Settings schema" };
/** A refusal of a whole project list empty or not: installing with no project means the plugin reads and receives nothing (A10-7). */
const noProjectQuestion = (name: string, action: string) => ({ title: `${action} with no project?`,
  detail: `${name} will not be able to read any project, and no events will be sent to it, until you give it a project.`, action });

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
        const control = property.enum
          ? <select {...common} required={required} defaultValue={typeof current === "string" ? current : ""}>
            {!required && <option value="">Not set</option>}
            {required && current === undefined && <option value="" disabled>Choose…</option>}
            {property.enum.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
          : property.type === "number"
            ? <input {...common} type="number" step="any" required={required} min={property.minimum} max={property.maximum}
              defaultValue={typeof current === "number" ? current : ""} />
            : <input {...common} required={required} minLength={property.minLength} maxLength={property.maxLength ?? 1000}
              defaultValue={typeof current === "string" ? current : ""} />;
        input = <div className="field"><label htmlFor={fieldId}>{property.title}{required ? "" : " (optional)"}</label>{control}</div>;
      }
      return <div key={name}>
        {input}
        {property.description && <p id={`${fieldId}-hint`} className="muted">{property.description}</p>}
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
  return <>
    <fieldset aria-describedby={projectError ? `${id}-projects` : undefined}>
      <legend>Projects the plugin can access</legend>
      {projects.length === 0 && <p className="muted">No projects can be granted.</p>}
      <div className="check-row">{projects.map((project) => <label key={project.id} className="check">
        <input type="checkbox" name="project" value={project.id} defaultChecked={chosen.includes(project.id)} /> <code>{project.key}</code> {project.name}
      </label>)}</div>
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
  const [copied, setCopied] = useState("");
  return <div>
    <p><strong>{label}</strong></p>
    <code className="one-time">{value}</code>
    <button type="button" className="secondary" onClick={() => {
      void navigator.clipboard.writeText(value).then(() => { setCopied("Copied"); }, () => { setCopied("Could not copy. Select the text and copy it."); });
    }}>Copy {label.toLowerCase()}</button> {copied && <span>{copied}</span>}
  </div>;
}

/** One-time secrets after install or rotation. */
function Secrets({ token, secret, onDone }: { token?: string | undefined; secret: string; onDone: () => void }) {
  const ref = useFocusOnMount<HTMLDivElement>();
  return <div className="notice" role="status" tabIndex={-1} ref={ref}>
    <p><strong>Copy {token ? "these secrets" : "this secret"} into the plugin’s configuration now. {token ? "They" : "It"} won’t be shown again.</strong> Anyone who has {token ? "them" : "it"} can act as this plugin.</p>
    {token && <Secret label="API token" value={token} />}
    <Secret label="Webhook secret" value={secret} />
    <div className="actions"><button type="button" onClick={onDone}>Done, I stored {token ? "them" : "it"}</button></div>
  </div>;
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
  const [pasteError, setPasteError] = useState<{ text: string; fields: FieldErrors }>({ text: "", fields: {} });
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
      {list.error && <Alert>{message(list.error)}</Alert>}
      {installed && <Secrets token={installed.token} secret={installed.webhookSecret} onDone={() => {
        navigate({ workspace, settings: "plugins", item: installed.install.id });
        setInstalled(undefined);
        focusSoon("plugin-detail-title");
      }} />}
      {list.data?.length === 0 && <p className="muted">No plugins installed.</p>}
      {list.data && list.data.length > 0 && <TableScroll label="Installed" actions cards><table className="issues">
        <caption className="visually-hidden">Installed plugins</caption>
        <thead><tr><th scope="col">Plugin</th><th scope="col">Publisher</th><th scope="col">Sends data to</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{list.data.map((item) => <tr key={item.id}>
          <td>{item.manifest.name} <span className="muted">{item.manifest.version}</span></td>
          <td>{item.manifest.publisher}</td>
          <td><code>{host(item.manifest)}</code></td>
          <td>{item.enabled ? "Enabled" : "Disabled"}</td>
          <td><button className="secondary" aria-current={item.id === route.item ? "true" : undefined}
            onClick={() => { navigate({ workspace, settings: "plugins", item: item.id }); focusSoon("plugin-detail-title"); }}>Manage<span className="visually-hidden"> {item.manifest.name}</span></button></td>
        </tr>)}</tbody>
      </table></TableScroll>}
    </section>
    {!pasted && !installed && <section className="panel" aria-labelledby="plugin-install-title">
      <h3 id="plugin-install-title">Install a plugin</h3>
      <Form action={action} submit={(fields) => {
        const text = val(fields, "manifest");
        let manifest: unknown;
        try { manifest = JSON.parse(text); } catch { setPasteError({ text: "The manifest is not valid JSON.", fields: {} }); return; }
        if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) { setPasteError({ text: "The manifest must be a JSON object.", fields: {} }); return; }
        const object = manifest as Record<string, unknown>;
        setPasteError({ text: "", fields: {} });
        action.run(async () => {
          try {
            const review = data(await api.POST("/workspaces/{workspace}/plugins/review", { params: { path: { workspace } }, body: { manifest: object } }));
            setErrors({});
            setPasted({ manifest: object, review });
          } catch (error) {
            const fields = fieldErrors(error);
            if (Object.keys(fields).length === 0) throw error;
            setPasteError({ text: "Schoty can’t install this manifest:", fields });
          }
        });
      }}>
        <label className="field"><span>Plugin manifest (JSON)</span>
          <textarea id="plugin-manifest" name="manifest" rows={10} required spellCheck={false} aria-describedby="plugin-manifest-help"
            aria-invalid={pasteError.text ? true : undefined} /></label>
        <p id="plugin-manifest-help" className="muted">Paste the manifest the plugin’s publisher gives you. Schoty does not fetch it and never runs plugin code; you review what it asks for before installing.</p>
        {pasteError.text && <div className="notice error" role="alert"><p>{pasteError.text}</p>
          {Object.keys(pasteError.fields).length > 0 && <ul>{Object.entries(pasteError.fields).map(([field, text]) =>
            <li key={field}>{manifestFieldLabel[field] ?? field}: {text.charAt(0).toLowerCase() + text.slice(1)}</li>)}</ul>}</div>}
        <FormError />
        <button type="submit">Review plugin</button>
      </Form>
    </section>}
    {pasted && <section className="panel" aria-labelledby="plugin-review-title">
      <ReviewHeading name={pasted.review.manifest.name} />
      <p>Check what this plugin asks for. Installing gives it an API token with these scopes in the projects you choose, and sends the chosen events to its endpoint.</p>
      <ManifestFacts manifest={pasted.review.manifest} endpointHost={pasted.review.endpointHost} />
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
        <div className="actions">
          <button type="submit">Install {pasted.review.manifest.name}</button>
          <button type="button" className="secondary" onClick={() => { setPasted(undefined); setErrors({}); focusSoon("plugin-manifest"); }}>Cancel</button>
        </div>
      </Form>
    </section>}
    {selected && <PluginDetail key={selected.id} install={selected} onChanged={refresh} />}
  </>;
}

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
  const grantable = [...install.projects, ...(projects.data ?? []).filter((p) => !p.archivedAt && !install.projects.some((g) => g.id === p.id))];
  // A refused save fetches what the plugin has now (P22-010). The forms keep what was typed until the user loads that.
  const [stale, setStale] = useState(false);
  const [round, setRound] = useState(0);
  const refused = async (result: { response: Response }) => {
    if (result.response.status !== 412) return;
    await onChanged();
    setStale(true);
    throw new Error(`${name} was changed in another tab or by someone else, so nothing was done. Check it and try again.`);
  };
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
    <p>{install.enabled ? "Enabled" : "Disabled: no webhooks are sent and its token is suspended."} Token <code>{install.tokenPrefix}…</code></p>
    <Alert>{action.error}</Alert>
    {stale && <p className="notice">The settings and projects below are as you had them. <button type="button" className="secondary" onClick={() => { setRound(round + 1); setStale(false); action.clear(); }}>Show what {name} has now</button></p>}
    {notice && <p role="status">{notice}</p>}
    {secret && <Secrets secret={secret} onDone={() => { setSecret(undefined); focusSoon("plugin-rotate"); }} />}
    <div className="actions">
      <button className={install.enabled ? "secondary danger" : "secondary"} disabled={action.busy} onClick={() => {
        patch({ enabled: !install.enabled }, install.enabled ? `${name} is disabled.` : `${name} is enabled.`);
      }}>{install.enabled ? "Disable" : "Enable"} {name}</button>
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
      <button className="secondary" disabled={action.busy || !install.enabled} aria-describedby={install.enabled ? undefined : "plugin-ping-hint"} onClick={() => {
        setNotice("");
        action.run(async () => {
          check(await api.POST("/workspaces/{workspace}/plugins/{install}/ping", { params: { path: { workspace, install: install.id } } }));
          setNotice("Ping queued. Its delivery appears below.");
          await deliveries.refetch();
        });
      }}>Send ping</button>
    </div>
    {!install.enabled && <p id="plugin-ping-hint" className="hint">Enable {name} to send a ping.</p>}
    <Form key={`settings-${String(round)}`} action={action} onChange={() => { setErrors({}); }} submit={(fields) => {
      patch({ config: readConfig(install.manifest.configSchema, fields) }, "Settings saved.");
    }}>
      <ConfigFields schema={install.manifest.configSchema} values={install.config} errors={errors} />
      <FormError />
      {Object.keys(install.manifest.configSchema.properties).length > 0 && <button type="submit">Save settings</button>}
    </Form>
    <Form key={`projects-${String(round)}`} action={action} submit={(fields) => {
      const save = () => { patch({ projects: chosenProjects(fields), grant: chosenGrant(fields) }, "Project access saved."); };
      if (chosenProjects(fields).length === 0) ask(noProjectQuestion(name, "Save project access"), save); else save();
    }}>
      {projects.error && <Alert>{message(projects.error)}</Alert>}
      <ProjectPicker projects={grantable} chosen={install.projects.map((p) => p.id)} grant={install.grant} errors={errors} />
      <FormError />
      <button type="submit">Save project access</button>
    </Form>
    <h4>Recent deliveries</h4>
    {deliveries.error && <Alert>{message(deliveries.error)}</Alert>}
    {deliveries.data?.length === 0 && <p className="muted">No deliveries yet.</p>}
    {deliveries.data && deliveries.data.length > 0 && <TableScroll label="Deliveries" cards><table className="issues">
      <caption className="visually-hidden">Recent deliveries of {name}</caption>
      <thead><tr><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Response</th><th scope="col">Updated</th></tr></thead>
      <tbody>{deliveries.data.map((item) => <tr key={item.id}>
        <td>{eventLabel[item.eventType] ?? item.eventType}</td><td>{item.status}{item.dropReason === "backlog_full" && " (backlog full)"}</td><td>{item.attempts}</td>
        <td>{item.responseCode ?? "—"}</td><td><time dateTime={item.updatedAt}>{formatDateTime(item.updatedAt)}</time></td>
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
      <label className="field"><span>Type {name} to confirm</span>
        <input value={confirmName} autoComplete="off" onChange={(event) => { setConfirmName(event.target.value); }} /></label>
      <FormError />
      <button type="submit" className="secondary danger" disabled={confirmName !== name}>Uninstall {name}</button>
    </Form>
  </section>;
}
