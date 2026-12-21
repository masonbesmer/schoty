import { NavIcon } from "@schoty/design-tokens";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApprovalItem, PlanView, planOf, questionText, RunControls, RunState, ToneIcon, usePoll } from "./AgentRuns.tsx";
import { StageGraph } from "./StageGraph.tsx";
import { approvalKindLabel, isHttps, runDuration, runOutcome, runStateLabel, stageStateLabel, stageTone, useAgentProfiles, type AgentRun, type Approval } from "./agents.ts";
import { money } from "./admin/AI.tsx";
import { api, data, message } from "./api.ts";
import { Alert } from "./forms.tsx";
import { useKey, usePeople, useScope } from "./issues.ts";
import { href, type Route, follow } from "./route.ts";
import { formatDateTime } from "./time.ts";
import { Loading } from "./loading.tsx";

type State = AgentRun["state"];
const states = Object.keys(runStateLabel) as State[];
const when = (iso: string | undefined) => iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : "—";

function Go({ to, children, className }: { to: Route; children: ReactNode; className?: string }) {
  return <a className={className} href={href(to)} onClick={(e) => { follow(e, to); }}>{children}</a>;
}

/** Who asked for the run: "You", an automation, or a member name (members see names; ADR 0143). */
function useRequester() {
  const { user } = useScope();
  const people = usePeople([]);
  return (run: AgentRun) => run.automationRunId ? "Automation" : run.requestedBy === user ? "You"
    : people.get(run.requestedBy) ?? `Person ${run.requestedBy.slice(-4)}`;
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
    {runs.isPending && <Loading>Loading runs…</Loading>}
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
  const back = <p className="run-back"><Go to={{ workspace, page: "agents" }}><NavIcon name="expand" />All runs</Go></p>;
  if (query.error) return <>{back}<Alert>{message(query.error)}</Alert></>;
  if (!run) return <>{back}<Loading>Loading run…</Loading></>;
  const definition = versions.data?.find((v) => v.number === run.pipelineVersion)?.definition;
  const stages = (run.stages ?? []).map((s) => ({ ...s, needs: definition?.stages.find((d) => d.id === s.id)?.needs ?? [] }));
  const pending = (run.approvals ?? []).filter((a) => a.state === "pending");
  const decided = (run.approvals ?? []).filter((a) => a.state !== "pending");
  const stageName = (stageId: string | undefined) => stages.find((s) => s.id === stageId)?.name ?? stageId;
  const usage = run.usage;
  const pullRequest = isHttps(run.pullRequestUrl) && run.pullRequestUrl;
  const stageMeta = (s: (typeof stages)[number]) => [
    s.needs.length > 0 && <>after {s.needs.map(stageName).join(", ")}</>,
    s.approval && <>needs approval to start</>,
    s.attempts > 1 && <>attempt {s.attempts}</>,
    s.startedAt && s.finishedAt && <>took {runDuration(s.startedAt, s.finishedAt)}</>,
    s.startedAt && !s.finishedAt && <>since {when(s.startedAt)}</>,
  ].filter(Boolean).map((part, i) => <span key={i}>{part}</span>);
  return <section aria-labelledby="run-title" className="run-detail">
    {back}
    <header className="run-head">
      <div className="run-title">
        <h2 id="run-title" ref={heading} tabIndex={-1}>{run.pipelineName}<span className="visually-hidden"> on {run.issueKey}</span></h2>
        <p className="muted">{run.agentName} on <Go className="key-title" to={{ workspace, project: run.projectId, issue: run.issueId }}><code>{run.issueKey}</code> {run.issueTitle}</Go></p>
        <p className="run-outcome"><RunState run={run} cost={false} /> <span>{runOutcome(run)}</span></p>
      </div>
      {(pullRequest || contributor) && <div className="run-actions">
        {pullRequest && <a className="button" href={pullRequest} target="_blank" rel="noreferrer">Review pull request #{run.pullRequestNumber}</a>}
        {contributor && <RunControls run={run} />}
      </div>}
    </header>

    <div className="run-body">
      <div className="run-main">
        {pending.length > 0 && <section aria-labelledby="approvals-title" className="run-attention">
          <h3 id="approvals-title">Waiting for a decision</h3>
          {contributor ? <ul className="approval-list" aria-label="Pending approvals">{pending.map((a) => <ApprovalItem key={a.id} approval={a} />)}</ul>
            : <p>{pending.length === 1 ? "An approval waits" : `${String(pending.length)} approvals wait`} for a project contributor.</p>}
        </section>}

        <section aria-labelledby="stages-title">
          <h3 id="stages-title">Progress</h3>
          {/* The graph earns its space only when stages depend on each other; the list carries the same content. */}
          {stages.length > 1 && <StageGraph stages={stages} stateLabel={(s) => stageStateLabel[s as keyof typeof stageStateLabel]}
            caption={definition ? "Arrows point from a stage to the stages that wait for it." : "Stages of this run; their order is not shown."} />}
          {stages.length === 0 ? <p className="muted">No stages started yet.</p> : <ol aria-label="Stages" className="stage-steps">{stages.map((s) => <li key={s.id} className={`tone-${stageTone[s.state]}`}>
            <ToneIcon tone={stageTone[s.state]} />
            <strong>{s.name}</strong><span className="visually-hidden">: </span><span className="stage-state">{stageStateLabel[s.state]}</span>
            <span className="stage-meta">{stageMeta(s)}</span>
          </li>)}</ol>}
          <EventLog run={run} poll={poll} stageName={stageName} />
        </section>

        {decided.length > 0 && <section aria-labelledby="decisions-title">
          <h3 id="decisions-title">Decisions</h3>
          <ul aria-label="Decided approvals" className="run-decisions">{decided.map((a) => <li key={a.id}>
            {approvalKindLabel[a.kind]}{a.stageId && <> for {stageName(a.stageId)}</>}: {a.state} {a.decidedAt && <>{when(a.decidedAt)}</>}
            {a.comment && <> — “{a.comment}”</>}
            {a.kind === "question" && <dl className="run-facts">
              <dt>Question</dt><dd><pre className="release-notes" tabIndex={0}>{questionText(a)}</pre></dd>
              {a.answer !== undefined && <><dt>Answer</dt><dd><pre className="release-notes" tabIndex={0}>{a.answer}</pre></dd></>}
            </dl>}
            {a.kind === "plan" && <PlanDetails approval={a} label={run.issueKey} />}
            {a.kind === "permission" && <pre className="release-notes" tabIndex={0}>{JSON.stringify(a.payload, null, 2)}</pre>}
          </li>)}</ul>
        </section>}
      </div>

      {/* Who, when, which agent and what it cost: reference facts beside the work, as the issue view's properties. */}
      <aside className="run-aside" aria-labelledby="facts-title">
        <h3 id="facts-title">Details</h3>
        <dl className="run-facts">
          <dt>Requested by</dt><dd>{requester(run)}</dd>
          <dt>Requested</dt><dd>{when(run.createdAt)}</dd>
          {run.finishedAt && <><dt>Finished</dt><dd>{when(run.finishedAt)}</dd></>}
          {!run.finishedAt && run.state === "running" && <><dt>Last update</dt><dd>{when(run.updatedAt)}</dd></>}
          <dt>Agent</dt><dd>{run.agentName}</dd>
          <dt>Pipeline</dt><dd>{run.pipelineName}, version {run.pipelineVersion}</dd>
          {run.lease && !run.finishedAt && <><dt>Connection</dt><dd>{run.stale ? <strong className="run-warn">The agent seems disconnected. </strong> : null}Last heartbeat {when(run.lease.heartbeatAt)}, lease until {when(run.lease.expiresAt)}</dd></>}
        </dl>
        <section aria-labelledby="usage-title">
          <h3 id="usage-title">Usage and budget</h3>
          {usage ? <dl className="run-facts">
            <dt>Tokens</dt><dd>{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out</dd>
            <dt>Cost</dt><dd>{usage.costUnknown || usage.costMinor === undefined ? "Cost unknown: the model has no price set, so only token limits apply." : money(usage.costMinor, usage.currency)}</dd>
            <dt>Budget</dt><dd>{run.budgetBreached ? <strong className="run-warn">Exceeded; cancellation requested.</strong> : "Within budget."} Reserved {money(usage.estimateMinor, usage.currency)} and {usage.estimateTokens.toLocaleString()} tokens{usage.reservation === "settled" ? ", now settled" : usage.reservation ? ` (${usage.reservation})` : ""}.</dd>
          </dl> : <p className="muted">No usage reported.</p>}
        </section>
      </aside>
    </div>
  </section>;
}

function EventLog({ run, poll, stageName }: { run: AgentRun; poll: number | false; stageName: (id: string | undefined) => string | undefined }) {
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
  const links = items.some((e) => e.pullRequest ?? e.artifacts.length > 0);
  // Events of a run mostly share its day: show the time alone then, with the full stamp on hover.
  const day = (iso: string) => formatDateTime(iso, { dateStyle: "short" });
  const stamp = (iso: string) => <time dateTime={iso} title={formatDateTime(iso)}>
    {formatDateTime(iso, day(iso) === day(run.createdAt) ? { timeStyle: "medium" } : { dateStyle: "short", timeStyle: "short" })}</time>;
  return <section aria-labelledby="events-title">
    <h4 id="events-title">Activity</h4>
    {events.error && <Alert>{message(events.error)}</Alert>}
    {events.data && items.length === 0 && <p className="muted">The agent has not reported anything yet.</p>}
    {items.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Activity table"><table className="events">
      <thead><tr><th scope="col">Time</th><th scope="col">Stage</th><th scope="col">Update</th>{links && <th scope="col">Links</th>}</tr></thead>
      <tbody>{items.map((e) => <tr key={e.seq}>
        <td className="when">{stamp(e.createdAt)}</td>
        <td className="event-stage">{e.stageId ? stageName(e.stageId) : "—"}</td>
        <td className="message">{e.stageState && <span className="run-state">{stageStateLabel[e.stageState]}{e.message ? ": " : ""}</span>}{e.message}</td>
        {links && <td><span className="event-links">
          {e.pullRequest && (isHttps(e.pullRequest.url) ? <a href={e.pullRequest.url} target="_blank" rel="noreferrer">Pull request #{e.pullRequest.number}</a> : <span>Pull request #{e.pullRequest.number}</span>)}
          {e.artifacts.map((a, i) => isHttps(a.url) ? <a key={i} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.kind}</a> : <span key={i}>{a.label ?? a.kind}</span>)}
        </span></td>}
      </tr>)}</tbody>
    </table></div>}
    {events.hasNextPage && <button className="secondary" disabled={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>Load more activity</button>}
  </section>;
}

function PlanDetails({ approval, label }: { approval: Approval; label: string }) {
  const plan = planOf(approval);
  return plan && <details><summary>Plan<span className="visually-hidden"> for {label}</span></summary><PlanView plan={plan} label={label} /></details>;
}
