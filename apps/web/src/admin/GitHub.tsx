import type { components } from "@schoty/sdk";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { announce } from "../announce.tsx";
import { api, check, data } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, CopyButton, fieldError, Form, FormError, TextAreaField, val, type Action } from "../forms.tsx";
import { useKey, useScope } from "../issues.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { ShownOnce } from "../ShownOnce.tsx";
import { Secret, useAdminAction } from "./common.tsx";
import { repositoryName } from "./repositoryName.ts";
import { Steps } from "../ux/Progress.tsx";
import { useChanges } from "./changes.ts";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { Popover } from "../Popover.tsx";
import { TableScroll } from "../Table.tsx";
import { FormActions } from "../Dialog.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";

type Connection = components["schemas"]["GitConnection"];
type Repository = components["schemas"]["GitRepository"];

const when = (at: string | undefined) => at ? formatDateTime(at) : "never";

function health(c: Connection) {
  if (c.paused) return "Paused";
  if (c.lastError) return `Error: ${c.lastError}`;
  return c.lastOkAt ? `OK, last checked ${when(c.lastOkAt)}` : "Not checked yet";
}

/** Workspace GitHub and GitLab connections, repositories, and project mappings (ADRs 0032, 0039). */
export function GitHub() {
  const { workspace, projects } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAdminAction();
  const [provider, setProvider] = useState<"github" | "gitlab">("github");
  const [kind, setKind] = useState<"pat" | "app">("pat");
  const gitlab = provider === "gitlab";
  const [branching, setBranching] = useState<string>();
  const [connection, setConnection] = useState("");
  const [created, setCreated] = useState<{ path: string; secret: string; gitlab: boolean }>();
  const connections = useQuery({
    queryKey: key("admin", "git", "connections"),
    // The server checks the hosts by itself every few minutes; "last checked" follows while the page is open (P22-016).
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/git/connections", { params: { path: { workspace } }, signal })).items,
  });
  const repos = useQuery({
    queryKey: key("admin", "git", "repositories"),
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/git/repositories", { params: { path: { workspace } }, signal })).items,
  });
  const mappings = useQueries({
    queries: projects.map((p) => ({
      queryKey: key("project", p.id, "repositories"),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        data(await api.GET("/workspaces/{workspace}/projects/{project}/repositories", { params: { path: { workspace, project: p.id } }, signal })).items.map((r) => r.id),
    })),
  });
  const refresh = () => client.invalidateQueries({ queryKey: key("admin", "git") });
  // Both lists, and the projects named on the repositories' buttons, come together: the second part of the page never moves.
  const loading = connections.isPending || repos.isPending || (repos.data !== undefined && repos.data.length > 0 && mappings.some((m) => m.isPending));
  const connectionName = (id: string) => connections.data?.find((c) => c.id === id)?.name ?? "—";
  const setup = !connections.data?.length ? 0 : !repos.data?.length ? 1 : mappings.some((m) => (m.data?.length ?? 0) > 0) ? 3 : 2;

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="git-connections-title">
      <h2 id="git-connections-title">Git connections</h2>
      <p className="muted">Schoty reads from GitHub and GitLab. It checks mapped repositories every few minutes, so no inbound access is needed. Pull requests and commits that mention an issue key of a mapped project link to that issue.</p>
      {/* Setting up Git takes three things; until all are done, where it stands and what is next (goal-gradient, Zeigarnik effect). */}
      {!loading && setup < 3 && <Steps label="Connecting Git" steps={["Connect GitHub or GitLab", "Add a repository", "Choose its projects"]} current={setup} />}
      <Alert>{action.error}</Alert>
      {loading && <PageLoading shape="table" rows={3}>Loading Git connections…</PageLoading>}
      {connections.error && <LoadFailed inline what="The Git connections" error={connections.error} busy={connections.isFetching} onRetry={() => connections.refetch()} />}
      {!loading && (connections.data?.length ?? 0) > 0 && <TableScroll label="Git connections" actions cards><table className="issues">
        <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{connections.data?.map((c) => <tr key={c.id}>
          <td>{c.name}<br /><span className="muted">{c.baseUrl}</span></td>
          <td>{c.provider === "gitlab" ? "GitLab access token" : c.kind === "pat" ? "GitHub access token" : `GitHub App ${String(c.appId ?? "")}`}</td>
          <td className={c.lastError && !c.paused ? "danger" : undefined}>{health(c)}{c.branchCreation && <><br /><span className="muted">Creates branches as {c.branchTemplate}</span></>}</td>
          <td><div className="row-actions">
            {/* One action in view (its branches, an inline form instead of a browser prompt, which could not show why a template
                was refused, A11-5); pausing and deleting behind "…", Delete last (Hick's law, serial position). */}
            <button id={`branches-${c.id}`} className="quiet" disabled={action.busy} aria-expanded={branching === c.id}
              onClick={() => { setBranching(branching === c.id ? undefined : c.id); }}>{c.branchCreation ? "Branches…" : "Allow branches…"}<span className="visually-hidden"> through {c.name}</span></button>
            <MoreMenu label={`More actions for ${c.name}`} items={[
              { label: c.paused ? "Resume" : "Pause", disabled: action.busy, run: () => {
                action.run(async () => {
                  data(await api.PATCH("/workspaces/{workspace}/git/connections/{connection}", { params: { path: { workspace, connection: c.id } }, body: { paused: !c.paused } }));
                  await refresh();
                  announce(c.paused ? `${c.name} is checked again.` : `${c.name} is paused: its repositories are not checked until you resume it.`);
                });
              } },
              { label: "Delete…", danger: true, disabled: action.busy, run: () => {
                ask({ title: `Delete ${c.name}?`, detail: "Its repositories and links are removed from Schoty. Nothing changes on the Git host.", action: "Delete" }, () => {
                  action.run(async () => {
                    check(await api.DELETE("/workspaces/{workspace}/git/connections/{connection}", { params: { path: { workspace, connection: c.id } } }));
                    await refresh();
                    await client.invalidateQueries({ queryKey: key("project") });
                  });
                });
              } },
            ]} />
          </div></td>
        </tr>)}</tbody>
      </table></TableScroll>}
      {(() => {
        const c = connections.data?.find((item) => item.id === branching);
        if (!c) return null;
        const close = () => { setBranching(undefined); focusSoon(`branches-${c.id}`); };
        return <Branches key={c.id} connection={c} action={action} onClose={close} onSave={(body) => {
          action.run(async () => {
            data(await api.PATCH("/workspaces/{workspace}/git/connections/{connection}", { params: { path: { workspace, connection: c.id } }, body }));
            await refresh();
            close();
          });
        }} />;
      })()}
      {created && <ShownOnce key={created.path} says={created.gitlab
        ? "Connection created. To receive updates instantly, add a project or group webhook on GitLab (triggers: push events, merge request events, job events):"
        : <>Connection created. To receive updates instantly, add a repository webhook on GitHub (content type <code>application/json</code>; events: pull requests, pushes, statuses, check runs):</>}>
        <p>{created.gitlab ? "URL" : "Payload URL"}: <code className="one-time">{location.origin + created.path}</code></p>
        <p>{created.gitlab ? "Secret token" : "Secret"} (shown once):</p>
        <Secret text={created.secret} />
        <div className="actions"><CopyButton text={created.secret}>Copy secret</CopyButton></div>
        <button className="secondary" onClick={() => { setCreated(undefined); focusSoon("git-connection-name"); }}>Done</button>
      </ShownOnce>}
      {!loading && connections.data && <Form action={action} submit={(f, form) => {
        const baseUrl = val(f, "baseUrl").trim();
        const body = gitlab || kind === "pat"
          ? { name: val(f, "name"), provider, kind: "pat" as const, token: val(f, "token").trim(), ...(baseUrl && { baseUrl }) }
          : { name: val(f, "name"), provider, kind, appId: Number(val(f, "appId")), installationId: Number(val(f, "installationId")), privateKey: val(f, "privateKey"), ...(baseUrl && { baseUrl }) };
        action.run(async () => {
          const res = data(await api.POST("/workspaces/{workspace}/git/connections", { params: { path: { workspace } }, body }));
          setCreated({ path: res.connection.webhookPath, secret: res.webhookSecret, gitlab });
          form.reset();
          await refresh();
        });
      }}>
        <legend>New connection</legend>
        <div className="check-row" role="radiogroup" aria-label="Provider">
          <label className="check"><input type="radio" name="provider" checked={!gitlab} onChange={() => { setProvider("github"); }} /> GitHub</label>
          <label className="check"><input type="radio" name="provider" checked={gitlab} onChange={() => { setProvider("gitlab"); }} /> GitLab</label>
        </div>
        <label className="field"><span>Name</span><input id="git-connection-name" name="name" required maxLength={100} key={provider} defaultValue={gitlab ? "GitLab" : "GitHub"} /></label>
        {!gitlab && <div className="check-row" role="radiogroup" aria-label="Connection type">
          <label className="check"><input type="radio" name="kind" checked={kind === "pat"} onChange={() => { setKind("pat"); }} /> Fine-grained access token</label>
          <label className="check"><input type="radio" name="kind" checked={kind === "app"} onChange={() => { setKind("app"); }} /> GitHub App installation</label>
        </div>}
        {gitlab || kind === "pat"
          ? <label className="field"><span>{gitlab ? "Access token (personal, group, or project; scope read_api, or api to create branches)" : "Token (read-only Contents, Pull requests, Commit statuses)"}</span><input name="token" type="password" required autoComplete="off" /></label>
          : <>
            <label className="field"><span>App ID</span><input name="appId" required inputMode="numeric" pattern="[0-9]+" /></label>
            <label className="field"><span>Installation ID</span><input name="installationId" required inputMode="numeric" pattern="[0-9]+" /></label>
            <TextAreaField label="Private key (PEM)" submit="creates the connection" name="privateKey" required rows={4} spellCheck={false} />
          </>}
        <label className="field"><span>{gitlab ? "API URL (self-managed GitLab only)" : "API URL (GitHub Enterprise Server only)"}</span><input name="baseUrl" type="url" aria-describedby="git-url-hint" /></label>
        <p id="git-url-hint" className="hint">{gitlab ? <>Leave empty for gitlab.com. A self-managed server is like <code>https://gitlab.example.com/api/v4</code>.</>
          : <>Leave empty for github.com. An Enterprise Server is like <code>https://github.example.com/api/v3</code>.</>}</p>
        <FormError />
        <button type="submit" className="secondary">Create connection</button>
      </Form>}
    </section>

    {!loading && <section className="panel" aria-labelledby="git-repos-title">
      <h2 id="git-repos-title">Repositories</h2>
      {repos.error && <LoadFailed inline what="The repositories" error={repos.error} busy={repos.isFetching} onRetry={() => repos.refetch()} />}
      {(repos.data?.length ?? 0) > 0 && <TableScroll label="Mapped repositories" actions cards><table className="issues">
        <thead><tr><th scope="col">Repository</th><th scope="col">Connection</th><th scope="col">Last checked</th>
          <th scope="col">Projects</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{repos.data?.map((r: Repository) => <tr key={r.id}>
          <td><a href={r.htmlUrl} target="_blank" rel="noopener noreferrer">{r.fullName}</a></td>
          <td>{connectionName(r.connectionId)}</td>
          <td className={r.lastError ? "danger" : undefined}>{r.rateLimitedUntil ? `Rate limited until ${when(r.rateLimitedUntil)}` : r.lastError ?? when(r.lastPolledAt)}</td>
          <td><MappedProjects repository={r.fullName} busy={action.busy}
            projects={projects.map((p, i) => ({ id: p.id, key: p.key, name: p.name, loaded: Boolean(mappings[i]?.data), mapped: mappings[i]?.data?.includes(r.id) ?? false }))}
            onChange={(project, mapped) => {
              action.run(async () => {
                const opts = { params: { path: { workspace, project, repository: r.id } } };
                check(mapped ? await api.PUT("/workspaces/{workspace}/projects/{project}/repositories/{repository}", opts)
                  : await api.DELETE("/workspaces/{workspace}/projects/{project}/repositories/{repository}", opts));
                await client.invalidateQueries({ queryKey: key("project", project, "repositories") });
              });
            }} /></td>
          <td><button className="quiet danger" disabled={action.busy} onClick={() => {
            ask({ title: `Remove ${r.fullName}?`, detail: "Its links are removed from Schoty.", action: "Remove" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/git/repositories/{repository}", { params: { path: { workspace, repository: r.id } } }));
                await refresh();
                await client.invalidateQueries({ queryKey: key("project") });
              });
            });
          }}>Remove<span className="visually-hidden"> {r.fullName}</span></button></td>
        </tr>)}</tbody>
      </table></TableScroll>}
      {repos.data && connections.data && (connections.data.length > 0 ? <Form action={action} submit={(f, form) => {
        action.run(async () => {
          // A pasted address works as well as owner/name (Postel's law): "https://github.com/acme/widgets.git" is acme/widgets.
          const fullName = repositoryName(val(f, "fullName"));
          if (!fullName) throw fieldError("Repository needs owner/name, like acme/widgets, or the repository’s address.", "fullName");
          data(await api.POST("/workspaces/{workspace}/git/repositories", { params: { path: { workspace } }, body: { connectionId: val(f, "connection"), fullName } }));
          form.reset();
          await refresh();
        });
      }}>
        <legend>Add a repository</legend>
        {/* Connections are data: a searchable list, the last one used first (choice overload, Parkinson's law). */}
        <label className="field"><span>Connection</span><SearchSelect name="connection" required value={connection || connections.data[0]?.id || ""} onChange={setConnection}
          recentKey={`recent:git-connections:${workspace}`} options={connections.data.map((c) => ({ value: c.id, label: c.name, hint: c.provider === "gitlab" ? "GitLab" : "GitHub" }))} /></label>
        <label className="field"><span>Repository (owner/name, or group/subgroup/project on GitLab)</span><input name="fullName" required autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="git-repo-hint" /></label>
        <p id="git-repo-hint" className="hint">Pasting the repository’s address works too.</p>
        <FormError />
        <button type="submit" className="secondary">Add repository</button>
      </Form> : <p className="muted">A repository is read through a connection. <button type="button" className="link" onClick={() => { focusSoon("git-connection-name"); }}>Create a connection</button> first.</p>)}
      {(repos.data?.length ?? 0) > 0 && <p className="muted">Choose a repository’s projects to link its pull requests and commits to those projects’ issues.</p>}
    </section>}
  </>;
}

