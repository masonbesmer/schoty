import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApprovalItem, PlanView, planOf, questionText, RunControls, RunState, usePoll } from "./AgentRuns.tsx";
import { StageGraph } from "./StageGraph.tsx";
import { approvalKindLabel, isHttps, runStateLabel, stageStateLabel, useAgentProfiles, type AgentRun, type Approval } from "./agents.ts";
import { money } from "./admin/AI.tsx";
import { api, data, message, pages } from "./api.ts";
import { Alert } from "./forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "./issues.ts";
import { href, type Route, follow } from "./route.ts";
import { formatDateTime } from "./time.ts";

type State = AgentRun["state"];
const states = Object.keys(runStateLabel) as State[];
const when = (iso: string | undefined) => iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : "—";

function Go({ to, children }: { to: Route; children: ReactNode }) {
  return <a href={href(to)} onClick={(e) => { follow(e, to); }}>{children}</a>;
}

/** Who asked for the run: "You", an automation, or a member name (admins see names; ADR 0022). */
function useRequester() {
  const { user, workspace, role } = useScope();
  const key = useKey();
  const members = useQuery({
    queryKey: key("admin", "members"), enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/members", { params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal }))),
  });
  return (run: AgentRun) => run.automationRunId ? "Automation" : run.requestedBy === user ? "You"
    : members.data?.find((m) => m.userId === run.requestedBy)?.displayName ?? `Person ${run.requestedBy.slice(-4)}`;
}

/** Agents dashboard (V4-6): runs across readable projects, or one run in detail. */
export function Agents({ run }: { run: string | undefined }) {
  return run ? <RunDetail key={run} id={run} /> : <RunList />;
}

function RunList() {
  const { workspace, projects } = useScope();
  const key = useKey();
  const profiles = useAgentProfiles().data ?? [];
  const requester = useRequester();
  const [state, setState] = useState("");
  const [project, setProject] = useState("");
  const [profile, setProfile] = useState("");
  const filters = { ...(state && { state: state as State }), ...(project && { projectId: project }), ...(profile && { agentProfileId: profile }) };
  const runs = useInfiniteQuery({
    queryKey: key("agent-runs", "workspace", filters),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/agent-runs", {
      params: { path: { workspace }, query: { ...filters, ...(pageParam && { cursor: pageParam }), limit: 50 } }, signal })),
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: usePoll(),
  });
  const items = runs.data?.pages.flatMap((p) => p.items) ?? [];
  return <section aria-labelledby="runs-title">
    <h2 id="runs-title">Agent runs</h2>
    <form className="row filters" aria-label="Filter runs" onSubmit={(e) => { e.preventDefault(); }}>
      <label className="field"><span>State</span><select value={state} onChange={(e) => { setState(e.target.value); }}>
        <option value="">Any state</option>{states.map((s) => <option key={s} value={s}>{runStateLabel[s]}</option>)}</select></label>
      <label className="field"><span>Project</span><select value={project} onChange={(e) => { setProject(e.target.value); }}>
        <option value="">Any project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="field"><span>Agent</span><select value={profile} onChange={(e) => { setProfile(e.target.value); }}>
        <option value="">Any agent</option>{profiles.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}</select></label>
    </form>
    {runs.error && <Alert>{message(runs.error)}</Alert>}
    {runs.isPending && <p role="status">Loading runs…</p>}
    {runs.data && items.length === 0 && <p className="muted">No agent runs match.</p>}
    {items.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Runs table"><table className="runs">
      <thead><tr><th scope="col">Issue</th><th scope="col">Agent and pipeline</th><th scope="col">State</th><th scope="col">Requested by</th><th scope="col">Pull request</th><th scope="col">Updated</th></tr></thead>
      <tbody>{items.map((r) => <tr key={r.id}>
        <td><Go to={{ workspace, project: r.projectId, issue: r.issueId }}><code>{r.issueKey}</code></Go> {r.issueTitle}</td>
        <td><Go to={{ workspace, page: "agents", item: r.id }}>{r.agentName} · {r.pipelineName} v{r.pipelineVersion}</Go></td>
        <td><RunState run={r} /></td>
        <td>{requester(r)}</td>
        <td>{isHttps(r.pullRequestUrl) ? <a href={r.pullRequestUrl} target="_blank" rel="noreferrer">#{r.pullRequestNumber}</a> : "—"}</td>
        <td>{when(r.updatedAt)}</td>
      </tr>)}</tbody>
    </table></div>}
    {runs.hasNextPage && <button className="secondary" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>Load more runs</button>}
  </section>;
}

