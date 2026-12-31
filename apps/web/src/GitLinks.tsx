import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RequestChanges, useFixable } from "./AgentRuns.tsx";
import { newestRunOn } from "./agents.ts";
import { api, data, message } from "./api.ts";
import { FormActions } from "./Dialog.tsx";
import { Alert, Form, FormError, useAction, val } from "./forms.tsx";
import { agentRunsRead, gitLinksRead, repositoriesRead } from "./issueReads.ts";
import { useKey, useScope } from "./issues.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { counted } from "./naming.ts";
import { formatDate, formatDateTime } from "./time.ts";
import { announce } from "./announce.tsx";
import { Section } from "./ux/Layout.tsx";
import { Button } from "./ux/Button.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";
import { recentIds } from "./ux/remember.ts";
import { tip } from "./tooltip.ts";
import { branchName, gitRef } from "./gitRef.ts";

/** The project's repositories, searchable once they are many, the last one picked first (Laws of UX: choice overload, Parkinson). */
function RepositoryField({ repositories, value, onChange, name, projectId }: {
  repositories: components["schemas"]["ProjectRepository"][]; value: string; onChange: (id: string) => void; name?: string; projectId: string;
}) {
  return <label className="field"><span>Repository</span>
    <SearchSelect name={name} value={value} onChange={onChange} recentKey={`recent:repositories:${projectId}`} options={repositories.map((r) => ({ value: r.id, label: r.fullName }))} />
  </label>;
}

type Issue = components["schemas"]["Issue"];
type Link = components["schemas"]["GitLink"];

const stateLabel: Record<NonNullable<Link["state"]>, string> = { open: "Open", draft: "Draft", closed: "Closed", merged: "Merged" };
const checkLabel: Record<components["schemas"]["GitCheck"]["status"], string> = { success: "passed", failure: "failed", pending: "running" };
const ciLabel: Record<NonNullable<Link["ciStatus"]>, string> = { success: "CI passed", failure: "CI failed", pending: "CI running" };

/**
 * A CI or check result as one tag, the same shape for each outcome (Laws of UX: cognitive bias, similarity): a failure is
 * shown as plainly as a pass, by an icon shape and words as well as its colour, never by colour alone.
 */
const Outcome = ({ status, children }: { status: "success" | "failure" | "pending"; children: string }) =>
  <span className={`ci-outcome ci-${status}`}><span className="ci-mark" aria-hidden="true">{status === "success" ? "✓" : status === "failure" ? "✕" : "●"}</span>{" "}{children}</span>;

