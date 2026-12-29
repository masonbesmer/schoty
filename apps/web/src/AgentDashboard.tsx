import type { components } from "@schoty/sdk";
import { NavIcon } from "@schoty/design-tokens";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentCall } from "./AgentCall.tsx";
import { ApprovalItem, PlanView, RunControls, RunFlags, RunState, ToneIcon, useNow, usePoll } from "./AgentRuns.tsx";
import { StageGraph } from "./StageGraph.tsx";
import { approvalKindLabel, decisionLabel, decisionTone, eventGroups, isHttps, isWorking, planOf, questionOf, runDuration, runOutcome, runStart, runStateLabel, runTone, stageProgress, stageStateLabel, stageTone, stateGroups, unreadable, useAgentProfiles, waitingFirst, waitsForPerson, type AgentRun, type Approval } from "./agents.ts";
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
import { Loading } from "./loading.tsx";
import { Stays, useOnScreen, useStill } from "./keep.tsx";
import { useStands } from "./settled.ts";
import { TableScroll } from "./Table.tsx";
import { cut, tip } from "./tooltip.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { LoadMore, remaining } from "./LoadMore.tsx";
import { counted } from "./naming.ts";
import { ErrorState, Marker, Progress, SearchSelect, SkeletonList, SkeletonText, SuccessState, flashChanged, useFlashOnChange } from "./ux/index.ts";