function RunDetail({ id }: { id: string }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const poll = usePoll();
  const requester = useRequester();
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useQuery({
    queryKey: key("agent-runs", "run", id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/agent-runs/{agentRun}", { params: { path: { workspace, agentRun: id } }, signal })),
    refetchInterval: poll,
  });
  const run = query.data;
  const loaded = Boolean(run);
  useEffect(() => { if (loaded) heading.current?.focus(); }, [loaded]); // move focus to the run once it is shown
  const project = projects.find((p) => p.id === run?.projectId);
  const contributor = project?.capabilities.mutateIssues ?? false;
  // Stage dependencies come from the published version; project readers without pipeline access see stages without edges.
  const versions = useQuery({
    queryKey: key("pipeline-versions", run?.pipelineId, "run"),
    enabled: Boolean(run) && (contributor || (project?.capabilities.administer ?? false)),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/pipelines/{pipeline}/versions", {
      params: { path: { workspace, project: run?.projectId ?? "", pipeline: run?.pipelineId ?? "" } }, signal })).items,
  });
  const back = <p><Go to={{ workspace, page: "agents" }}>All runs</Go></p>;
  if (query.error) return <>{back}<Alert>{message(query.error)}</Alert></>;
  if (!run) return <>{back}<p role="status">Loading run…</p></>;
  const definition = versions.data?.find((v) => v.number === run.pipelineVersion)?.definition;
  const stages = (run.stages ?? []).map((s) => ({ ...s, needs: definition?.stages.find((d) => d.id === s.id)?.needs ?? [] }));
  const pending = (run.approvals ?? []).filter((a) => a.state === "pending");
  const decided = (run.approvals ?? []).filter((a) => a.state !== "pending");
  const usage = run.usage;
  return <section aria-labelledby="run-title" className="run-detail">
    {back}
    <h2 id="run-title" ref={heading} tabIndex={-1}>{run.agentName} · {run.pipelineName} v{run.pipelineVersion} on <code>{run.issueKey}</code></h2>
    <p><RunState run={run} />{run.error && <span className="muted"> — {run.error}</span>}</p>
    <dl className="run-facts">
      <dt>Issue</dt><dd><Go to={{ workspace, project: run.projectId, issue: run.issueId }}><code>{run.issueKey}</code> {run.issueTitle}</Go></dd>
      <dt>Requested by</dt><dd>{requester(run)}</dd>
      <dt>Pull request</dt><dd>{isHttps(run.pullRequestUrl) ? <a href={run.pullRequestUrl} target="_blank" rel="noreferrer">Pull request #{run.pullRequestNumber}</a> : "None yet"}</dd>
      <dt>Created</dt><dd>{when(run.createdAt)}</dd>
      {run.finishedAt && <><dt>Finished</dt><dd>{when(run.finishedAt)}</dd></>}
      {run.lease && <><dt>Lease</dt><dd>fence {run.lease.fence} · last heartbeat {when(run.lease.heartbeatAt)} · expires {when(run.lease.expiresAt)}
        {run.stale && <> · <strong>the agent seems disconnected</strong></>}</dd></>}
    </dl>
    {contributor && <RunControls run={run} />}

    <section aria-labelledby="stages-title">
      <h3 id="stages-title">Stages</h3>
      {stages.length > 0 && <StageGraph stages={stages} stateLabel={(s) => stageStateLabel[s as keyof typeof stageStateLabel]}
        caption={definition ? "Stage graph: arrows point from a stage to the stages that need it. The list below has the same content." : "Stage graph without dependencies. The list below has the same content."} />}
      <ol aria-label="Stages" className="stage-list">{stages.map((s) => <li key={s.id}>
        <strong>{s.name}</strong> (<code>{s.id}</code>): <span className={`run-state stage-${s.state}`}>{stageStateLabel[s.state]}</span>
        {s.needs.length > 0 && <> · after {s.needs.join(", ")}</>}
        {s.approval && <> · approval before it starts</>}
        {s.attempts > 1 && <> · attempt {s.attempts}</>}
        {s.startedAt && <> · started {when(s.startedAt)}</>}
        {s.finishedAt && <> · finished {when(s.finishedAt)}</>}
      </li>)}</ol>
    </section>

    <section aria-labelledby="approvals-title">
      <h3 id="approvals-title">Approvals</h3>
      {(run.approvals ?? []).length === 0 && <p className="muted">No approvals requested.</p>}
      {pending.length > 0 && (contributor ? <ul className="plain" aria-label="Pending approvals">{pending.map((a) => <ApprovalItem key={a.id} approval={a} />)}</ul>
        : <p>{pending.length} approval waits for a project contributor.</p>)}
      {decided.length > 0 && <ul aria-label="Decided approvals">{decided.map((a) => <li key={a.id}>
        {approvalKindLabel[a.kind]}{a.stageId && <> · stage <code>{a.stageId}</code></>}: {a.state} {a.decidedAt && <>{when(a.decidedAt)}</>}
        {a.comment && <> — “{a.comment}”</>}
        {a.kind === "question" && <dl className="run-facts">
          <dt>Question</dt><dd><pre className="release-notes" tabIndex={0}>{questionText(a)}</pre></dd>
          {a.answer !== undefined && <><dt>Answer</dt><dd><pre className="release-notes" tabIndex={0}>{a.answer}</pre></dd></>}
        </dl>}
        {a.kind === "plan" && <PlanDetails approval={a} label={run.issueKey} />}
        {a.kind === "permission" && <pre className="release-notes" tabIndex={0}>{JSON.stringify(a.payload, null, 2)}</pre>}
      </li>)}</ul>}
    </section>

    <section aria-labelledby="usage-title">
      <h3 id="usage-title">Usage and budget</h3>
      {usage ? <dl className="run-facts">
        <dt>Tokens</dt><dd>{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out</dd>
        <dt>Cost</dt><dd>{usage.costUnknown || usage.costMinor === undefined ? "unknown" : money(usage.costMinor, usage.currency)}</dd>
        <dt>Reserved estimate</dt><dd>{money(usage.estimateMinor, usage.currency)} · {usage.estimateTokens.toLocaleString()} tokens{usage.reservation && <> ({usage.reservation})</>}</dd>
        <dt>Budget</dt><dd>{run.budgetBreached ? "Exceeded; cancellation requested" : usage.costUnknown ? "Cost unknown: money limits cannot be checked; token limits apply" : "Within budget"}</dd>
      </dl> : <p className="muted">No usage reported.</p>}
    </section>

    <EventLog run={run} poll={poll} />
  </section>;
}

function EventLog({ run, poll }: { run: AgentRun; poll: number | false }) {
  const { workspace } = useScope();
  const key = useKey();
  const events = useInfiniteQuery({
    queryKey: key("agent-runs", "events", run.id),
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/agent-runs/{agentRun}/events", {
      params: { path: { workspace, agentRun: run.id }, query: { after: pageParam, limit: 50 } }, signal })),
    getNextPageParam: (last) => last.hasMore ? last.items.at(-1)?.seq : undefined,
    refetchInterval: poll,
  });
  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  return <section aria-labelledby="events-title">
    <h3 id="events-title">Event log</h3>
    {events.error && <Alert>{message(events.error)}</Alert>}
    {events.data && items.length === 0 && <p className="muted">No events yet.</p>}
    {items.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Events table"><table className="events">
      <thead><tr><th scope="col">#</th><th scope="col">Stage</th><th scope="col">State</th><th scope="col">Message</th><th scope="col">Links</th><th scope="col">Time</th></tr></thead>
      <tbody>{items.map((e) => <tr key={e.seq}>
        <td>{e.seq}</td>
        <td>{e.stageId ? <code>{e.stageId}</code> : "—"}</td>
        <td>{e.stageState ? stageStateLabel[e.stageState] : "—"}</td>
        <td className="message">{e.message}</td>
        <td>
          {e.pullRequest && (isHttps(e.pullRequest.url) ? <a href={e.pullRequest.url} target="_blank" rel="noreferrer">Pull request #{e.pullRequest.number}</a> : `Pull request #${String(e.pullRequest.number)}`)}
          {e.artifacts.map((a, i) => <span key={i}>{" "}{isHttps(a.url) ? <a href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.kind}</a> : a.label ?? a.kind}</span>)}
        </td>
        <td>{when(e.createdAt)}</td>
      </tr>)}</tbody>
    </table></div>}
    {events.hasNextPage && <button className="secondary" disabled={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>Load more events</button>}
  </section>;
}

function PlanDetails({ approval, label }: { approval: Approval; label: string }) {
  const plan = planOf(approval);
  return plan && <details><summary>Plan<span className="visually-hidden"> for {label}</span></summary><PlanView plan={plan} label={label} /></details>;
}
