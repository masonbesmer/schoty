import { useQuery } from "@tanstack/react-query";
import { AgentCall, hasRedacted } from "./AgentCall.tsx";
import { ask } from "./confirm.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { EmptyState } from "./EmptyState.tsx";
import { useEffect, useState } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { approvalExpiry, approvalKindLabel, byExpiry, cancelEffect, isHttps, planOf, questionOf, repeatsCall, runStateLabel, runTone, visibleText, useAgentProfiles, useIssuesAwaitingApproval, usePendingApprovals, usePipelines, type AgentRun, type Approval, type Plan, type PlanGrant, type RunTone } from "./agents.ts";
import { announce } from "./announce.tsx";
import { api, data, versionTag } from "./api.ts";
import { Alert, Form, FormError, useAction, val } from "./forms.tsx";
import { focusAfter, nextRow } from "./focus.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { LoadMore } from "./LoadMore.tsx";
import { isWorkspaceAdmin, statusName, useKey, useRefresh, useScope, useTypesOf, type Issue } from "./issues.ts";
import { money } from "./admin/AI.tsx";
import { useMay } from "./may.ts";
import { useStreamStatus } from "./realtime.tsx";
import { href, follow } from "./route.ts";
import { WarningIcon } from "./icons/approvals.tsx";
import { formatDateTime } from "./time.ts";
import { Loading, PageLoading } from "./loading.tsx";
import "./css/lists.css";
import "./css/feeds.css";
import { TableScroll } from "./Table.tsx";
import { InfoTip } from "./Tip.tsx";

const holdsLease = (s: AgentRun["state"]) => s === "leased" || s === "running" || s === "waiting_approval";

