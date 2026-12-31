import { useQuery } from "@tanstack/react-query";
import { AgentCall, hasRedacted } from "./AgentCall.tsx";
import { ask } from "./confirm.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { EmptyState } from "./EmptyState.tsx";
import { useEffect, useId, useState } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { prefilled, approvalExpiry, approvalKindLabel, byExpiry, canDelete, canFollowUp, cancelEffect, decisionEffect, isHttps, waitsForPerson, newestRunOn, planOf, questionOf, repeatsCall, runStateLabel, runTone, visibleText, useAgentProfiles, useIssuesAwaitingApproval, usePendingApprovals, usePipelines, type AgentRun, type Approval, type Plan, type PlanGrant, type RunTone } from "./agents.ts";
import { announce } from "./announce.tsx";
import { api, check, data, message, versionTag } from "./api.ts";
import { Alert, Form, FormError, TextAreaField, useAction, val } from "./forms.tsx";
import { isSubmitChord } from "./keyboard.ts";
import { focusAfter, nextRow } from "./focus.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { LoadMore } from "./LoadMore.tsx";
import { agentRunsRead, gitLinksRead, repositoriesRead } from "./issueReads.ts";
import { useLate } from "./late.tsx";
import { isWorkspaceAdmin, statusName, useKey, useRefresh, useScope, useTypesOf, type Issue } from "./issues.ts";
import { money } from "./admin/AI.tsx";
import { useMay } from "./may.ts";
import { useStreamStatus } from "./realtime.tsx";
import { href, follow, navigate } from "./route.ts";
import { useLookups } from "./settled.ts";
import { WarningIcon } from "./icons/approvals.tsx";
import { formatDateTime } from "./time.ts";
import "./css/lists.css";
import "./css/feeds.css";
import { TableScroll } from "./Table.tsx";
import { InfoTip } from "./Tip.tsx";
import { Marker, MoreMenu, SearchSelect, SkeletonList, useRecent, type MoreItem } from "./ux/index.ts";
import { Section } from "./ux/Layout.tsx";

const holdsLease = (s: AgentRun["state"]) => s === "leased" || s === "running" || s === "waiting_approval";

