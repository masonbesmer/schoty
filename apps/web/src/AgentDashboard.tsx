import type { components } from "@schoty/sdk";
import { NavIcon } from "@schoty/design-tokens";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentCall } from "./AgentCall.tsx";
import { ApprovalItem, PlanView, RunControls, RunState, ToneIcon, usePoll } from "./AgentRuns.tsx";
import { StageGraph } from "./StageGraph.tsx";
import { approvalKindLabel, decisionLabel, decisionTone, isHttps, planOf, questionOf, runDuration, runOutcome, runStateLabel, runTone, stageStateLabel, stageTone, unreadable, useAgentProfiles, type AgentRun, type Approval } from "./agents.ts";
import { money } from "./admin/AI.tsx";
import { APIError, api, data } from "./api.ts";
import { useTitle } from "./title.ts";
import { EmptyState } from "./EmptyState.tsx";
import { useKey, usePeople, useScope, useUnnamed } from "./issues.ts";
import { href, navigate, rowClick, type Route, follow, useRoute } from "./route.ts";
import { formatDateTime, formatWhen } from "./time.ts";
import { WarningIcon } from "./icons/approvals.tsx";
import "./css/lists.css";
import "./css/feeds.css";
import { Loading, PageLoading } from "./loading.tsx";
import { Stays, useOnScreen, useStill } from "./keep.tsx";
import { useStands } from "./settled.ts";
import { TableScroll } from "./Table.tsx";
import { InfoTip } from "./Tip.tsx";
import { cut, tip } from "./tooltip.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { LoadMore } from "./LoadMore.tsx";

type State = AgentRun["state"];
const states = Object.keys(runStateLabel) as State[];
const when = (iso: string | undefined) => iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : "—";

function Go({ to, children, className, hint }: { to: Route; children: ReactNode; className?: string; hint?: string }) {
  return <a className={className} href={href(to)} {...cut(hint)} onClick={(e) => { follow(e, to); }}>{children}</a>;
}

/** Who asked for the run: "You", an automation, or a member name (members see names; ADR 0143). */
function useRequester() {
  const { user } = useScope();
  const people = usePeople([]);
  const unnamed = useUnnamed("");
  return (run: AgentRun) => run.automationRunId ? "Automation" : run.requestedBy === user ? "You"
    : people.get(run.requestedBy) ?? unnamed("Former member");
}

/** The same in a row of runs, as a phrase. */
const requestedBy = (requester: string) => requester === "Name not shown" ? "Requester’s name not shown"
  : `Requested by ${requester === "You" ? "you" : requester === "Automation" ? "an automation" : requester}`;

/** Agents dashboard (V4-6): runs across readable projects, or one run in detail. */
export function Agents({ run }: { run: string | undefined }) {
  return run ? <RunDetail key={run} id={run} /> : <RunList />;
}

type RunGroup = components["schemas"]["AgentRunGroup"];
const groupHead: Record<RunGroup, { title: string; icon: ReactNode }> = {
  attention: { title: "Needs attention", icon: <WarningIcon /> },
  active: { title: "In progress", icon: <ToneIcon tone="active" /> },
  finished: { title: "Finished", icon: <ToneIcon tone="done" /> },
};

/** One group's runs, newest first: each group pages on its own, so none hides behind the newest runs of another (P23-001). */
function useRunGroup(group: RunGroup, filters: { state?: State; projectId?: string; agentProfileId?: string }) {
  const { workspace } = useScope();
  const key = useKey();
  const query = useInfiniteQuery({
    queryKey: key("agent-runs", "workspace", group, filters),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/agent-runs", {
      params: { path: { workspace }, query: { ...filters, group, ...(pageParam && { cursor: pageParam }), limit: 50 } }, signal })),
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: usePoll(),
  });
  return { group, query, runs: query.data?.pages.flatMap((page) => page.items) ?? [], count: query.data?.pages[0]?.groupCounts?.[group] ?? 0 };
}

