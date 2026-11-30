import type { components } from "@atlas/sdk";
import { useEffect, useState } from "react";
import type { Me } from "./Auth.tsx";
import { api, check, data, message, pages } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";

type Org = components["schemas"]["Organization"];
type Project = components["schemas"]["Project"];
type Team = components["schemas"]["Team"];

function WorkspaceContents({ org }: { org: Org }) {
  const [view, setView] = useState<{ teams: Team[]; projects: Project[] }>();
  const [failure, setFailure] = useState("");
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string>();
  useEffect(() => {
    const request = new AbortController();
    const params = (cursor?: string) => ({ path: { org: org.id }, query: cursor ? { cursor } : {} });
    void Promise.all([
      pages(async (cursor) => data(await api.GET("/orgs/{org}/teams", { params: params(cursor), signal: request.signal }))),
      pages(async (cursor) => data(await api.GET("/orgs/{org}/projects", { params: params(cursor), signal: request.signal }))),
    ]).then(([teams, projects]) => {
      if (!request.signal.aborted) setView({ teams, projects });
    }, (error: unknown) => {
      if (!request.signal.aborted) setFailure(message(error));
    });
    return () => { request.abort(); };
  }, [org.id, reload]);

  const project = view?.projects.find((p) => p.id === selected);
  return <>
    <aside className="project-index" aria-label="Project navigation">
      <h2>Projects</h2>
      {view?.projects.map((item) => <button key={item.id} type="button" className="project-link"
        aria-current={selected === item.id ? "true" : undefined} onClick={() => { setSelected(item.id); }}>
        <span className="project-key">{item.key}</span><span>{item.name}</span>
      </button>)}
    </aside>
    <article className="workspace-main" id="main-content">
      <h1>{project?.name ?? org.name}</h1>
      {failure && <><Alert>{failure}</Alert><button onClick={() => { setFailure(""); setReload(reload + 1); }}>Retry</button></>}
      {!failure && !view && <p role="status">Loading projects…</p>}
      {view && project && <dl className="project-facts">
        <div><dt>Project key</dt><dd><code>{project.key}</code></dd></div>
        <div><dt>Visibility</dt><dd>{project.visibility === "private" ? "Private" : "Organization"}</dd></div>
        {view.teams.some((team) => team.id === project.owningTeamId) &&
          <div><dt>Owning team</dt><dd>{view.teams.find((team) => team.id === project.owningTeamId)?.name}</dd></div>}
      </dl>}
      {view && !project && <>
        <h2>Projects</h2>
        {view.projects.length === 0 ? <p>No projects are available to this account.</p> :
          <ul className="project-grid">{view.projects.map((item) => <li key={item.id}>
            <button className="project-card" onClick={() => { setSelected(item.id); }}><code>{item.key}</code><strong>{item.name}</strong></button>
          </li>)}</ul>}
      </>}
    </article>
  </>;
}

export function Workspace({ user }: { user: Me }) {
  const [orgs, setOrgs] = useState<Org[]>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const action = useAction();
  const requested = new URLSearchParams(location.search).get("org");
  const org = (requested ? orgs?.find((item) => item.id === requested) : orgs?.[0]);
  useEffect(() => {
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/orgs", {
      params: { query: cursor ? { cursor } : {} }, signal: request.signal,
    }))).then((next) => {
      if (!request.signal.aborted) setOrgs(next);
    }, (reason: unknown) => {
      if (!request.signal.aborted) setError(message(reason));
    });
    return () => { request.abort(); };
  }, [reload]);

  return <div className="shell">
    <header className="toolbar">
      <a className="brand" href="/"><span className="mark" aria-hidden="true">A</span>Atlas</a>
      {orgs && orgs.length > 0 && <label className="switcher"><span>Organization</span>
        <select value={org?.id ?? ""} onChange={(event) => { location.assign("/?org=" + encodeURIComponent(event.target.value)); }}>
          {!org && <option value="" disabled>Choose an organization</option>}
          {orgs.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      <nav aria-label="Account" className="toolbar-actions">
        <a href="/account" title={user.email}>{user.displayName}</a>
        <button className="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
          check(await api.POST("/auth/logout"));
          location.replace("/login");
        })}>Sign out</button>
      </nav>
    </header>
    <Alert>{action.error}</Alert>
    <div className="workspace-layout">
      {org ? <WorkspaceContents key={`${user.id}:${org.id}`} org={org} /> :
        <article className="workspace-main" id="main-content">
          <h1>Workspace</h1>
          <Alert>{error}</Alert>
          {error ? <button onClick={() => { setError(""); setReload(reload + 1); }}>Retry</button> :
            !orgs ? <p role="status">Loading organizations…</p> :
            orgs.length === 0 ? <p>You haven’t joined an organization. <a href="/invite">Accept an invitation</a></p> :
              <p>This organization is unavailable. Choose another organization to continue.</p>}
        </article>}
    </div>
  </div>;
}