/** An agent profile as a choice: its name, and whether a run of it waits for a start approval. */
const agentOption = (p: { id: string; displayName: string; startApproval: boolean }) => ({ value: p.id, label: `${p.displayName}${p.startApproval ? " (needs start approval)" : ""}` });
/** Issue › Agent runs (ADR 0046): queue a run and follow its state and pull request. */
export function IssueAgentRuns({ issue }: { issue: Issue }) {
  const scope = useScope();
  const { workspace } = scope;
  const [open, setOpen] = useState(false);
  const { edit } = useMay(issue.projectId);
  const runs = useQuery({ ...agentRunsRead(scope, issue.id), refetchInterval: usePoll() });
  const profiles = useAgentProfiles(edit);
  const canRun = (profiles.data ?? []).length > 0 && edit;
  const late = useLate("agent runs", edit && profiles.isPending ? profiles : runs, !canRun && (runs.data?.length ?? 0) === 0);
  if (late) return late;
  if (!canRun && (runs.data?.length ?? 0) === 0) return null; // like AI assist: nothing to show without agents
  // A titled section like its neighbours in the issue view, Run agent at the end of its head (Laws of UX: similarity, proximity).
  return <Section level={2} title="Agent runs" headingId="agent-runs-title" className="issue-agent-runs"
    actions={canRun && <button type="button" className="secondary" onClick={() => { setOpen(true); }}>Run agent</button>}>
    {runs.error && <LoadFailed inline what="Agent runs" error={runs.error} busy={runs.isFetching} onRetry={runs.refetch} />}
    {(runs.data?.length ?? 0) > 0 && <ul className="plain" aria-label="Agent runs">{runs.data?.map((run) => <li key={run.id} className="agent-run">
      <span>{waitsForPerson(run) && canRun && <><Marker tone="attention">Waiting for you</Marker> </>}<span className="avatar-dot" style={{ background: run.avatarColor }} aria-hidden="true" /><strong>{run.agentName}</strong> · {run.pipelineName} v{run.pipelineVersion}{run.followUpOf && ", follow-up"}: <RunState run={run} />
        {isHttps(run.pullRequestUrl) && <> · <a href={run.pullRequestUrl} target="_blank" rel="noreferrer">Pull request #{run.pullRequestNumber}</a></>}
        {run.error && <span className="muted"> — {run.error}</span>}
        {" · "}<a href={href({ workspace, page: "agents", item: run.id })} onClick={(e) => { follow(e, { workspace, page: "agents", item: run.id }); }}>
          Details<span className="visually-hidden"> of the run of {run.pipelineName}</span></a></span>
      {canRun && <RunControls run={run} fix={newestRunOn(run.pullRequestUrl, runs.data)?.id === run.id} />}
    </li>)}</ul>}
    {runs.data?.length === 0 && <EmptyState className="compact section-empty" icon="agents" title="No agent has worked on this issue yet.">Run agent, above, hands it to one; its runs and what they need from you are listed here.</EmptyState>}
    {open && <RunAgentDialog issue={issue} onClose={() => { setOpen(false); }} />}
  </Section>;
}

/** Refetch interval when the event stream is not live (polling fallback). */
export function usePoll(): number | false {
  return useStreamStatus() === "live" ? false : 10_000;
}

/** The status category icon for a run or stage tone; a failure takes the canceled mark in the danger colour, a lost run the warning triangle. */
export function ToneIcon({ tone }: { tone: RunTone }) {
  return tone === "warn" ? <WarningIcon /> : <StatusIcon category={tone === "failed" ? "canceled" : tone} />;
}

/** State lozenge with the stale, budget and cost flags, worded and drawn as in the Agents list; text, not color, carries the meaning. */
export function RunState({ run, cost = true }: { run: AgentRun; cost?: boolean }) {
  return <>
    <span className={`lozenge tone-${runTone[run.state]}`}><ToneIcon tone={runTone[run.state]} /><span className={`run-state run-${run.state}`}>{runStateLabel[run.state]}</span></span>
    <RunFlags run={run} cost={cost} />
  </>;
}

/**
 * What is wrong with a run, the same words and mark wherever a run is shown (similarity, mental model): a warning icon and
 * words, never colour alone. Each flag is preceded by a space, so it reads apart from what stands before it.
 */
export function RunFlags({ run, cost = true }: { run: Pick<AgentRun, "stale" | "budgetBreached" | "costUnknown">; cost?: boolean }) {
  return <>
    {run.stale && <> <span className="flag warn"><WarningIcon />No heartbeat</span></>}
    {run.budgetBreached && <> <span className="flag danger"><WarningIcon />Budget exceeded</span></>}
    {cost && run.costUnknown && !run.budgetBreached && <> <InfoTip className="flag" text="Usage was reported without a cost, so money limits cannot be checked for it.">Cost unknown</InfoTip></>}
  </>;
}

/**
 * For people who can edit issues in the run's project (Hick's law, Von Restorff effect, Fitts's law). What moves the run on
 * stands in view: Request changes to its pull request (with `fix`) and Requeue for a failed or lost run; with `primary`, Requeue
 * is the view's one filled button. Cancel and Delete (ADR 0203) end or remove something: when one of them is the only action it
 * stands alone as a quiet danger button; beside other actions they wait in the run's "…" menu, apart from what is recommended.
 * Each asks first, naming the run and what it costs.
 */
export function RunControls({ run, fix = true, onDeleted, primary = false }: { run: AgentRun; fix?: boolean; onDeleted?: () => void; primary?: boolean }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const control = (op: "cancel" | "requeue") => {
    void action.run(async () => {
      const path = { workspace, agentRun: run.id };
      data(op === "cancel" ? await api.POST("/workspaces/{workspace}/agent-runs/{agentRun}/cancel", { params: { path } })
        : await api.POST("/workspaces/{workspace}/agent-runs/{agentRun}/requeue", { params: { path } }));
      await refresh();
      announce(op === "cancel" ? `Asked the agent to stop the run of ${run.pipelineName} on ${run.issueKey}.` : `Requeued the run of ${run.pipelineName} on ${run.issueKey}.`);
    });
  };
  const remove = (from: Element | undefined) => {
    const next = nextRow(from);
    void action.run(async () => {
      check(await api.DELETE("/workspaces/{workspace}/agent-runs/{agentRun}", { params: { path: { workspace, agentRun: run.id } } }));
      announce("Run deleted.");
      if (onDeleted) onDeleted();
      else focusAfter(next, "agent-runs-title");
      await refresh();
    });
  };
  const askCancel = () => {
    ask({ title: `Cancel the run of ${run.pipelineName} on ${run.issueKey}?`, action: "Cancel run", dismiss: "Keep it", detail: cancelEffect(run.state) }, () => { control("cancel"); });
  };
  const askDelete = () => {
    // Where focus goes once the run is gone is read now, from the row of the control that asked (the "…" menu gives focus back to its button).
    const from = document.activeElement ?? undefined;
    ask({ title: `Delete the run of ${run.pipelineName} on ${run.issueKey}?`, action: "Delete run", dismiss: "Keep it",
      detail: "Its activity, decisions and usage are deleted for good. The issue, any pull request and what it counted against budgets stay." }, () => { remove(from); });
  };
  const deletable = useMay(run.projectId).manage && canDelete(run);
  const cancelable = run.state === "queued" || run.state === "ready" || run.state === "unknown" || holdsLease(run.state);
  const requeueable = run.state === "failed" || run.state === "unknown";
  const fixable = useFixable(run) && fix;
  if (!cancelable && !requeueable && !fixable && !deletable) return null;
  const forward = fixable || requeueable;
  const risky: MoreItem[] = [
    ...cancelable ? [{ label: "Cancel run…", run: askCancel, danger: true, disabled: action.busy }] : [],
    ...deletable ? [{ label: "Delete run…", run: askDelete, danger: true, disabled: action.busy }] : [],
  ];
  return <span className="actions run-controls">
    {fixable && <RequestChanges run={run} />}
    {requeueable && <button type="button" className={primary && !fixable ? "primary" : "secondary"} disabled={action.busy} onClick={() => { control("requeue"); }}>Requeue<span className="visually-hidden"> run of {run.pipelineName}</span></button>}
    {forward && risky.length > 0 && <MoreMenu label={`More actions for the run of ${run.pipelineName}`} items={risky} />}
    {!forward && cancelable && <button className="quiet danger run-cancel" disabled={action.busy} onClick={askCancel}>Cancel<span className="visually-hidden"> run of {run.pipelineName}</span></button>}
    {!forward && deletable && <button className="quiet danger run-cancel" disabled={action.busy} onClick={askDelete}>Delete<span className="visually-hidden"> run of {run.pipelineName}</span></button>}
    <Alert>{action.error}</Alert>
  </span>;
}

/** Whether an agent can be sent back to the run's pull request, as far as the issue's runs and Git links tell. */
export function useFixable(run: AgentRun | undefined): boolean {
  const scope = useScope();
  const enabled = isHttps(run?.pullRequestUrl);
  const runs = useQuery({ ...agentRunsRead(scope, run?.issueId ?? ""), enabled });
  const links = useQuery({ ...gitLinksRead(scope, run?.issueId ?? ""), enabled });
  // A list that failed to load hides nothing: the server refuses what it must.
  return run !== undefined && !runs.isPending && !links.isPending && canFollowUp(run, runs.data ?? [], links.data ?? []);
}

/** Sends an agent back to the run's pull request (ADR 0199), or for a new one once that is merged (ADR 0207). */
export function RequestChanges({ run }: { run: AgentRun }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="secondary" onClick={() => { setOpen(true); }}>Request changes<span className="visually-hidden"> to pull request #{run.pullRequestNumber}</span></button>
    {open && <RequestChangesDialog run={run} onClose={() => { setOpen(false); }} />}
  </>;
}

function RequestChangesDialog({ run, onClose }: { run: AgentRun; onClose: () => void }) {
  const scope = useScope();
  const { workspace, role } = scope;
  const [refusedBy, setRefusedBy] = useState<string>();
  const refresh = useRefresh();
  const action = useAction();
  const agents = useAgentProfiles();
  const link = useQuery(gitLinksRead(scope, run.issueId)).data?.find((item) => item.url === run.pullRequestUrl);
  const merged = link?.state === "merged";
  const failed = merged ? [] : link?.checks.filter((check) => check.status === "failure") ?? [];
  const profiles = (agents.data ?? []).filter((p) => p.enabled && p.serviceIdentityActive);
  const same = profiles.some((p) => p.id === run.agentProfileId) ? run.agentProfileId : undefined;
  const [agent, setAgent] = useState<string>();
  return <Dialog title={`Request changes to pull request #${String(run.pullRequestNumber)}`} context={`${run.issueKey} ${run.issueTitle}`} onClose={onClose}>
    <Form action={action} submit={(f) => {
      void action.run(async () => {
        const instructions = val(f, "instructions").trim();
        const result = await api.POST("/workspaces/{workspace}/agent-runs/{agentRun}/follow-ups", { params: { path: { workspace, agentRun: run.id } },
          body: { agentProfileId: val(f, "agentProfileId"), ...(instructions && { instructions }), followCi: f.has("followCi") } });
        setRefusedBy(result.error?.budgetId);
        data(result);
        await refresh();
        announce(`An agent was asked for changes to pull request #${String(run.pullRequestNumber)}.`);
        onClose();
      });
    }}>
      <p>{merged ? "This pull request is merged, so the agent starts from the default branch and opens a new pull request with your changes."
        : "The agent goes on with the pull request’s branch and pushes its changes there."} It reads the issue and your instructions as untrusted input.</p>
      {failed.length > 0 ? <p>Failed {failed.length === 1 ? "check" : "checks"}: {failed.map((check, i) => <span key={check.name}>{i > 0 && ", "}
        {isHttps(check.url) ? <a href={check.url} target="_blank" rel="noreferrer">{check.name}</a> : check.name}</span>)}</p>
        : !merged && <p className="muted">Schoty knows of no failed check on it, so say what to change.</p>}
      {agents.error && <LoadFailed inline what="The agents" error={agents.error} busy={agents.isFetching} onRetry={agents.refetch} />}
      {agents.data && profiles.length === 0 && <p className="notice">No enabled agent profiles. A workspace admin adds them in settings.</p>}
      {/* Drawn once the agents are known, so that it opens on the one that did the work, marked recommended (Tesler's law, Hick's law). */}
      {agents.data && <SearchSelect label="Agent" name="agentProfileId" required value={agent ?? same ?? profiles[0]?.id ?? ""} onChange={setAgent}
        recentKey={`recent:run-agent:${workspace}`} recommended={same} placeholder="Choose an agent" options={profiles.map(agentOption)} />}
      <TextAreaField label={`What should change?${failed.length > 0 ? " (optional)" : ""}`} submit="starts the agent" name="instructions" rows={4} maxLength={8000}
        required={failed.length === 0} data-autofocus />
      <FollowCI on={run.followCi} />
      <FormError />
      {refusedBy && isWorkspaceAdmin(role) && <BudgetLeft id={refusedBy} />}
      <DialogActions><button type="submit" className="primary" disabled={profiles.length === 0}>Start agent</button></DialogActions>
    </Form>
  </Dialog>;
}

/** For an admin, how much of the budget that refused a run is spent, and where to change it (P23-010). */
function BudgetLeft({ id }: { id: string }) {
  const { workspace } = useScope();
  const budget = useQuery({
    queryKey: useKey()("admin", "budgets"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/budgets", { params: { path: { workspace } }, signal })).items,
  }).data?.find((item) => item.id === id);
  const to = { workspace, settings: "budgets" };
  return <p className="muted" role="note">{budget && <>Spent {[
    ...(budget.limitMinor !== undefined ? [`${money(budget.spentMinor, budget.currency)} of ${money(budget.limitMinor, budget.currency)}`] : []),
    ...(budget.limitTokens !== undefined ? [`${budget.spentTokens.toLocaleString()} of ${budget.limitTokens.toLocaleString()} tokens`] : []),
  ].join(" and ")}, open reservations included. </>}<a href={href(to)} onClick={(event) => { follow(event, to); }}>Open Settings › Budgets</a></p>;
}

/** Opt-in: the agent stays with its pull request until the checks pass (ADR 0199). */
function FollowCI({ on = false }: { on?: boolean }) {
  const hint = useId();
  return <>
    <label className="check"><input type="checkbox" name="followCi" defaultChecked={on} aria-describedby={hint} /> Follow CI and fix failed checks</label>
    <p id={hint} className="muted">The same agent session waits for the pull request’s checks and is sent back to those that fail, a few times at most. The run stays open until then.</p>
  </>;
}

function RunAgentDialog({ issue, onClose }: { issue: Issue; onClose: () => void }) {
  const scope = useScope();
  const { workspace, role } = scope;
  // Without a repository there is no pull request to follow.
  const repositories = useQuery(repositoriesRead(scope, issue.projectId)).data ?? [];
  const [refusedBy, setRefusedBy] = useState<string>();
  const refresh = useRefresh();
  const action = useAction();
  const agents = useAgentProfiles();
  const published = usePipelines(issue.projectId);
  const profiles = (agents.data ?? []).filter((p) => p.enabled && p.serviceIdentityActive);
  const pipelines = (published.data ?? []).filter((p) => p.publishedVersion !== undefined);
  // What was run last starts chosen and is marked recommended (Parkinson's law, Hick's law); a long list is searchable (choice overload).
  const agentKey = `recent:run-agent:${workspace}`, pipelineKey = `recent:run-pipeline:${issue.projectId}`;
  const [usedAgents, addAgent] = useRecent(agentKey, 5);
  const [usedPipelines, addPipeline] = useRecent(pipelineKey, 5);
  const [agent, setAgent] = useState<string>();
  const [pipeline, setPipeline] = useState<string>();
  const suggestedAgent = prefilled(usedAgents, profiles), suggestedPipeline = prefilled(usedPipelines, pipelines);
  const chosenAgent = agent ?? suggestedAgent, chosenPipeline = pipeline ?? suggestedPipeline;
  return <Dialog title="Run agent" context={`${issue.key} ${issue.title}`} onClose={onClose}>
    <Form action={action} submit={(f) => {
      void action.run(async () => {
        const agentProfileId = val(f, "profile"), pipelineId = val(f, "pipeline");
        const result = await api.POST("/workspaces/{workspace}/issues/{issue}/agent-runs", { params: { path: { workspace, issue: issue.id } },
          body: { agentProfileId, pipelineId, followCi: f.has("followCi") } });
        setRefusedBy(result.error?.budgetId);
        const queued = data(result);
        addAgent(agentProfileId);
        addPipeline(pipelineId);
        await refresh();
        onClose();
        // The run is confirmed with the way to it (Flow, peak-end rule), not a dialog that just closes.
        const name = pipelines.find((p) => p.id === pipelineId)?.name ?? "the pipeline";
        const waits = profiles.find((p) => p.id === agentProfileId)?.startApproval;
        announce(`Queued ${name} on ${issue.key}.${waits ? " It waits for its start approval." : ""}`,
          { action: { label: "View run", run: () => { navigate({ workspace, page: "agents", item: queued.id }); } } });
      });
    }}>
      {agents.error && <LoadFailed inline what="The agents" error={agents.error} busy={agents.isFetching} onRetry={agents.refetch} />}
      {published.error && <LoadFailed inline what="The pipelines" error={published.error} busy={published.isFetching} onRetry={published.refetch} />}
      {agents.data && profiles.length === 0 && <p className="notice">No enabled agent profiles. A workspace admin adds them in settings.</p>}
      {published.data && pipelines.length === 0 && <p className="notice">This project has no published pipelines. A project manager publishes them in project settings.</p>}
      <SearchSelect label="Agent" name="profile" required value={chosenAgent} onChange={setAgent} recentKey={agentKey} recommended={suggestedAgent || undefined}
        placeholder={agents.data ? "Choose an agent" : "Loading agents…"} options={profiles.map(agentOption)} />
      <SearchSelect label="Pipeline" name="pipeline" required value={chosenPipeline} onChange={setPipeline} recentKey={pipelineKey} recommended={suggestedPipeline || undefined}
        placeholder={published.data ? "Choose a pipeline" : "Loading pipelines…"} options={pipelines.map((p) => ({ value: p.id, label: `${p.name} (version ${String(p.publishedVersion)})` }))} />
      {repositories.length > 0 && <FollowCI />}
      <p className="muted">The agent reads this issue as untrusted input and acts as its service identity.</p>
      <FormError />
      {refusedBy && isWorkspaceAdmin(role) && <BudgetLeft id={refusedBy} />}
      <DialogActions><button type="submit" className="primary" disabled={profiles.length === 0 || pipelines.length === 0}>Queue run</button></DialogActions>
    </Form>
  </Dialog>;
}

/**
 * Approvals (ADR 0167): a count of what waits, then two bordered groups: agent requests first (they expire and hold a run),
 * then issues waiting for the person's workflow approval. The page waits as one (ADR 0185): the summary and the groups come
 * together once both lists, and the names of the issues' statuses, have answered or failed, so nothing on it moves.
 */
export function Approvals() {
  const { workspace } = useScope();
  const list = usePendingApprovals();
  const issues = useIssuesAwaitingApproval();
  const now = useNow();
  // In the order they run out, as of when the list came: a request that expires while someone reads the page keeps its place.
  const requests = byExpiry(list.data ?? [], list.dataUpdatedAt);
  const waiting = issues.data?.pages.flatMap((page) => page.items) ?? [];
  const soon = requests.filter((a) => approvalExpiry(a.expiresAt, now).soon).length;
  const expired = requests.filter((a) => approvalExpiry(a.expiresAt, now).expired).length;
  const names = useTypesOf([...new Set(waiting.map((issue) => issue.projectId))]);
  // Only the first wait hides the page: a list that is asked for again later must not take away a half-written answer.
  const { settled } = useLookups([list, issues, ...names]);
  // Shaped like the groups to come, so nothing moves when they arrive (Doherty threshold).
  if (!settled) return <div className="feed-page"><SkeletonList tall rows={4} label="Loading approvals…" /></div>;
  const loaded = list.data && issues.data;
  return <div className="feed-page">
    {loaded && requests.length + waiting.length > 0 && <div className="feed-head"><p className="plan-summary">
        <span><strong>{requests.length}</strong> agent {requests.length === 1 ? "request" : "requests"}</span>
        {soon > 0 && <span className="attention"><WarningIcon /><strong>{soon}</strong> {soon === 1 ? "expires" : "expire"} within the hour</span>}
        {expired > 0 && <span><strong>{expired}</strong> expired</span>}
        <span><strong>{waiting.length}{issues.hasNextPage ? "+" : ""}</strong> {waiting.length === 1 ? "issue" : "issues"} to approve</span>
    </p></div>}
    {/* One sentence when there is nothing at all, not one per group (P04-014); a calm end with the way on (peak-end rule). */}
    {loaded && requests.length + waiting.length === 0 ? <EmptyState icon="approvals" title="Nothing waits for your approval."
      action={<a className="button secondary" href={href({ workspace, page: "agents" })} onClick={(event) => { follow(event, { workspace, page: "agents" }); }}>See agent runs</a>}>
      You are all caught up. Requests from agents, and issues whose next step needs an approval you can give, show here.
    </EmptyState> : <>
    <section aria-labelledby="approvals-title" className="plan-group feed-group">
      <h2 id="approvals-title" className="plan-group-head"><NavIcon name="agents" /><span>Agent requests</span> {list.data && <span className="count">{requests.length}</span>}</h2>
      {list.error && <LoadFailed what="Agent requests" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
      {list.isPending && <SkeletonList tall rows={2} label="Loading agent requests…" />}
      {list.data?.length === 0 && <p className="feed-empty">No agent waits for your approval.</p>}
      {requests.length > 0 && <ul className="approval-list" aria-label="Pending approvals">{requests.map((a) => <ApprovalItem key={a.id} approval={a} />)}</ul>}
    </section>
    <IssuesAwaitingApproval list={issues} />
    </>}
  </div>;
}

/** Approve records the person's approval of the issue's current status, with If-Match. */
function IssuesAwaitingApproval({ list }: { list: ReturnType<typeof useIssuesAwaitingApproval> }) {
  const { workspace, projects } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const shown = [...new Set(items.map((issue) => issue.projectId))];
  const types = useTypesOf(shown);
  const approve = (issue: Issue, button: HTMLElement) => {
    const next = nextRow(button);
    void action.run(async () => {
      const result = await api.POST("/workspaces/{workspace}/issues/{issue}/approvals", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version) } },
      });
      await refresh();
      if (result.response.status === 412) throw new Error(`${issue.key} changed since this list loaded. It has been refreshed; open it to check before approving.`);
      data(result);
      // Taken back as easily as given: the approval is withdrawn (Tesler's law, Flow).
      announce(`Approved ${issue.key}.`, { undo: () => {
        void api.DELETE("/workspaces/{workspace}/issues/{issue}/approvals/mine", { params: { path: { workspace, issue: issue.id } } }).then((answer) => {
          data(answer);
          announce(`Withdrew your approval of ${issue.key}.`);
          return refresh();
        }).catch((error: unknown) => { announce(`Could not withdraw the approval of ${issue.key}: ${message(error)}`, { failure: true }); });
      } });
      focusAfter(next, "issue-approvals-title");
    });
  };
  return <section aria-labelledby="issue-approvals-title" className="plan-group feed-group">
    <h2 id="issue-approvals-title" className="plan-group-head"><NavIcon name="approvals" /><span>Issues waiting for your approval</span> {list.data && <span className="count">{items.length}{list.hasNextPage ? "+" : ""}</span>}</h2>
    {items.length > 0 && <p className="feed-note">Workflow steps that need approvals you can give. Approving counts for the issue’s current status only,
      and only for someone else’s move: an issue you move yourself needs approvals from other people.</p>}
    {list.error && <LoadFailed what="Issues waiting for your approval" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
    {list.isPending && <SkeletonList tall rows={2} label="Loading issues…" />}
    {list.data && items.length === 0 && <p className="feed-empty">No issue waits for your approval.</p>}
    <Alert>{action.error}</Alert>
    {items.length > 0 && <ul className="feed-rows" aria-label="Issues waiting for your approval">{items.map((issue) => {
      const to = { workspace, project: issue.projectId, issue: issue.key };
      return <li key={issue.id} className="feed-row">
        <div className="feed-main">
          <a className="feed-title" href={href(to)} onClick={(event) => { follow(event, to); }}>{issue.title}</a>
          <p className="feed-sub"><Marker tone="attention">Waiting for you</Marker><span className="feed-key">{issue.key}</span>{/* What an approval counts for. */}
            <span>Status: <strong>{statusName(types[shown.indexOf(issue.projectId)]?.data, issue)}</strong></span><span>{projects.find((project) => project.id === issue.projectId)?.name}</span></p>
        </div>
        <div className="feed-aside">
          <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { approve(issue, event.currentTarget); }}>Approve<span className="visually-hidden"> {issue.key}</span></button>
        </div>
      </li>;
    })}</ul>}
    <LoadMore query={list} rows="[aria-labelledby=issue-approvals-title] .feed-title" className="secondary feed-more" />
  </section>;
}

