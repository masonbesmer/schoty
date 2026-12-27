import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RequestChanges, useFixable } from "./AgentRuns.tsx";
import { newestRunOn } from "./agents.ts";
import { api, data, message } from "./api.ts";
import { Alert, Form, FormError, useAction, val } from "./forms.tsx";
import { agentRunsRead, gitLinksRead, repositoriesRead } from "./issueReads.ts";
import { useKey, useScope } from "./issues.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { counted } from "./naming.ts";
import { formatDate, formatDateTime } from "./time.ts";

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
  return hours < 48 ? `${String(hours)} h ago` : formatDate(at);
}

/** Pull requests and commits linked to the issue, with CI status and a manual refresh. */
export function GitLinks({ issue }: { issue: Issue }) {
  const scope = useScope();
  const { workspace, projects } = scope;
  const client = useQueryClient();
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const [branching, setBranching] = useState<string>();
  // What the last Refresh did when it could not check anything (A11-9).
  const [refreshNote, setRefreshNote] = useState("");
  const canEdit = projects.find((p) => p.id === issue.projectId)?.capabilities.mutateIssues ?? false;
  const read = gitLinksRead(scope, issue.id);
  const linksKey = read.queryKey;
  const links = useQuery(read);
  const repos = useQuery(repositoriesRead(scope, issue.projectId));
  const late = useLate("Git links", repos.isPending ? repos : links, !links.data?.length && !repos.data?.length);
  if (late) return late;
  // Nothing to show when the project has no repositories and nothing is linked.
  if (!links.data?.length && !repos.data?.length && !links.error) return null;
  const path = { workspace, issue: issue.id };

  return <section aria-labelledby="git-title">
    <div className="section-head">
      <h3 aria-level={2} id="git-title">Git</h3>
      {(links.data?.length ?? 0) > 0 && <button className="quiet" disabled={action.busy} onClick={() => {
        setRefreshNote("");
        void action.run(async () => {
          const before = new Map((links.data ?? []).map((link) => [link.id, link.refreshedAt]));
          const items = data(await api.POST("/workspaces/{workspace}/issues/{issue}/git-links/refresh", { params: { path } })).items;
          client.setQueryData(linksKey, items);
          // A paused or rate-limited connection keeps the cached values; say so instead of seeming to do nothing (A11-9).
          if (items.length > 0 && items.every((link) => before.get(link.id) === link.refreshedAt)) {
            setRefreshNote("Nothing was checked: the Git connection is paused or rate limited, so the links show their last checked values. An administrator can resume it in Settings › Git.");
          }
        });
      }}>{action.busy ? "Refreshing…" : "Refresh"}</button>}
    </div>
    {links.error && <LoadFailed inline what="The Git links" error={links.error} busy={links.isFetching} onRetry={() => links.refetch()} />}
    <Alert>{action.error}</Alert>
    {refreshNote && <p className="notice" role="status">{refreshNote}</p>}
    <ul className="records" aria-label="Linked pull requests and commits">{(links.data ?? []).map((link) => <li key={link.id}>
      <p>
        <a href={link.url} target="_blank" rel="noopener noreferrer">
          {link.kind === "pull_request" ? `#${link.remoteId} ${link.title}` : link.kind === "branch" ? `Branch ${link.remoteId}` : `${link.remoteId.slice(0, 7)} ${link.title}`}
        </a>
      </p>
      <p className="muted">
        {link.repositoryName}
        {link.state && <> · {stateLabel[link.state]}</>}
        {link.ciStatus && <> · <span className={link.ciStatus === "failure" ? "danger" : undefined}>{ciLabel[link.ciStatus]}</span></>}
        {" · "}<time dateTime={link.refreshedAt} title={formatDateTime(link.refreshedAt)}>checked {age(link.refreshedAt)}</time>
        {link.ciStale && <> · <span className="danger">CI may be out of date</span></>}
        {link.source === "key" && " · linked by issue key"}
      </p>
      {link.checks.length > 0 && <details className="checks">
        <summary>{counted(link.checks.length, "check")}</summary>
        <ul aria-label={`Checks for ${link.kind === "pull_request" ? "#" + link.remoteId : link.remoteId.slice(0, 7)}`}>{link.checks.map((c) => <li key={c.name}>
          <span className={c.status === "failure" ? "danger" : undefined}>{checkLabel[c.status]}</span>{" "}
          {c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.name}</a> : c.name}
        </li>)}</ul>
      </details>}
      {canEdit && link.ciStatus === "failure" && link.state !== "merged" && <FixLink issue={issue} link={link} />}
      {canEdit && <button className="quiet danger" disabled={action.busy} aria-label={`Unlink ${link.kind === "pull_request" ? "pull request #" + link.remoteId : link.kind === "branch" ? "branch " + link.remoteId : "commit " + link.remoteId.slice(0, 7)}`}
        onClick={() => {
          void action.run(async () => {
            const res = await api.DELETE("/workspaces/{workspace}/issues/{issue}/git-links/{link}", { params: { path: { ...path, link: link.id } } });
            if (!res.response.ok) data(res);
            await links.refetch();
          });
        }}>Unlink</button>}
    </li>)}</ul>
    {links.data?.length === 0 && <p className="muted">Mention {issue.key} in a pull request or commit to link it here.</p>}
    {canEdit && (repos.data?.length ?? 0) > 0 && (adding ? <Form action={action} submit={(fields) => {
      const ref = val(fields, "ref").trim().replace(/^#/u, "");
      const body = { repositoryId: val(fields, "repository"), ...(/^\d+$/u.test(ref) ? { pullRequest: Number(ref) } : { commit: ref.toLowerCase() }) };
      void action.run(async () => {
        const res = await api.POST("/workspaces/{workspace}/issues/{issue}/git-links", { params: { path }, body });
        if (res.error?.code === "git_remote_not_found") throw new Error("The Git host has no such pull request or commit, or this connection cannot read it.");
        data(res);
        setAdding(false);
        await links.refetch();
      });
    }}>
      <label className="field"><span>Repository</span><select name="repository">{repos.data?.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}</select></label>
      <label className="field"><span>Pull request number or commit SHA</span>
        <input name="ref" required pattern="#?[0-9]{1,10}|[0-9a-fA-F]{7,40}" autoComplete="off" data-autofocus /></label>
      <FormError />
      <button type="submit">Link</button> <button type="button" className="secondary" onClick={() => { setAdding(false); }}>Cancel</button>
    </Form> : <button className="secondary" onClick={() => { setAdding(true); }}>Link pull request or commit</button>)}
    {canEdit && (repos.data?.length ?? 0) > 0 && (branching === undefined
      ? <button className="secondary" onClick={() => { setBranching(repos.data?.[0]?.id ?? ""); }}>Create branch</button>
      : <BranchForm issue={issue} repositories={repos.data ?? []} repository={branching} onRepository={setBranching}
        onDone={async (created) => { setBranching(undefined); if (created) await links.refetch(); }} />)}
  </section>;
}