/** Whether contributors make branches through a connection, and their names. It has no version to check, so only what was changed here is sent. */
function Branches({ connection: c, action, onSave, onClose }: {
  connection: Connection; action: Action; onSave: (changes: { branchCreation?: boolean; branchTemplate?: string }) => void; onClose: () => void;
}) {
  const form = useChanges({ branchCreation: c.branchCreation, branchTemplate: c.branchTemplate });
  const [unchanged, setUnchanged] = useState(false);
  const set = (change: Partial<typeof form.value>) => { setUnchanged(false); form.set(change); };
  return <Form action={action} submit={() => {
    const { branchCreation, branchTemplate } = form.changes;
    if (branchCreation === undefined && branchTemplate === undefined) { setUnchanged(true); return; }
    onSave({ ...(branchCreation !== undefined && { branchCreation }), ...(branchTemplate !== undefined && { branchTemplate: branchTemplate.trim() }) });
  }}>
    <legend>Branches through {c.name}</legend>
    <label className="check"><input type="checkbox" name="branchCreation" checked={form.value.branchCreation} onChange={(event) => { set({ branchCreation: event.target.checked }); }} autoFocus /> Contributors can create branches from an issue</label>
    <p className="muted">This needs a credential with write access to the repositories.</p>
    <label className="field"><span>Branch name template</span>
      <input name="branchTemplate" value={form.value.branchTemplate} onChange={(event) => { set({ branchTemplate: event.target.value }); }} maxLength={200} aria-describedby={`branch-template-${c.id}`} /></label>
    <p id={`branch-template-${c.id}`} className="hint">Use <code>{"{key}"}</code>; <code>{"{title}"}</code> and <code>{"{type}"}</code> are optional.</p>
    <FormError />
    {unchanged && <p role="status" className="muted">Nothing to save: you have not changed anything.</p>}
    {/* Cancel, then the one primary at the end edge (Jakob's law). */}
    <FormActions onCancel={onClose}><button type="submit">Save branch settings</button></FormActions>
  </Form>;
}