/**
 * The current time, ticking every `every` milliseconds (a minute by default) so an approval's "Expires in" or a run's
 * elapsed time stays true while the page is open. `on` false stops the clock (a run that ended).
 */
export function useNow(every = 60_000, on = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const timer = window.setInterval(() => { setNow(Date.now()); }, every);
    return () => { window.clearInterval(timer); };
  }, [every, on]);
  return now;
}

/**
 * One pending approval as a card: what will happen as the headline, who asked, the kind and the expiry as a muted line,
 * the payload and its hash behind "Technical details", and the decision at the foot.
 */
export function ApprovalItem({ approval: a }: { approval: Approval }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [comment, setComment] = useState("");
  const [answer, setAnswer] = useState("");
  const [changing, setChanging] = useState<HTMLElement>();
  const now = useNow();
  const question = a.kind === "question" ? questionOf(a) ?? a.summary : undefined;
  const permission = a.kind === "permission";
  const decide = (approve: boolean, button: HTMLElement) => {
    // The decided card goes: focus moves to the next request, else to the group's heading (P04-006).
    const next = nextRow(button, ".approval-card", ".approval-headline");
    void action.run(async () => {
      const params = { path: { workspace, approval: a.id } };
      const body = { ...(comment.trim() ? { comment: comment.trim() } : {}), ...(question !== undefined && approve ? { answer: answer.trim() } : {}) };
      data(approve ? await api.POST("/workspaces/{workspace}/approvals/{approval}/approve", { params, body })
        : await api.POST("/workspaces/{workspace}/approvals/{approval}/reject", { params, body }));
      await refresh();
      announce(question !== undefined ? approve ? `Answered the question on ${a.issueKey}.` : `Stopped the run on ${a.issueKey}.`
        : `${approve ? permission ? "Allowed one call" : "Approved" : permission ? "Denied the call" : "Rejected"} for ${a.issueKey}.`);
      focusAfter(next, "approvals-title");
    });
  };
  const plan = a.kind === "plan" ? planOf(a) : undefined;
  const label = question !== undefined ? `Question for ${a.issueKey}` : `${approvalKindLabel[a.kind]} approval for ${a.issueKey}`;
  const issue = { workspace, project: a.projectId, issue: a.issueId };
  const key = <a href={href(issue)} onClick={(e) => { follow(e, issue); }}>{a.issueKey}</a>;
  const agent = a.agentName ?? "an agent";
  const expiry = approvalExpiry(a.expiresAt, now);
  const effect = decisionEffect(a);
  const yes = question !== undefined ? "Send answer" : permission ? "Allow once" : "Approve";
  const no = question !== undefined ? "Stop the run" : permission ? "Deny" : "Reject";
  // The agent's own words, apart from what it asked for: a start has none, a plan and a question carry theirs in the payload.
  const words = a.kind === "start" || plan || question !== undefined || repeatsCall(a) ? undefined : a.summary;
  return <li className="approval-card">
    <article aria-label={label}>
      <h3 className="approval-headline">{headline(a)} {key}</h3>
      <p className="approval-meta">
        {!expiry.expired && <span><Marker tone="attention">Waiting for you</Marker></span>}
        <span>{a.kind === "start" ? `Runs as ${agent}` : `Asked by ${agent}`}</span>
        <span>{approvalKindLabel[a.kind]}{a.kind !== "question" && " approval"}{a.stageId && a.kind !== "stage" && <>, stage <code>{a.stageId}</code></>}</span>
        <span className={expiry.soon ? "approval-expiry soon" : "approval-expiry"}>{expiry.soon && <WarningIcon />}
          <time dateTime={a.expiresAt}>{expiry.text}</time>
          <span className="visually-hidden"> ({formatDateTime(a.expiresAt)})</span></span>
      </p>
      {question !== undefined ? <>
        <p className="muted">The agent asks (its text is untrusted):</p>
        <pre className="release-notes" tabIndex={0} aria-label={`Question text for ${a.issueKey}`}>{question}</pre>
        {questionOf(a) === undefined && <AgentCall approval={a} label={a.issueKey} />}
      </> : plan ? <PlanView plan={plan} label={a.issueKey} /> : a.kind !== "start" && <AgentCall approval={a} label={a.issueKey} />}
      {words !== undefined && <div className="approval-words">
        <p className="approval-label">In the agent’s own words (not checked)</p>
        <blockquote>{visibleText(words)}</blockquote>
      </div>}
      {plan && a.mergePolicy === "auto" && <p className="notice warning" role="note"><WarningIcon /> This agent’s pull requests merge automatically once the repository’s checks and branch protection allow: approving the plan may let its code land without anyone reading the diff.</p>}
      {permission && <p className="muted approval-note">The agent asks to make this one call outside its approved plan.</p>}
      {/* What each answer does, side by side and in the same words (cognitive bias): no is as plain as yes. */}
      {!expiry.expired && <dl className="approval-effect">
        <div><dt>{yes}</dt><dd>{effect.yes}</dd></div>
        <div><dt>{no}</dt><dd>{effect.no}</dd></div>
      </dl>}
      {expiry.expired ? <p className="notice">This request expired, so it can no longer be decided. Requeue the run to have the agent ask again.</p> : <div className="approval-decide">
        {question !== undefined
          // Ctrl/⌘ Enter sends the answer, as from every other field of several lines (Jakob's law); the hint says so.
          ? <TextAreaField label="Answer" submit="sends the answer" value={answer} maxLength={8000} rows={4} required onChange={(e) => { setAnswer(e.target.value); }}
            onKeyDown={(event) => { if (isSubmitChord(event) && !action.busy && answer.trim() !== "") { event.preventDefault(); decide(true, event.currentTarget); } }} />
          : <label className="field"><span>Comment</span><input value={comment} maxLength={1000} onChange={(e) => { setComment(e.target.value); }} /></label>}
        <Alert>{action.error}</Alert>
        {/* Yes and no carry equal weight (cognitive bias, Von Restorff): both outlined, the same size, neither focused by itself, so a
            page of requests never shows a row of filled buttons and the answer is the person's own. What each does is said above. */}
        <div className="actions approval-actions">
          {question !== undefined
            ? <button type="button" className="secondary" disabled={action.busy || answer.trim() === ""} onClick={(event) => { decide(true, event.currentTarget); }}>Send answer<span className="visually-hidden"> to {label}</span></button>
            : <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { decide(true, event.currentTarget); }}>{yes}<span className="visually-hidden"> {label}</span></button>}
          {a.revisable && <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { setChanging(event.currentTarget); }}>Request changes<span className="visually-hidden"> to {label}</span></button>}
          <button type="button" className="secondary" disabled={action.busy} onClick={(event) => { decide(false, event.currentTarget); }}>{no}<span className="visually-hidden"> {label}</span></button>
        </div>
      </div>}
      {/* After the answer, not between the plan and it: the plan's tools and the buttons are seen together (P23-003). */}
      <details className="approval-details"><summary>Technical details<span className="visually-hidden"> of {label}</span></summary>
        {a.kind === "start" && <pre tabIndex={0} aria-label={`Payload of ${label}`}>{JSON.stringify(a.payload, null, 2)}</pre>}
        <p>Payload hash <code>{a.payloadHash}</code></p>
        <p>Expires <time dateTime={a.expiresAt}>{formatDateTime(a.expiresAt)}</time></p>
      </details>
    </article>
    {changing && <ChangesDialog approval={a} draft={comment} button={changing} onClose={() => { setChanging(undefined); }} />}
  </li>;
}