/** Issue › Agent runs (ADR 0046): queue a run and follow its state and pull request. */
export function IssueAgentRuns({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const [open, setOpen] = useState(false);
  const { edit } = useMay(issue.projectId);
  const runs = useQuery({
    queryKey: key("agent-runs", "issue", issue.id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/agent-runs", { params: { path: { workspace, issue: issue.id } }, signal })).items,
    refetchInterval: usePoll(),
  });
  const canRun = (useAgentProfiles(edit).data ?? []).length > 0 && edit;
  if (!canRun && (runs.data?.length ?? 0) === 0) return null; // like AI assist: nothing to show without agents
  return <section aria-labelledby="agent-runs-title">
    <h3 aria-level={2} id="agent-runs-title">Agent runs</h3>
    {runs.error && <LoadFailed inline what="Agent runs" error={runs.error} busy={runs.isFetching} onRetry={runs.refetch} />}
    {(runs.data?.length ?? 0) > 0 && <ul className="plain" aria-label="Agent runs">{runs.data?.map((run) => <li key={run.id} className="agent-run">
      <span><span className="avatar-dot" style={{ background: run.avatarColor }} aria-hidden="true" /><strong>{run.agentName}</strong> · {run.pipelineName} v{run.pipelineVersion}: <RunState run={run} />
        {isHttps(run.pullRequestUrl) && <> · <a href={run.pullRequestUrl} target="_blank" rel="noreferrer">Pull request #{run.pullRequestNumber}</a></>}
        {run.error && <span className="muted"> — {run.error}</span>}
        {" · "}<a href={href({ workspace, page: "agents", item: run.id })} onClick={(e) => { follow(e, { workspace, page: "agents", item: run.id }); }}>
          Details<span className="visually-hidden"> of the run of {run.pipelineName}</span></a></span>
      {canRun && <RunControls run={run} />}
    </li>)}</ul>}
    {canRun && <button type="button" className="secondary" onClick={() => { setOpen(true); }}>Run agent</button>}
    {open && <RunAgentDialog issue={issue} onClose={() => { setOpen(false); }} />}
  </section>;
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
    {run.stale && <> <span className="flag warn">No heartbeat</span></>}
    {run.budgetBreached && <> <span className="flag danger">Budget exceeded</span></>}
    {cost && run.costUnknown && !run.budgetBreached && <> <InfoTip className="flag" text="Usage was reported without a cost, so money limits cannot be checked for it.">Cost unknown</InfoTip></>}
  </>;
}

/** Requeue, what a failed or lost run needs, and then Cancel, a little apart, for people who can edit issues in the run's project. */
export function RunControls({ run }: { run: AgentRun }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const control = (op: "cancel" | "requeue") => {
    void action.run(async () => {
      const path = { workspace, agentRun: run.id };
      data(op === "cancel" ? await api.POST("/workspaces/{workspace}/agent-runs/{agentRun}/cancel", { params: { path } })
        : await api.POST("/workspaces/{workspace}/agent-runs/{agentRun}/requeue", { params: { path } }));
      await refresh();
    });
  };
  const cancelable = run.state === "queued" || run.state === "ready" || run.state === "unknown" || holdsLease(run.state);
  const requeueable = run.state === "failed" || run.state === "unknown";
  if (!cancelable && !requeueable) return null;
  return <span className="actions">
    {requeueable && <button className="secondary" disabled={action.busy} onClick={() => { control("requeue"); }}>Requeue<span className="visually-hidden"> run of {run.pipelineName}</span></button>}
    {cancelable && <button className="quiet danger run-cancel" disabled={action.busy} onClick={() => {
      ask({ title: `Cancel the run of ${run.pipelineName} on ${run.issueKey}?`, action: "Cancel run", dismiss: "Keep it",
        detail: cancelEffect(run.state) }, () => { control("cancel"); });
    }}>Cancel<span className="visually-hidden"> run of {run.pipelineName}</span></button>}
    <Alert>{action.error}</Alert>
  </span>;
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

function RunAgentDialog({ issue, onClose }: { issue: Issue; onClose: () => void }) {
  const { workspace, role } = useScope();
  const [refusedBy, setRefusedBy] = useState<string>();
  const refresh = useRefresh();
  const action = useAction();
  const agents = useAgentProfiles();
  const published = usePipelines(issue.projectId);
  const profiles = (agents.data ?? []).filter((p) => p.enabled && p.serviceIdentityActive);
  const pipelines = (published.data ?? []).filter((p) => p.publishedVersion !== undefined);
  return <Dialog title="Run agent" onClose={onClose}>
    <Form action={action} submit={(f) => {
      void action.run(async () => {
        const result = await api.POST("/workspaces/{workspace}/issues/{issue}/agent-runs", { params: { path: { workspace, issue: issue.id } },
          body: { agentProfileId: val(f, "profile"), pipelineId: val(f, "pipeline") } });
        setRefusedBy(result.error?.budgetId);
        data(result);
        await refresh();
        onClose();
      });
    }}>
      {agents.error && <LoadFailed inline what="The agents" error={agents.error} busy={agents.isFetching} onRetry={agents.refetch} />}
      {published.error && <LoadFailed inline what="The pipelines" error={published.error} busy={published.isFetching} onRetry={published.refetch} />}
      {agents.data && profiles.length === 0 && <p className="notice">No enabled agent profiles. A workspace admin adds them in settings.</p>}
      {published.data && pipelines.length === 0 && <p className="notice">This project has no published pipelines. A project manager publishes them in project settings.</p>}
      <label className="field"><span>Agent</span><select name="profile" required data-autofocus>
        {profiles.map((p) => <option key={p.id} value={p.id}>{p.displayName}{p.startApproval ? " (needs start approval)" : ""}</option>)}</select></label>
      <label className="field"><span>Pipeline</span><select name="pipeline" required>
        {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name} (version {p.publishedVersion})</option>)}</select></label>
      <p className="muted">The agent reads this issue as untrusted input and acts as its service identity.</p>
      <FormError />
      {refusedBy && isWorkspaceAdmin(role) && <BudgetLeft id={refusedBy} />}
      <DialogActions><button type="submit" disabled={profiles.length === 0 || pipelines.length === 0}>Queue run</button></DialogActions>
    </Form>
  </Dialog>;
}

/**
 * Approvals (ADR 0167): a count of what waits, then two bordered groups: agent requests first (they expire and hold a run),
 * then issues waiting for the person's workflow approval. The page waits as one (ADR 0185): the summary and the groups come
 * together once both lists, and the names of the issues' statuses, have answered or failed, so nothing on it moves.
 */
export function Approvals() {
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
  const waits = list.isPending || issues.isPending || names.some((query) => query.isPending);
  const [drawn, setDrawn] = useState(!waits);
  if (!waits && !drawn) setDrawn(true);
  if (waits && !drawn) return <div className="feed-page"><PageLoading>Loading approvals…</PageLoading></div>;
  const loaded = list.data && issues.data;
  return <div className="feed-page">
    {loaded && requests.length + waiting.length > 0 && <div className="feed-head"><p className="plan-summary">
        <span><strong>{requests.length}</strong> agent {requests.length === 1 ? "request" : "requests"}</span>
        {soon > 0 && <span className="attention"><WarningIcon /><strong>{soon}</strong> {soon === 1 ? "expires" : "expire"} within the hour</span>}
        {expired > 0 && <span><strong>{expired}</strong> expired</span>}
        <span><strong>{waiting.length}{issues.hasNextPage ? "+" : ""}</strong> {waiting.length === 1 ? "issue" : "issues"} to approve</span>
    </p></div>}
    {/* One sentence when there is nothing at all, not one per group (P04-014). */}
    {loaded && requests.length + waiting.length === 0 ? <EmptyState icon="approvals" title="Nothing waits for your approval.">
      Requests from agents, and issues whose next step needs an approval you can give, show here.
    </EmptyState> : <>
    <section aria-labelledby="approvals-title" className="plan-group feed-group">
      <h2 id="approvals-title" className="plan-group-head"><NavIcon name="agents" /><span>Agent requests</span> {list.data && <span className="count">{requests.length}</span>}</h2>
      {list.error && <LoadFailed what="Agent requests" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
      {list.isPending && <Loading>Loading agent requests…</Loading>}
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
      announce(`Approved ${issue.key}.`);
      focusAfter(next, "issue-approvals-title");
    });
  };
  return <section aria-labelledby="issue-approvals-title" className="plan-group feed-group">
    <h2 id="issue-approvals-title" className="plan-group-head"><NavIcon name="approvals" /><span>Issues waiting for your approval</span> {list.data && <span className="count">{items.length}{list.hasNextPage ? "+" : ""}</span>}</h2>
    {items.length > 0 && <p className="feed-note">Workflow steps that need approvals you can give. Approving counts for the issue’s current status only,
      and only for someone else’s move: an issue you move yourself needs approvals from other people.</p>}
    {list.error && <LoadFailed what="Issues waiting for your approval" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
    {list.isPending && <Loading>Loading issues…</Loading>}
    {list.data && items.length === 0 && <p className="feed-empty">No issue waits for your approval.</p>}
    <Alert>{action.error}</Alert>
    {items.length > 0 && <ul className="feed-rows" aria-label="Issues waiting for your approval">{items.map((issue) => {
      const to = { workspace, project: issue.projectId, issue: issue.key };
      return <li key={issue.id} className="feed-row">
        <div className="feed-main">
          <a className="feed-title" href={href(to)} onClick={(event) => { follow(event, to); }}>{issue.title}</a>
          <p className="feed-sub"><span className="feed-key">{issue.key}</span>{/* What an approval counts for. */}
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

/** The current time, ticking every minute so an approval's "Expires in" stays true while the page is open. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(Date.now()); }, 60_000);
    return () => { window.clearInterval(timer); };
  }, []);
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
  // The agent's own words, apart from what it asked for: a start has none, a plan and a question carry theirs in the payload.
  const words = a.kind === "start" || plan || question !== undefined || repeatsCall(a) ? undefined : a.summary;
  return <li className="approval-card">
    <article aria-label={label}>
      <h3 className="approval-headline">{headline(a)} {key}</h3>
      <p className="approval-meta">
        <span>{a.kind === "start" ? `Runs as ${agent}` : `Asked by ${agent}`}</span>
        <span>{approvalKindLabel[a.kind]}{a.kind !== "question" && " approval"}{a.stageId && a.kind !== "stage" && <>, stage <code>{a.stageId}</code></>}</span>
        <span className={expiry.soon ? "approval-expiry soon" : "approval-expiry"}>{expiry.soon && <WarningIcon />}
          <time dateTime={a.expiresAt} title={formatDateTime(a.expiresAt)}>{expiry.text}</time>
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
      {permission && <p className="muted">The agent asks to make this one call outside its approved plan. Rejecting denies only this call; the stage goes on.</p>}
      <details className="approval-details"><summary>Technical details<span className="visually-hidden"> of {label}</span></summary>
        {a.kind === "start" && <pre tabIndex={0} aria-label={`Payload of ${label}`}>{JSON.stringify(a.payload, null, 2)}</pre>}
        <p>Payload hash <code>{a.payloadHash}</code></p>
        <p>Expires <time dateTime={a.expiresAt}>{formatDateTime(a.expiresAt)}</time></p>
      </details>
      {expiry.expired ? <p className="notice">This request expired, so it can no longer be decided. Requeue the run to have the agent ask again.</p> : <div className="approval-decide">
        {question !== undefined
          ? <label className="field"><span>Answer</span><textarea value={answer} maxLength={8000} rows={4} required onChange={(e) => { setAnswer(e.target.value); }} /></label>
          : <label className="field"><span>Comment</span><input value={comment} maxLength={1000} onChange={(e) => { setComment(e.target.value); }} /></label>}
        <Alert>{action.error}</Alert>
        <div className="actions approval-actions">
          {question !== undefined
            ? <button disabled={action.busy || answer.trim() === ""} onClick={(event) => { decide(true, event.currentTarget); }}>Send answer<span className="visually-hidden"> to {label}</span></button>
            : <button disabled={action.busy} onClick={(event) => { decide(true, event.currentTarget); }}>{permission ? "Allow once" : "Approve"}<span className="visually-hidden"> {label}</span></button>}
          <button className="secondary danger" disabled={action.busy} onClick={(event) => { decide(false, event.currentTarget); }}>{question !== undefined ? "Stop the run" : permission ? "Deny" : "Reject"}<span className="visually-hidden"> {label}</span></button>
        </div>
      </div>}
    </article>
  </li>;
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