/** Beside failed CI: sends an agent back to a pull request that an agent opened (ADR 0199). */
function FixLink({ issue, link }: { issue: Issue; link: Link }) {
  const run = newestRunOn(link.url, useQuery(agentRunsRead(useScope(), issue.id)).data ?? []);
  return useFixable(run) && run ? <RequestChanges run={run} /> : null;
}

/** Creates a branch on the Git host from the connection's template, with a preview. */
function BranchForm({ issue, repositories, repository, onRepository, onDone }: {
  issue: Issue; repositories: components["schemas"]["ProjectRepository"][]; repository: string;
  onRepository: (id: string) => void; onDone: (created: boolean) => Promise<void>;
}) {
  const { workspace } = useScope();
  const key = useKey();
  const action = useAction();
  const suggestion = useQuery({
    queryKey: key("issue", issue.id, "branch", repository),
    enabled: repository !== "",
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/git-branches", {
      params: { path: { workspace, issue: issue.id }, query: { repositoryId: repository } }, signal })),
  });
  const enabled = suggestion.data?.enabled ?? false;
  return <Form action={action} submit={(fields) => {
    const name = val(fields, "branch").trim();
    void action.run(async () => {
      const res = await api.POST("/workspaces/{workspace}/issues/{issue}/git-branches", { params: { path: { workspace, issue: issue.id } },
        body: { repositoryId: repository, ...(name && name !== suggestion.data?.name && { name }) } });
      if (res.error?.code === "git_branch_exists") throw new Error("A branch with that name already exists.");
      data(res);
      await onDone(true);
    });
  }}>
    <legend>Create branch</legend>
    <label className="field"><span>Repository</span><select value={repository} onChange={(e) => { onRepository(e.target.value); }}>
      {repositories.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}</select></label>
    {suggestion.error && <Alert>{message(suggestion.error)}</Alert>}
    {suggestion.data && !enabled && <p className="muted">A workspace admin has not turned on branch creation for this repository’s connection.</p>}
    {suggestion.data && enabled && <label className="field"><span>Branch name</span>
      <input name="branch" key={suggestion.data.name} defaultValue={suggestion.data.name} required maxLength={100}
        pattern="[A-Za-z0-9._\/\-]+" title="Letters, digits, dots, underscores, slashes and hyphens" autoComplete="off" spellCheck={false} data-autofocus /></label>}
    <FormError />
    {enabled && <button type="submit">Create</button>}{" "}
    <button type="button" className="secondary" onClick={() => { void onDone(false); }}>Cancel</button>
  </Form>;
}