/** Sends a plan back to the agent that wrote it, which then asks for approval of the changed plan (ADR 0205). */
function ChangesDialog({ approval: a, draft, button, onClose }: { approval: Approval; draft: string; button: HTMLElement; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  return <Dialog title="Request changes" onClose={onClose}>
    <Form action={action} submit={(f) => {
      const next = nextRow(button, ".approval-card", ".approval-headline");
      void action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/approvals/{approval}/request-changes", { params: { path: { workspace, approval: a.id } }, body: { changes: val(f, "changes").trim() } }));
        await refresh();
        announce(`Asked for changes to the plan for ${a.issueKey}.`);
        onClose();
        focusAfter(next, "approvals-title");
      });
    }}>
      <p>{a.agentName ?? "The agent"} changes its plan in the same session. The new plan replaces this one and waits for your approval again.</p>
      <TextAreaField label="What should change?" submit="sends it to the agent" name="changes" rows={6} maxLength={8000} required defaultValue={draft} data-autofocus />
      <FormError />
      <DialogActions><button type="submit" className="primary">Send to agent</button></DialogActions>
    </Form>
  </Dialog>;
}

const cutEnd = (text: string, end: string) => text.endsWith(end) ? text.slice(0, -end.length) : text;

/** What a decision allows, in the app's words up to the issue key: never the agent's summary, which may say anything (P23-005). */
function headline(a: Approval) {
  switch (a.kind) {
    // The server wrote a start's summary: "Start <pipeline> by <agent> on <key>". The agent is on the next line (P04-015).
    case "start": return `${cutEnd(cutEnd(a.summary, ` on ${a.issueKey}`), ` by ${a.agentName ?? ""}`)} on`;
    case "stage": return <>Start stage <code>{a.stageId}</code> on</>;
    case "merge": return "Merge the work on";
    case "custom": return "Approve an agent’s request on";
    case "plan": return "Carry out the agent’s plan on";
    case "permission": return <>Use <code>{visibleText(typeof a.payload["tool"] === "string" ? a.payload["tool"] : "a tool")}</code> once on</>;
    case "question": return "Question on";
  }
}