const linkName = (link: Link) => link.kind === "pull_request" ? `pull request #${link.remoteId}` : link.kind === "branch" ? `branch ${link.remoteId}` : `commit ${link.remoteId.slice(0, 7)}`;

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
  const [chosen, setRepository] = useState("");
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

  const refreshing = action.busy;
  // Busy at once and in its own width (Doherty): the head's other buttons do not move while it checks.
  const refresh = (links.data?.length ?? 0) > 0 && <Button variant="quiet" busy={refreshing} busyLabel="Refreshing…" onClick={() => {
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
  }}>Refresh</Button>;
  const linkable = canEdit && (repos.data?.length ?? 0) > 0;
  // The repository picked last for this project, else the first (Parkinson's law).
  const repository = (repos.data ?? []).some((r) => r.id === chosen) ? chosen
    : recentIds(`recent:repositories:${issue.projectId}`).find((id) => repos.data?.some((r) => r.id === id)) ?? repos.data?.[0]?.id ?? "";
  // Linking again what was unlinked: the same repository and pull request or commit (a branch cannot be linked by hand).
  const relink = (link: Link) => link.kind === "branch" ? undefined : () => {
    void api.POST("/workspaces/{workspace}/issues/{issue}/git-links", { params: { path },
      body: { repositoryId: link.repositoryId, ...(link.kind === "pull_request" ? { pullRequest: Number(link.remoteId) } : { commit: link.remoteId.toLowerCase() }) } })
      .then(async (result) => { data(result); await links.refetch(); announce(`Linked ${linkName(link)} again.`); })
      .catch((error: unknown) => { announce(`${linkName(link)} could not be linked again. ${message(error)}`, { failure: true }); });
  };

  // One titled section; its tools in its head, the frequent ones first (Laws of UX: chunking, proximity, serial position).
  return <Section level={2} title="Git" id="git-section" actions={<>
    {refresh}
    {linkable && !adding && <button type="button" className="secondary" onClick={() => { setAdding(true); }}>Link pull request or commit</button>}
    {linkable && branching === undefined && <button type="button" className="secondary" onClick={() => { setBranching(repository); }}>Create branch</button>}
  </>}>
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
        {link.ciStatus && <> · <Outcome status={link.ciStatus}>{ciLabel[link.ciStatus]}</Outcome></>}
        {" · "}<time dateTime={link.refreshedAt} {...tip(`Checked ${formatDateTime(link.refreshedAt)}`)}>checked {age(link.refreshedAt)}</time>
        {link.ciStale && <> · <span className="ci-outcome ci-stale"><span className="ci-mark" aria-hidden="true">!</span> CI may be out of date</span></>}
        {link.source === "key" && " · linked by issue key"}
      </p>
      {link.checks.length > 0 && <details className="checks">
        {/* A failed check is counted in the summary, so it is never hidden behind the fold (cognitive bias). */}
        <summary>{counted(link.checks.length, "check")}{link.checks.some((c) => c.status === "failure") && `, ${String(link.checks.filter((c) => c.status === "failure").length)} failed`}</summary>
        <ul aria-label={`Checks for ${link.kind === "pull_request" ? "#" + link.remoteId : link.remoteId.slice(0, 7)}`}>{link.checks.map((c) => <li key={c.name}>
          <Outcome status={c.status}>{checkLabel[c.status]}</Outcome>{" "}
          {c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.name}</a> : c.name}
        </li>)}</ul>
      </details>}
      {canEdit && link.ciStatus === "failure" && link.state !== "merged" && <FixLink issue={issue} link={link} />}
      {canEdit && <button type="button" className="quiet danger" disabled={action.busy} aria-label={`Unlink ${linkName(link)}`}
        onClick={() => {
          void action.run(async () => {
            const res = await api.DELETE("/workspaces/{workspace}/issues/{issue}/git-links/{link}", { params: { path: { ...path, link: link.id } } });
            if (!res.response.ok) data(res);
            await links.refetch();
            // Reversible for a pull request or commit, so no confirmation: the toast's Undo links it again (Tesler, flow).
            announce(`Unlinked ${linkName(link)}.`, { undo: relink(link) });
          });
        }}>Unlink</button>}
    </li>)}</ul>
    {links.data?.length === 0 && <p className="muted">Mention {issue.key} in a pull request or commit to link it here.</p>}
    {linkable && adding && <Form action={action} submit={(fields, form) => {
      // A pull request's or commit's address is taken as well as its number or SHA (Postel's law).
      const ref = gitRef(val(fields, "ref"));
      if (!ref) { action.fail("Enter a pull request number (#123), a commit SHA of 7 to 40 characters, or paste the address of either.", form.querySelector<HTMLElement>("[name=ref]") ?? "ref"); return; }
      const body = { repositoryId: val(fields, "repository"), ...(/^\d+$/u.test(ref) ? { pullRequest: Number(ref) } : { commit: ref.toLowerCase() }) };
      void action.run(async () => {
        const res = await api.POST("/workspaces/{workspace}/issues/{issue}/git-links", { params: { path }, body });
        if (res.error?.code === "git_remote_not_found") throw new Error("The Git host has no such pull request or commit, or this connection cannot read it.");
        data(res);
        setAdding(false);
        await links.refetch();
      });
    }}>
      <RepositoryField repositories={repos.data ?? []} value={repository} onChange={setRepository} name="repository" projectId={issue.projectId} />
      <label className="field"><span id="git-ref-label">Pull request number or commit SHA</span>
        <input name="ref" required autoComplete="off" spellCheck={false} data-autofocus placeholder="#123, a1b2c3d or its address" aria-labelledby="git-ref-label" aria-describedby="git-ref-hint" />
        <span id="git-ref-hint" className="hint">A pasted pull request or commit address works too.</span></label>
      <FormError />
      <FormActions onCancel={() => { setAdding(false); }}><button type="submit">Link</button></FormActions>
    </Form>}
    {linkable && branching !== undefined && <BranchForm issue={issue} repositories={repos.data ?? []} repository={branching} onRepository={setBranching}
      onDone={async (created) => { setBranching(undefined); if (created) await links.refetch(); }} />}
  </Section>;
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
  return <Form action={action} submit={(fields, form) => {
    // Typed or pasted with spaces, the name is made into one a Git host takes instead of being refused (Postel's law).
    const name = branchName(val(fields, "branch"));
    const input = form.querySelector<HTMLInputElement>("[name=branch]");
    if (input && name !== input.value) input.value = name;
    if (enabled && !name) { action.fail("Enter a branch name: letters, digits, dots, underscores, slashes and hyphens.", input ?? "branch"); return; }
    void action.run(async () => {
      const res = await api.POST("/workspaces/{workspace}/issues/{issue}/git-branches", { params: { path: { workspace, issue: issue.id } },
        body: { repositoryId: repository, ...(name && name !== suggestion.data?.name && { name }) } });
      if (res.error?.code === "git_branch_exists") throw new Error("A branch with that name already exists.");
      data(res);
      await onDone(true);
    });
  }}>
    <legend>Create branch</legend>
    <RepositoryField repositories={repositories} value={repository} onChange={onRepository} projectId={issue.projectId} />
    {suggestion.error && <Alert>{message(suggestion.error)}</Alert>}
    {suggestion.data && !enabled && <p className="muted">A workspace admin has not turned on branch creation for this repository’s connection.</p>}
    {suggestion.data && enabled && <label className="field"><span id="git-branch-label">Branch name</span>
      <input name="branch" key={suggestion.data.name} defaultValue={suggestion.data.name} required maxLength={100} aria-labelledby="git-branch-label" aria-describedby="git-branch-hint"
        autoComplete="off" spellCheck={false} data-autofocus />
      <span id="git-branch-hint" className="hint">Spaces become hyphens; letters, digits, dots, underscores, slashes and hyphens are kept.</span></label>}
    <FormError />
    <FormActions onCancel={() => { void onDone(false); }}>{enabled && <button type="submit">Create</button>}</FormActions>
  </Form>;
}
