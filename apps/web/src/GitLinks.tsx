import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, data, message } from "./api.ts";
import { Alert, useAction, val } from "./forms.tsx";
import { useKey, useScope } from "./issues.ts";

type Issue = components["schemas"]["Issue"];
type Link = components["schemas"]["GitLink"];

const stateLabel: Record<NonNullable<Link["state"]>, string> = { open: "Open", draft: "Draft", closed: "Closed", merged: "Merged" };
const checkLabel: Record<components["schemas"]["GitCheck"]["status"], string> = { success: "✓ passed", failure: "✕ failed", pending: "● running" };
const ciLabel: Record<NonNullable<Link["ciStatus"]>, string> = { success: "✓ CI passed", failure: "✕ CI failed", pending: "● CI running" };

function age(at: string) {
  const minutes = Math.round((Date.now() - new Date(at).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${String(hours)} h ago` : new Date(at).toLocaleDateString();
}

/** Pull requests and commits linked to the issue, with CI status and a manual refresh. */
export function GitLinks({ issue }: { issue: Issue }) {
  const { org, projects } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const canEdit = projects.find((p) => p.id === issue.projectId)?.capabilities.mutateIssues ?? false;
  const linksKey = key("issue", issue.id, "git-links");
  const links = useQuery({
    queryKey: linksKey,
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/git-links", { params: { path: { org, issue: issue.id } }, signal })).items,
  });
  const repos = useQuery({
    queryKey: key("project", issue.projectId, "repositories"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/projects/{project}/repositories", { params: { path: { org, project: issue.projectId } }, signal })).items,
  });
  // Nothing to show when the project has no repositories and nothing is linked.
  if (!links.data?.length && !repos.data?.length && !links.error) return null;
  const path = { org, issue: issue.id };

  return <section aria-labelledby="git-title">
    <div className="section-head">
      <h3 id="git-title">Git</h3>
      {(links.data?.length ?? 0) > 0 && <button className="quiet" disabled={action.busy} onClick={() => {
        void action.run(async () => {
          client.setQueryData(linksKey, data(await api.POST("/orgs/{org}/issues/{issue}/git-links/refresh", { params: { path } })).items);
        });
      }}>{action.busy ? "Refreshing…" : "Refresh"}</button>}
    </div>
    {links.error && <Alert>{message(links.error)}</Alert>}
    <Alert>{action.error}</Alert>
    <ul className="records" aria-label="Linked pull requests and commits">{(links.data ?? []).map((link) => <li key={link.id}>
      <p>
        <a href={link.url} target="_blank" rel="noopener noreferrer">
          {link.kind === "pull_request" ? `#${link.remoteId}` : link.remoteId.slice(0, 7)} {link.title}
        </a>
      </p>
      <p className="muted">
        {link.repositoryName}
        {link.state && <> · {stateLabel[link.state]}</>}
        {link.ciStatus && <> · <span className={link.ciStatus === "failure" ? "danger" : undefined}>{ciLabel[link.ciStatus]}</span></>}
        {" · "}<time dateTime={link.refreshedAt} title={new Date(link.refreshedAt).toLocaleString()}>checked {age(link.refreshedAt)}</time>
        {link.ciStale && <> · <span className="danger">CI may be out of date</span></>}
        {link.source === "key" && " · linked by issue key"}
      </p>
      {link.checks.length > 0 && <details className="checks">
        <summary>{link.checks.length === 1 ? "1 check" : `${String(link.checks.length)} checks`}</summary>
        <ul aria-label={`Checks for ${link.kind === "pull_request" ? "#" + link.remoteId : link.remoteId.slice(0, 7)}`}>{link.checks.map((c) => <li key={c.name}>
          <span className={c.status === "failure" ? "danger" : undefined}>{checkLabel[c.status]}</span>{" "}
          {c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.name}</a> : c.name}
        </li>)}</ul>
      </details>}
      {canEdit && <button className="quiet danger" disabled={action.busy} aria-label={`Unlink ${link.kind === "pull_request" ? "pull request #" + link.remoteId : "commit " + link.remoteId.slice(0, 7)}`}
        onClick={() => {
          void action.run(async () => {
            const res = await api.DELETE("/orgs/{org}/issues/{issue}/git-links/{link}", { params: { path: { ...path, link: link.id } } });
            if (!res.response.ok) data(res);
            await links.refetch();
          });
        }}>Unlink</button>}
    </li>)}</ul>
    {links.data?.length === 0 && <p className="muted">Mention {issue.key} in a pull request or commit to link it here.</p>}
    {canEdit && (repos.data?.length ?? 0) > 0 && (adding ? <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const ref = val(fields, "ref").trim().replace(/^#/u, "");
      const body = { repositoryId: val(fields, "repository"), ...(/^\d+$/u.test(ref) ? { pullRequest: Number(ref) } : { commit: ref.toLowerCase() }) };
      void action.run(async () => {
        const res = await api.POST("/orgs/{org}/issues/{issue}/git-links", { params: { path }, body });
        if (res.error?.code === "git_remote_not_found") throw new Error("The Git host has no such pull request or commit, or this connection cannot read it.");
        data(res);
        setAdding(false);
        await links.refetch();
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Repository</span><select name="repository">{repos.data?.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}</select></label>
        <label className="field"><span>Pull request number or commit SHA</span>
          <input name="ref" required pattern="#?[0-9]{1,10}|[0-9a-fA-F]{7,40}" autoComplete="off" data-autofocus /></label>
        <button type="submit">Link</button> <button type="button" className="secondary" onClick={() => { setAdding(false); }}>Cancel</button>
      </fieldset>
    </form> : <button className="secondary" onClick={() => { setAdding(true); }}>Link pull request or commit</button>)}
  </section>;
}