/** A grant that amounts to full autonomy for its tool: Bash without a narrowing pattern, or every tool of an MCP server. */
export function broadGrant(g: PlanGrant): boolean {
  const p = (g.pattern ?? "").trim();
  return (g.tool === "Bash" && (p === "" || p === "*" || p === ":*")) || g.tool.endsWith("__*");
}

/** The plan as text: it was written by the agent, so it is never rendered as Markdown. */
export function PlanView({ plan, label }: { plan: Plan; label: string }) {
  return <>
    <p className="muted">The agent’s plan (its text is untrusted). Approving lets the next stages use the tools below without asking.</p>
    <p>{visibleText(plan.summary)}</p>
    <ol aria-label={`Plan steps for ${label}`}>{plan.steps.map((s, i) => <li key={i}>{visibleText(s)}</li>)}</ol>
    {plan.grants.length === 0 ? <p className="muted">No tools granted.</p>
      : <TableScroll label="Granted tools" cards><table className="issues grants" aria-label={`Tools granted by the plan for ${label}`}>
        <thead><tr><th scope="col">Tool</th><th scope="col">Only</th><th scope="col">Why</th></tr></thead>
        <tbody>{plan.grants.map((g, i) => <tr key={i}>
          <td><code>{visibleText(g.tool)}</code>{broadGrant(g) && <> <strong className="badge danger broad"><WarningIcon /> Broad: full autonomy for this tool</strong></>}</td>
          <td>{g.pattern ? <code>{visibleText(g.pattern)}</code> : "any use"}</td>
          <td>{visibleText(g.why)}</td>
        </tr>)}</tbody>
      </table></TableScroll>}
    {hasRedacted(plan) && <p className="notice" role="note">Parts that look like secrets are hidden as [redacted]. Ask whoever runs the agent before you approve if you need to know them.</p>}
  </>;
}