/**
 * Agent runs (ADR 0167): a count of what needs attention and what is under way, the filters beside it, then the runs in
 * three bordered groups, Needs attention first and Finished folded while the others have runs. A row is the issue's title
 * (the link to the run) over its key, agent, pipeline and requester; its state, pull request and last update line up at the right.
 */
function RunList() {
  const { projects, role } = useScope();
  // A guest sees agents only through their runs (P12-014), so there is nothing to choose from.
  const guest = role === "guest";
  const profiles = useAgentProfiles(!guest).data ?? [];
  const requester = useRequester();
  // The filters live in the address (P23-018), so a reload, Back and a shared link keep them.
  const route = useRoute();
  const state = states.find((item) => item === route.state) ?? "";
  const project = projects.some((item) => item.id === route.in) ? route.in ?? "" : "";
  const profile = profiles.some((item) => item.id === route.agent) ? route.agent ?? "" : "";
  const show = (change: Route) => { navigate({ ...route, ...change }, true); };
  const filters = { ...(state && { state }), ...(project && { projectId: project }), ...(profile && { agentProfileId: profile }) };
  const all = [useRunGroup("attention", filters), useRunGroup("active", filters), useRunGroup("finished", filters)] as const;
  const [attention, active, finished] = all;
  const groups = all.filter((g) => g.runs.length > 0);
  const total = attention.count + active.count + finished.count;
  const error = all.find((g) => g.query.error)?.query.error;
  const pending = all.some((g) => g.query.isPending);
  const filtered = Boolean(state || project || profile);
  // The runs stay while those of another filter are read.
  const waiting = pending && !error;
  const stands = useStands(!pending, Boolean(error));
  return <section aria-labelledby="runs-title" className="feed-page" {...useStill(waiting && stands)}>
    <h2 id="runs-title" className="visually-hidden">Agent runs</h2>
    <div className="feed-head">
      <Stays ready={!waiting || !stands}><p className="plan-summary">
        {/* Nothing here says so below; a filter leaves out the groups it empties, so "0 in progress" is never about all runs. */}
        {pending || error || total === 0 ? null : <>
          {attention.count > 0 && <span className="attention"><WarningIcon /><strong>{attention.count}</strong> {attention.count === 1 ? "needs" : "need"} attention</span>}
          {(active.count > 0 || !filtered) && <span><strong>{active.count}</strong> in progress</span>}
          {(finished.count > 0 || !filtered) && <span><strong>{finished.count}</strong> finished</span>}
        </>}
      </p></Stays>
      <form className="feed-tools" aria-label="Filter runs" onSubmit={(e) => { e.preventDefault(); }}>
        <label><span>State</span><select value={state} onChange={(e) => { show({ state: e.target.value || undefined }); }}>
          <option value="">Any</option>{states.map((s) => <option key={s} value={s}>{runStateLabel[s]}</option>)}</select></label>
        <label><span>Project</span><select value={project} onChange={(e) => { show({ in: e.target.value || undefined }); }}>
          <option value="">Any</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {!guest && <label><span>Agent</span><select value={profile} onChange={(e) => { show({ agent: e.target.value || undefined }); }}>
          <option value="">Any</option>{profiles.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}</select></label>}
      </form>
    </div>
    {error && <LoadFailed what="Agent runs" error={error} busy={all.some((g) => g.query.isFetching)} onRetry={() => { for (const g of all) if (g.query.error) void g.query.refetch(); }} />}
    {waiting && (stands ? <Loading className="visually-hidden">Loading runs…</Loading> : <PageLoading>Loading runs…</PageLoading>)}
    <Stays ready={!waiting || !stands}>
    {!pending && !error && groups.length === 0 && (filtered ? <EmptyState icon="agents" title="No agent runs match.">Choose Any in a filter to see more runs.</EmptyState>
      : <EmptyState icon="agents" title="No agent runs yet.">Runs you and others start from an issue’s Agent runs section show here.</EmptyState>)}
    {!pending && groups.map(({ group, runs: list, count, query }) => {
      const folded = group === "finished" && groups.length > 1;
      const head = <>{groupHead[group].icon}<span>{groupHead[group].title}</span> <span className="count">{count}</span></>;
      const rows = <ul className="feed-rows" aria-label={groupHead[group].title}>{list.map((r) => <RunRow key={r.id} run={r} requester={requester(r)} />)}</ul>;
      return <details key={group} className={`plan-group feed-group ${group}`} open={!folded}>
        <summary className="plan-group-head"><NavIcon name="expand" />{head}</summary>
        {rows}
        <LoadMore query={query} rows={`.feed-group.${group} .run-row .feed-title`} className="secondary feed-more">Load more runs<span className="visually-hidden"> in {groupHead[group].title}</span></LoadMore>
      </details>;
    })}
    </Stays>
  </section>;
}