/** A stage's place on the timeline: done, at work and failed are drawn apart by shape as well as colour (ux.css). */
const markTone: Partial<Record<NonNullable<AgentRun["stages"]>[number]["state"], "done" | "active" | "failed">> = { succeeded: "done", running: "active", failed: "failed" };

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
  const { workspace, projects, role } = useScope();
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
      {/* Searchable filters, Any recommended, the projects and agents chosen lately first (choice overload, working memory). */}
      <form className="feed-tools" aria-label="Filter runs" onSubmit={(e) => { e.preventDefault(); }}>
        <SearchSelect label="State" value={state} recommended="" onChange={(value) => { show({ state: value || undefined }); }}
          options={[{ value: "", label: "Any" }, ...stateGroups.flatMap((group) => group.states.map((s) => ({ value: s, label: runStateLabel[s], group: group.label })))]} />
        <SearchSelect label="Project" value={project} recommended="" recentKey={`recent:runs-project:${workspace}`} onChange={(value) => { show({ in: value || undefined }); }}
          options={[{ value: "", label: "Any" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
        {!guest && <SearchSelect label="Agent" value={profile} recommended="" recentKey={`recent:run-agent:${workspace}`} onChange={(value) => { show({ agent: value || undefined }); }}
          options={[{ value: "", label: "Any" }, ...profiles.map((p) => ({ value: p.id, label: p.displayName }))]} />}
      </form>
    </div>
    {error && <LoadFailed what="Agent runs" error={error} busy={all.some((g) => g.query.isFetching)} onRetry={() => { for (const g of all) if (g.query.error) void g.query.refetch(); }} />}
    {waiting && (stands ? <Loading className="visually-hidden">Loading runs…</Loading> : <SkeletonList tall rows={6} label="Loading runs…" />)}
    <Stays ready={!waiting || !stands}>
    {!pending && !error && groups.length === 0 && (filtered ? <EmptyState icon="agents" title="No agent runs match.">Choose Any in a filter to see more runs.</EmptyState>
      : <EmptyState icon="agents" title="No agent runs yet.">Runs you and others start from an issue’s Agent runs section show here.</EmptyState>)}
    {!pending && groups.map(({ group, runs: list, count, query }) => {
      const folded = group === "finished" && groups.length > 1;
      const head = <>{groupHead[group].icon}<span>{groupHead[group].title}</span> <span className="count">{count}</span></>;
      // What waits for a person leads its group (Zeigarnik effect, serial position).
      const rows = <ul className="feed-rows" aria-label={groupHead[group].title}>{waitingFirst(list).map((r) => <RunRow key={r.id} run={r} requester={requester(r)} />)}</ul>;
      return <details key={group} className={`plan-group feed-group ${group}`} open={!folded}>
        <summary className="plan-group-head"><NavIcon name="expand" />{head}</summary>
        {rows}
        <LoadMore query={query} rows={`.feed-group.${group} .run-row .feed-title`} className="secondary feed-more">
          {count > list.length ? `Show ${String(count - list.length)} more` : "Load more"}<span className="visually-hidden"> in {groupHead[group].title}</span></LoadMore>
      </details>;
    })}
    </Stays>
  </section>;
}

function RunRow({ run: r, requester }: { run: AgentRun; requester: string }) {
  const { workspace } = useScope();
  const tone = runTone[r.state];
  const to = { workspace, page: "agents" as const, item: r.id };
  const working = isWorking(r.state);
  // A run at work counts its time, so it never looks frozen (Doherty threshold); a state that changes under the reader is cued.
  const now = useNow(30_000, working);
  const row = useFlashOnChange<HTMLLIElement>(r.state, `The run on ${r.issueKey} is now: ${runStateLabel[r.state]}.`);
  return <li ref={row} className="feed-row run-row" onClick={rowClick(() => { navigate(to); })}>
    <div className="feed-main">
      <Go className="feed-title" to={to} hint={r.issueTitle}>{r.issueTitle}
        <span className="visually-hidden"> — {r.agentName} · {r.pipelineName} v{r.pipelineVersion}</span></Go>
      <p className="feed-sub">
        {waitsForPerson(r) && <Marker tone="attention">Waiting for you</Marker>}
        <span className="feed-key">{r.issueKey}</span>
        {/* What is wrong comes before who ran it, so a narrow row never hides it (P23-002). */}
        <RunFlags run={r} />
        <span className="feed-context" aria-hidden="true" {...cut(`${r.agentName} · ${r.pipelineName} v${String(r.pipelineVersion)}`)}>{r.agentName} · {r.pipelineName} v{r.pipelineVersion}</span>
        <span>{requestedBy(requester)}</span>
      </p>
    </div>
    <div className="feed-aside">
      <span className="run-row-state"><span className={`lozenge tone-${tone}`}><ToneIcon tone={tone} /><span className={`run-state run-${r.state}`}>{runStateLabel[r.state]}</span></span>
        {working && <span className="run-elapsed"><span className="run-pulse" aria-hidden="true" /><span className="visually-hidden">for </span>{runDuration(runStart(r), new Date(now).toISOString())}</span>}</span>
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
  // A run at work counts its time and its last heartbeat, so it never looks frozen (Doherty threshold).
  const working = run !== undefined && isWorking(run.state);
  const now = useNow(5_000, working);
  // A state that changes under the reader is cued where it is said (selective attention); the first one is not a change.
  const outcome = useRef<HTMLParagraphElement>(null);
  const seen = useRef<AgentRun["state"]>(undefined);
  const state = run?.state;
  useEffect(() => {
    if (state && seen.current && seen.current !== state) flashChanged(outcome.current, `The run is now: ${runStateLabel[state]}.`);
    if (state) seen.current = state;
  }, [state]);
  const back = <p className="run-back"><Go to={{ workspace, page: "agents" }}><NavIcon name="expand" />All runs</Go></p>;
  // A failed refetch keeps what is on screen, and an answer being typed. A run that is gone, or no longer the reader's, goes.
  const refused = query.error instanceof APIError && (query.error.status === 404 || query.error.status === 403);
  if (refused || !run || !shown) return <section aria-labelledby="run-title" className="page-column run-detail">
    {back}
    <div className="run-title"><h1 id="run-title" tabIndex={-1}>Agent run</h1></div>
    {refused ? <p role="status" className="muted">This agent run is not available.</p>
      : query.error && !run ? <LoadFailed what="This agent run" error={query.error} busy={query.isFetching} onRetry={() => query.refetch()} />
        : <SkeletonText lines={4} label="Loading run…" />}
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
  const progress = stageProgress(stages);
  const ended = run.state === "succeeded" || run.state === "failed";
  const nowIso = new Date(now).toISOString();
  const beat = run.lease?.heartbeatAt;
  // The one recommended next step is filled (Von Restorff): the pull request when there is one, else what moves the run on.
  const review = pullRequest && <a className="button" href={pullRequest} target="_blank" rel="noreferrer">Review pull request #{run.pullRequestNumber}</a>;
  const controls = contributor && <RunControls run={run} primary={!pullRequest} onDeleted={() => { navigate({ workspace, page: "agents" }, true); }} />;
  const tokens = usage ? usage.inputTokens + usage.outputTokens : 0;
  const spent = [
    progress.total > 0 && `${String(progress.done)} of ${String(progress.total)} ${progress.total === 1 ? "stage" : "stages"} done`,
    run.finishedAt && `took ${runDuration(runStart(run), run.finishedAt)}`,
    tokens > 0 && `${tokens.toLocaleString()} tokens`,
    usage && used && (usage.costUnknown || usage.costMinor === undefined ? "cost unknown" : `cost ${money(usage.costMinor, usage.currency)}`),
  ].filter((part): part is string => Boolean(part));
  const summary = spent.length > 0 && <p>{spent.join(" · ").replace(/^./u, (first) => first.toUpperCase())}.</p>;
  const failedIn = stages.find((s) => s.state === "failed");
  return <section aria-labelledby="run-title" className="page-column run-detail">
    {back}
    {query.error && <LoadFailed inline what="The latest state of this run" error={query.error} busy={query.isFetching} onRetry={() => query.refetch()} />}
    <header className="run-head">
      <div className="run-title">
        <h1 id="run-title" ref={heading} tabIndex={-1}>{run.pipelineName}<span className="visually-hidden"> on {run.issueKey}</span></h1>
        <p className="muted">{run.agentName} on <Go className="key-title" to={{ workspace, project: run.projectId, issue: run.issueId }}><code>{run.issueKey}</code> {run.issueTitle}</Go></p>
        <p className="run-outcome" ref={outcome}><RunState run={run} cost={false} /> <span>{runOutcome(run, !contributor ? "wait" : pending.some((a) => a.kind === "question") ? "answer" : "decide")}</span>
          {working && <span className="run-live"><span className="run-pulse" aria-hidden="true" />At work for {runDuration(runStart(run), nowIso)}
            {beat && <>, last heartbeat {runDuration(beat, nowIso)} ago</>}</span>}</p>
      </div>
      {!ended && (review || controls) && <div className="run-actions">{review}{controls}</div>}
    </header>

    {/* The end of a run is designed (peak-end rule): what it did and the next step, or what went wrong, what was kept and how to
        go on. A failure is shown as plainly as a success (cognitive bias). */}
    {run.state === "succeeded" && <SuccessState focus={false} title={pullRequest ? `Pull request #${String(run.pullRequestNumber)} is ready for review` : "The run finished"}
      next={(review || controls) && <>{review}{controls}</>}>{summary}</SuccessState>}
    {run.state === "failed" && <ErrorState focus={false} live={false} title={failedIn ? `The run stopped in ${failedIn.name}` : "The run stopped"}
      kept={<>The activity, decisions and usage below stay.{pullRequest && ` Pull request #${String(run.pullRequestNumber)} and the work pushed to it stay too.`}</>}
      other={(review || controls) && <>{review}{controls}</>}>
      <p>{run.error ? <>The agent reported: {run.error}</> : "The agent reported an error without saying more."}</p>{summary}
    </ErrorState>}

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
          {/* Done of all, then the stages joined by one line with the current one marked (goal-gradient, uniform connectedness). */}
          {stages.length > 0 && <Progress className="stage-progress" done={progress.done} total={progress.total} label="Stages" />}
          {stages.length === 0 ? <EmptyState className="compact" icon="agents" title="No stages started yet.">Each stage of the pipeline is listed here, joined in order, as the agent starts it.</EmptyState> : <ol aria-label="Stages" className="ux-timeline stage-steps">{stages.map((s) =>
            <li key={s.id} className={`tone-${stageTone[s.state]}`} aria-current={s.id === progress.current && s.state === "running" ? "step" : undefined}>
            <span className="ux-timeline-mark" data-tone={markTone[s.state]} />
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
          {run.followUpOf && <><dt>Follows up</dt><dd><Go to={{ workspace, page: "agents", item: run.followUpOf }}>The earlier run</Go></dd></>}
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
            {used ? <><dt>Tokens</dt><dd>{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out
              {/* Used of what the run reserved, as a bar only while it is within it, so the bar never says less than was spent. */}
              {usage.estimateTokens > 0 && tokens <= usage.estimateTokens && <Progress compact done={tokens} total={usage.estimateTokens} label="Tokens used of those reserved" unit="tokens reserved" />}</dd>
            <dt>Cost</dt><dd>{usage.costUnknown || usage.costMinor === undefined ? "Cost unknown: the model has no price set, so only token limits apply." : money(usage.costMinor, usage.currency)}</dd></> : <><dt>Usage</dt><dd>None reported yet.</dd></>}
            <dt>Budget</dt><dd>{run.budgetBreached ? <strong className="run-warn">Exceeded; cancellation requested.</strong> : "Within budget."}{(usage.estimateMinor > 0 || usage.estimateTokens > 0) && ` ${usage.reservation === "settled" ? "It had reserved" : usage.reservation === "released" ? "It no longer reserves" : "Reserved"} ${money(usage.estimateMinor, usage.currency)} and ${usage.estimateTokens.toLocaleString()} tokens.`}</dd>
          </dl> : <p className="muted">No usage reported.</p> : <p className="muted">No usage reported.</p>}
        </section>
      </aside>
    </div>
  </section>;
}

/** An update longer than this many lines, or characters, folds to its first line with the count (chunking). */
const FOLD_LINES = 4, FOLD_CHARS = 400;

function Message({ text }: { text: string }) {
  const lines = text.split("\n");
  if (lines.length <= FOLD_LINES && text.length <= FOLD_CHARS) return <>{text}</>;
  return <details className="event-more"><summary><span className="event-first">{lines[0]}</span>
    <span className="muted"> ({lines.length > 1 ? `${String(lines.length)} lines` : `${String(text.length)} characters`})</span></summary>
    <pre>{text}</pre></details>;
}

/**
 * What the run reported, oldest first, in one table chunked by stage (chunking, common region): each run of updates from one
 * stage under a heading row that names it and counts its updates. A long update folds to its first line.
 */
function EventLog({ run, events, stageName }: { run: AgentRun; events: ReturnType<typeof useRunEvents>; stageName: (id: string | undefined) => string | undefined }) {
  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  const more = remaining(events.data?.pages.at(-1)?.total, items.length, 50);
  const links = items.some((e) => e.pullRequest ?? e.artifacts.length > 0);
  const groups = eventGroups(items);
  // Events of a run mostly share its day: show the time alone then, with the full stamp on hover.
  const day = (iso: string) => formatDateTime(iso, { dateStyle: "short" });
  const stamp = (iso: string) => <time dateTime={iso} {...tip(formatDateTime(iso))}>
    {formatDateTime(iso, day(iso) === day(run.createdAt) ? { timeStyle: "medium" } : undefined)}</time>;
  return <section aria-labelledby="events-title">
    <h3 id="events-title">Activity</h3>
    {events.error && <LoadFailed inline what="Activity" error={events.error} busy={events.isFetching} onRetry={() => events.refetch()} />}
    {events.isPending && <SkeletonList rows={3} label="Loading activity…" />}
    {events.data && items.length === 0 && <p className="muted">The agent has not reported anything yet.</p>}
    {items.length > 0 && <TableScroll label="Activity table"><table className="events">
      <thead><tr><th scope="col">Time</th><th scope="col">Update</th>{links && <th scope="col">Links</th>}</tr></thead>
      {groups.map((group) => <tbody key={group.items[0]?.seq}>
        <tr className="event-stage-head"><th scope="rowgroup" colSpan={links ? 3 : 2}>{group.stage ? stageName(group.stage) : "The run"}
          <span className="muted"> · {group.items.length === 1 ? "1 update" : `${String(group.items.length)} updates`}</span></th></tr>
        {group.items.map((e) => <tr key={e.seq}>
          <td className="when">{stamp(e.createdAt)}</td>
          <td className="message">{e.stageState && <span className="run-state">{stageStateLabel[e.stageState]}{e.message ? ": " : ""}</span>}{e.message && <Message text={e.message} />}</td>
          {links && <td><span className="event-links">
            {e.pullRequest && (isHttps(e.pullRequest.url) ? <a href={e.pullRequest.url} target="_blank" rel="noreferrer">Pull request #{e.pullRequest.number}</a> : <span>Pull request #{e.pullRequest.number}</span>)}
            {e.artifacts.map((a, i) => isHttps(a.url) ? <a key={i} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.kind}</a> : <span key={i}>{a.label ?? a.kind}</span>)}
          </span></td>}
        </tr>)}
      </tbody>)}
    </table></TableScroll>}
    {/* With the server's count of the run's events (ADR 0210), how many the next page brings. */}
    <LoadMore query={events} rows=".events tbody tr:not(.event-stage-head)">{more ? `Show ${counted(more, "more update")}` : "Load more activity"}</LoadMore>
  </section>;
}

function PlanDetails({ approval, label }: { approval: Approval; label: string }) {
  const plan = planOf(approval);
  return plan && <details className="folded"><summary><NavIcon name="expand" />Plan<span className="visually-hidden"> for {label}</span></summary><PlanView plan={plan} label={label} /></details>;
}