/** The projects a repository's work links to: their keys on a button that opens the list to tick, however many projects there are. */
function MappedProjects({ repository, projects, busy, onChange }: {
  repository: string; projects: { id: string; key: string; name: string; loaded: boolean; mapped: boolean }[]; busy: boolean; onChange: (project: string, mapped: boolean) => void;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const keys = projects.filter((p) => p.mapped).map((p) => p.key).join(", ");
  // Over seven projects, typing narrows the list; the linked ones come first (choice overload, working memory).
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const shown = projects.filter((p) => !wanted || `${p.key} ${p.name}`.toLowerCase().includes(wanted)).sort((a, b) => Number(b.mapped) - Number(a.mapped));
  return <>
    <button ref={anchor} type="button" className="secondary" popoverTarget={id}>{keys || "Choose projects…"}<span className="visually-hidden">{keys && ", projects"} for {repository}</span></button>
    <Popover id={id} anchor={anchor} label={`Projects linked to ${repository}`}>
      {projects.length > 7 && <label className="field"><span>Filter projects</span><input type="search" autoComplete="off" value={filter} onChange={(event) => { setFilter(event.target.value); }} /></label>}
      {shown.map((p) => <label key={p.id} className="check"><input type="checkbox" aria-label={`Link ${repository} to ${p.name}`} checked={p.mapped} aria-disabled={busy || !p.loaded}
        onChange={(event) => { if (!busy && p.loaded) onChange(p.id, event.target.checked); }} /> <code>{p.key}</code> {p.name}</label>)}
      {shown.length === 0 && <p className="muted">No project matches “{filter.trim()}”.</p>}
    </Popover>
  </>;
}