function RunRow({ run: r, requester }: { run: AgentRun; requester: string }) {
  const { workspace } = useScope();
  const tone = runTone[r.state];
  const to = { workspace, page: "agents" as const, item: r.id };
  return <li className="feed-row run-row" onClick={rowClick(() => { navigate(to); })}>
    <div className="feed-main">
      <Go className="feed-title" to={to} hint={r.issueTitle}>{r.issueTitle}
        <span className="visually-hidden"> — {r.agentName} · {r.pipelineName} v{r.pipelineVersion}</span></Go>
      <p className="feed-sub">
        <span className="feed-key">{r.issueKey}</span>
        {/* What is wrong comes before who ran it, so a narrow row never hides it (P23-002). */}
        {r.stale && <span className="flag warn">No heartbeat</span>}
        {r.budgetBreached && <span className="flag danger">Budget exceeded</span>}
        {r.costUnknown && !r.budgetBreached && <InfoTip className="flag" text="Usage was reported without a cost, so money limits cannot be checked for it.">Cost unknown</InfoTip>}
        <span className="feed-context" aria-hidden="true" {...cut(`${r.agentName} · ${r.pipelineName} v${String(r.pipelineVersion)}`)}>{r.agentName} · {r.pipelineName} v{r.pipelineVersion}</span>
        <span>{requestedBy(requester)}</span>
      </p>
    </div>
    <div className="feed-aside">
      <span className="run-row-state"><span className={`lozenge tone-${tone}`}><ToneIcon tone={tone} /><span className={`run-state run-${r.state}`}>{runStateLabel[r.state]}</span></span></span>
      <span className="run-row-pr">{isHttps(r.pullRequestUrl) && <a href={r.pullRequestUrl} target="_blank" rel="noreferrer">PR #{r.pullRequestNumber}</a>}</span>
      <time className="feed-time" dateTime={r.updatedAt} {...tip(`Updated ${formatDateTime(r.updatedAt)}`)}>{formatWhen(r.updatedAt)}</time>
    </div>
  </li>;
}

/** What a run reported, in order, in pages of 50. */
function useRunEvents(id: string, poll: number | false) {
  const { workspace } = useScope();
  const key = useKey();
  return useInfiniteQuery({
    queryKey: key("agent-runs", "events", id),
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/agent-runs/{agentRun}/events", {
      params: { path: { workspace, agentRun: id }, query: { after: pageParam, limit: 50 } }, signal })),
    getNextPageParam: (last) => last.hasMore ? last.items.at(-1)?.seq : undefined,
    refetchInterval: poll,
  });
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
  useTitle(run ? `${run.pipelineName} on ${run.issueKey}` : "Agent run");
  const project = projects.find((p) => p.id === run?.projectId);
  const contributor = project?.capabilities.mutateIssues ?? false;
  // Stage dependencies come from the published version; project readers without pipeline access see the list of stages alone.
  const versions = useQuery({
    queryKey: key("pipeline-versions", run?.pipelineId, "run"),
    enabled: Boolean(run) && (contributor || (project?.capabilities.administer ?? false)),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/pipelines/{pipeline}/versions", {
      params: { path: { workspace, project: run?.projectId ?? "", pipeline: run?.pipelineId ?? "" } }, signal })).items,
  });
  const events = useRunEvents(id, poll);
  // The page is drawn once, with its graph and its activity, or without the one that failed (ADR 0185 §1, R06-2). It stays from
  // then on: a part that is asked for again must not take away an answer being typed.
  const [shown, setShown] = useState(false);
  if (run && !versions.isLoading && !events.isPending && !shown) setShown(true);
  const on = useOnScreen();
  useEffect(() => { if (shown && on) heading.current?.focus(); }, [shown, on]); // move focus to the run once it is shown
  const back = <p className="run-back"><Go to={{ workspace, page: "agents" }}><NavIcon name="expand" />All runs</Go></p>;
  // A failed refetch keeps what is on screen, and an answer being typed. A run that is gone, or no longer the reader's, goes.
  const refused = query.error instanceof APIError && (query.error.status === 404 || query.error.status === 403);
  if (refused || !run || !shown) return <section aria-labelledby="run-title" className="page-column run-detail">
    {back}
    <div className="run-title"><h1 id="run-title" tabIndex={-1}>Agent run</h1></div>
    {refused ? <p role="status" className="muted">This agent run is not available.</p>
      : query.error && !run ? <LoadFailed what="This agent run" error={query.error} busy={query.isFetching} onRetry={() => query.refetch()} />
        : <PageLoading>Loading run…</PageLoading>}
  </section>;
  const definition = versions.data?.find((v) => v.number === run.pipelineVersion)?.definition;
  const stages = (run.stages ?? []).map((s) => ({ ...s, needs: definition?.stages.find((d) => d.id === s.id)?.needs ?? [] }));
  const pending = (run.approvals ?? []).filter((a) => a.state === "pending");
  const decided = (run.approvals ?? []).filter((a) => a.state !== "pending");
  const stageName = (stageId: string | undefined) => stages.find((s) => s.id === stageId)?.name ?? stageId;
  const usage = run.usage;
  const used = usage && (usage.inputTokens > 0 || usage.outputTokens > 0 || usage.costUnknown || (usage.costMinor ?? 0) > 0);
  const pullRequest = isHttps(run.pullRequestUrl) && run.pullRequestUrl;
  const stageMeta = (s: (typeof stages)[number]) => [
    s.needs.length > 0 && <>after {s.needs.map(stageName).join(", ")}</>,
    s.approval && <>needs approval to start</>,
    s.attempts > 1 && <>attempt {s.attempts}</>,
    s.startedAt && s.finishedAt && <>took {runDuration(s.startedAt, s.finishedAt)}</>,
    s.startedAt && !s.finishedAt && <>since {when(s.startedAt)}</>,
  ].filter(Boolean).map((part, i) => <span key={i}>{part}</span>);
  // The graph earns its space only when stages depend on each other; the list carries the same content.
  const ordered = stages.some((s) => s.needs.length > 0);
  return <section aria-labelledby="run-title" className="page-column run-detail">
    {back}
    {query.error && <LoadFailed inline what="The latest state of this run" error={query.error} busy={query.isFetching} onRetry={() => query.refetch()} />}
    <header className="run-head">
      <div className="run-title">
        <h1 id="run-title" ref={heading} tabIndex={-1}>{run.pipelineName}<span className="visually-hidden"> on {run.issueKey}</span></h1>
        <p className="muted">{run.agentName} on <Go className="key-title" to={{ workspace, project: run.projectId, issue: run.issueId }}><code>{run.issueKey}</code> {run.issueTitle}</Go></p>
        <p className="run-outcome"><RunState run={run} cost={false} /> <span>{runOutcome(run, !contributor ? "wait" : pending.some((a) => a.kind === "question") ? "answer" : "decide")}</span></p>
      </div>
      {(pullRequest || contributor) && <div className="run-actions">
        {pullRequest && <a className="button" href={pullRequest} target="_blank" rel="noreferrer">Review pull request #{run.pullRequestNumber}</a>}
        {contributor && <RunControls run={run} onDeleted={() => { navigate({ workspace, page: "agents" }, true); }} />}
      </div>}
    </header>

    <div className="run-body">
      <div className="run-main">
        {/* For who can decide; the sentence beside the state tells everyone else what the run waits for. */}
        {contributor && pending.length > 0 && <section aria-labelledby="approvals-title" className="run-attention">
          <h2 id="approvals-title">Waiting for a decision</h2>
          <ul className="approval-list" aria-label="Pending approvals">{pending.map((a) => <ApprovalItem key={a.id} approval={a} />)}</ul>
        </section>}

        <section aria-labelledby="stages-title">
          <h2 id="stages-title">Progress</h2>
          {ordered && <StageGraph stages={stages} stateLabel={(s) => stageStateLabel[s as keyof typeof stageStateLabel]}
            caption="Arrows point from a stage to the stages that wait for it." />}
          {stages.length === 0 ? <p className="muted">No stages started yet.</p> : <ol aria-label="Stages" className="stage-steps">{stages.map((s) => <li key={s.id} className={`tone-${stageTone[s.state]}`}>
            <ToneIcon tone={stageTone[s.state]} />
            <strong>{s.name}</strong><span className="visually-hidden">: </span><span className="stage-state">{stageStateLabel[s.state]}</span>
            <span className="stage-meta">{stageMeta(s)}</span>
          </li>)}</ol>}
          <EventLog run={run} events={events} stageName={stageName} />
        </section>

        {decided.length > 0 && <section aria-labelledby="decisions-title">
          <h2 id="decisions-title">Decisions</h2>
          <ul aria-label="Decided approvals" className="run-decisions">{decided.map((a) => <li key={a.id} className={`tone-${decisionTone[a.state]}`}>
            <p className="run-decision"><ToneIcon tone={decisionTone[a.state]} />
              <span>{approvalKindLabel[a.kind]}{a.stageId && <> for {stageName(a.stageId)}</>}: {decisionLabel(a)}</span>
              {a.decidedAt && <span className="muted">{when(a.decidedAt)}</span>}</p>
            {a.comment && <p>“{a.comment}”</p>}
            {a.kind === "question" && <dl className="run-facts">
              <dt>Question</dt><dd><pre className="release-notes" tabIndex={0}>{questionOf(a) ?? a.summary}</pre></dd>
              {a.answer !== undefined && <><dt>Answer</dt><dd><pre className="release-notes" tabIndex={0}>{a.answer}</pre></dd></>}
            </dl>}
            {/* Only the newest plan is shown: one that was sent back is replaced by the next (ADR 0205). */}
            {a.state === "changes_requested" ? <dl className="run-facts"><dt>Changes</dt><dd><pre className="release-notes" tabIndex={0}>{a.answer}</pre></dd></dl> : <>
            {a.kind === "plan" && <PlanDetails approval={a} label={run.issueKey} />}
            {(a.kind === "permission" || a.kind === "stage" || a.kind === "merge" || a.kind === "custom" || unreadable(a)) && <AgentCall approval={a} label={run.issueKey} />}
            </>}
          </li>)}</ul>
        </section>}
      </div>

      {/* Who, when, which agent and what it cost: reference facts beside the work, as the issue view's properties. */}
      <aside className="run-aside" aria-labelledby="facts-title">
        <h2 id="facts-title">Details</h2>
        <dl className="run-facts">
          <dt>Requested by</dt><dd>{requester(run)}</dd>
          <dt>Requested</dt><dd>{when(run.createdAt)}</dd>
          {run.followUpOf && <><dt>Follows up</dt><dd><Go to={{ workspace, page: "agents", item: run.followUpOf }}>The earlier run</Go> on pull request #{run.pullRequestNumber}</dd></>}
          {run.followCi && <><dt>After the pull request</dt><dd>Follows CI and fixes failed checks</dd></>}
          {run.instructions && <><dt>Instructions</dt><dd className="run-instructions">{run.instructions}</dd></>}
          {run.finishedAt && <><dt>Finished</dt><dd>{when(run.finishedAt)}</dd></>}
          {!run.finishedAt && run.state === "running" && <><dt>Last update</dt><dd>{when(run.updatedAt)}</dd></>}
          <dt>Agent</dt><dd>{run.agentName}</dd>
          <dt>Pipeline</dt><dd>{run.pipelineName}, version {run.pipelineVersion}</dd>
          {run.lease?.heartbeatAt && !run.finishedAt && <><dt>Connection</dt><dd>{run.stale ? <strong className="run-warn">The agent seems disconnected. </strong> : null}Last heartbeat {when(run.lease.heartbeatAt)}, lease until {when(run.lease.expiresAt)}</dd></>}
        </dl>
        <section aria-labelledby="usage-title">
          <h3 id="usage-title">Usage and budget</h3>
          {usage ? used || usage.reservation || run.budgetBreached ? <dl className="run-facts">
            {used ? <><dt>Tokens</dt><dd>{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out</dd>
            <dt>Cost</dt><dd>{usage.costUnknown || usage.costMinor === undefined ? "Cost unknown: the model has no price set, so only token limits apply." : money(usage.costMinor, usage.currency)}</dd></> : <><dt>Usage</dt><dd>None reported yet.</dd></>}
            <dt>Budget</dt><dd>{run.budgetBreached ? <strong className="run-warn">Exceeded; cancellation requested.</strong> : "Within budget."}{(usage.estimateMinor > 0 || usage.estimateTokens > 0) && ` ${usage.reservation === "settled" ? "It had reserved" : usage.reservation === "released" ? "It no longer reserves" : "Reserved"} ${money(usage.estimateMinor, usage.currency)} and ${usage.estimateTokens.toLocaleString()} tokens.`}</dd>
          </dl> : <p className="muted">No usage reported.</p> : <p className="muted">No usage reported.</p>}
        </section>
      </aside>
    </div>
  </section>;
}

function EventLog({ run, events, stageName }: { run: AgentRun; events: ReturnType<typeof useRunEvents>; stageName: (id: string | undefined) => string | undefined }) {
  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  const links = items.some((e) => e.pullRequest ?? e.artifacts.length > 0);
  // Events of a run mostly share its day: show the time alone then, with the full stamp on hover.
  const day = (iso: string) => formatDateTime(iso, { dateStyle: "short" });
  const stamp = (iso: string) => <time dateTime={iso} {...tip(formatDateTime(iso))}>
    {formatDateTime(iso, day(iso) === day(run.createdAt) ? { timeStyle: "medium" } : undefined)}</time>;
  return <section aria-labelledby="events-title">
    <h3 id="events-title">Activity</h3>
    {events.error && <LoadFailed inline what="Activity" error={events.error} busy={events.isFetching} onRetry={() => events.refetch()} />}
    {events.isPending && <Loading>Loading activity…</Loading>}
    {events.data && items.length === 0 && <p className="muted">The agent has not reported anything yet.</p>}
    {items.length > 0 && <TableScroll label="Activity table"><table className="events">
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
    </table></TableScroll>}
    <LoadMore query={events} rows=".events tbody tr">Load more activity</LoadMore>
  </section>;
}

function PlanDetails({ approval, label }: { approval: Approval; label: string }) {
  const plan = planOf(approval);
  return plan && <details className="folded"><summary><NavIcon name="expand" />Plan<span className="visually-hidden"> for {label}</span></summary><PlanView plan={plan} label={label} /></details>;
}
