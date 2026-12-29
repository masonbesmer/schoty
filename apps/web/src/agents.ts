import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, data } from "./api.ts";
import { agentProfilesRead } from "./issueReads.ts";
import { useKey, useScope } from "./issues.ts";

export type AgentProfile = components["schemas"]["AgentProfile"];
export type Pipeline = components["schemas"]["Pipeline"];
export type AgentRun = components["schemas"]["AgentRun"];
export type Approval = components["schemas"]["Approval"];

export const runStateLabel: Record<components["schemas"]["AgentRunState"], string> = {
  queued: "Needs start approval", ready: "Ready", leased: "Claimed", running: "Running", waiting_approval: "Waiting for approval",
  cancel_requested: "Cancel requested", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled", unknown: "Unknown (agent lost)",
};

export const approvalKindLabel: Record<Approval["kind"], string> = { start: "Start", stage: "Stage", merge: "Merge", custom: "Other", question: "Question", plan: "Plan", permission: "Tool outside the plan" };

/** What became of a request, for the run page's Decisions; a question is answered rather than approved. */
export function decisionLabel({ kind, state }: Pick<Approval, "kind" | "state">): string {
  return kind === "question" && state === "approved" ? "Answered" : approvalStateLabel[state];
}
const approvalStateLabel: Record<Approval["state"], string> = { pending: "Pending", approved: "Approved", rejected: "Rejected", expired: "Expired", canceled: "Canceled", changes_requested: "Changes requested" };

/** Agent profiles of the workspace: every member may read them, a guest may not (P12-014). */
export function useAgentProfiles(enabled = true) {
  return useQuery({ ...agentProfilesRead(useScope()), enabled });
}

/** Pipelines of a project; contributors and managers may read them. */
export function usePipelines(project: string | undefined, enabled = true) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("pipelines", project),
    enabled: Boolean(project) && enabled,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/pipelines", { params: { path: { workspace, project: project ?? "" } }, signal })).items,
  });
}

export const stageStateLabel: Record<NonNullable<AgentRun["stages"]>[number]["state"], string> = {
  pending: "Pending", running: "Running", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled",
};

/**
 * How a run or stage state reads at a glance: a status category's lozenge pair and icon, danger for a failure, or a warning
 * for a run nobody hears from any more. Runs that wait for someone keep the to-do tone: their names say who is waited for,
 * and a warning on every row would be no signal.
 */
export type RunTone = "backlog" | "todo" | "active" | "done" | "canceled" | "failed" | "warn";
export const runTone: Record<AgentRun["state"], RunTone> = {
  queued: "todo", ready: "todo", waiting_approval: "todo", leased: "active", running: "active", cancel_requested: "active",
  succeeded: "done", failed: "failed", canceled: "canceled", unknown: "warn",
};
export const stageTone: Record<keyof typeof stageStateLabel, RunTone> = {
  pending: "todo", running: "active", succeeded: "done", failed: "failed", canceled: "canceled",
};

export const decisionTone: Record<Approval["state"], RunTone> = {
  pending: "todo", approved: "done", rejected: "failed", expired: "canceled", canceled: "canceled", changes_requested: "todo",
};

/** A run's length in words: "45s", "12 min", "2 h 5 min". */
export function runDuration(from: string, to: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  const rest = minutes % 60;
  return `${String(Math.floor(minutes / 60))} h${rest ? ` ${String(rest)} min` : ""}`;
}

/**
 * When an approval expires, in words relative to now: "Expires in 45 min", "Expires in 3 h", "Expires in 2 days", or
 * "Expired". `soon` is the last hour, when the card warns, because a missed approval stops the run. `expired` ones can no
 * longer be decided.
 */
export function approvalExpiry(expiresAt: string, now: number = Date.now()): { text: string; soon: boolean; expired?: boolean } {
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) return { text: "Expired", soon: false, expired: true };
  const minutes = Math.floor(left / 60_000);
  if (minutes < 1) return { text: "Expires in under a minute", soon: true };
  if (minutes < 60) return { text: `Expires in ${String(minutes)} min`, soon: true };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { text: `Expires in ${String(hours)} h`, soon: false };
  return { text: `Expires in ${String(Math.floor(hours / 24))} days`, soon: false };
}

/** Requests in the order they run out, soonest first; those already expired at `now`, which nobody can decide, come last. */
export function byExpiry<T extends Pick<Approval, "expiresAt">>(requests: readonly T[], now: number): T[] {
  const at = (request: T) => Date.parse(request.expiresAt);
  return [...requests].sort((a, b) => Number(at(a) <= now) - Number(at(b) <= now) || at(a) - at(b));
}

type GitLink = components["schemas"]["GitLink"];
const ended = (run: AgentRun) => run.state === "succeeded" || run.state === "failed" || run.state === "canceled";

/**
 * Whether an agent can be sent back to the run's pull request (ADR 0199): the run ended, no other run of the issue is at
 * work on it or follows this one up, and it is not known to be closed. After a merge the changes get a new pull request
 * (ADR 0207). `runs` are the issue's, newest first.
 */
export function canFollowUp(run: AgentRun, runs: readonly AgentRun[], links: readonly Pick<GitLink, "url" | "state">[]): boolean {
  if (!ended(run) || !isHttps(run.pullRequestUrl)) return false;
  const state = links.find((link) => link.url === run.pullRequestUrl)?.state;
  return state !== "closed" && runs.every((other) => (other.pullRequestUrl !== run.pullRequestUrl && other.followUpOf !== run.id) || ended(other));
}

/** The newest run that worked on a pull request; `runs` are newest first. */
export const newestRunOn = (url: string | undefined, runs: readonly AgentRun[]) => runs.find((run) => url !== undefined && run.pullRequestUrl === url);

/** Whether a run can be deleted (ADR 0203): it failed or was canceled. A succeeded one is the record of its work. */
export const canDelete = (run: Pick<AgentRun, "state">) => run.state === "failed" || run.state === "canceled";

/** What cancelling a run in this state does, for the question before it. */
export function cancelEffect(state: AgentRun["state"]): string {
  if (state === "queued" || state === "ready") return "It ends without starting.";
  if (state === "unknown") return "The agent stopped reporting. Cancelling ends the run; work it already pushed stays.";
  return "The agent is asked to stop. Work it has not reported or pushed is lost.";
}

/** Whether the agent is changing its plan (ADR 0205): its newest plan was sent back, and it has not asked again. `approvals` are oldest first. */
export const revisesPlan = (run: Pick<AgentRun, "state" | "approvals">): boolean =>
  run.state === "running" && (run.approvals ?? []).filter((a) => a.kind === "plan").at(-1)?.state === "changes_requested";

/** When the run's work began: its first stage start, else when it was requested. */
export function runStart(run: AgentRun): string {
  return (run.stages ?? []).map((s) => s.startedAt).filter((t) => t !== undefined).sort()[0] ?? run.createdAt;
}

/** One plain sentence on where a run stands, shown after its state badge (so it does not repeat the state); `waits`: what the reader can do about a paused one. */
export function runOutcome(run: AgentRun, waits: "answer" | "decide" | "wait" = "answer"): string {
  const took = run.finishedAt && runDuration(runStart(run), run.finishedAt);
  switch (run.state) {
    case "succeeded": return took ? `Finished in ${took}.` : "Finished.";
    case "failed": return `Stopped${took ? ` after ${took}` : ""}${run.error ? `: ${run.error}` : " with an error."}`;
    // A cancelled run always has an end; only one whose work began has a length.
    case "canceled": return took && (run.stages ?? []).some((s) => s.startedAt) ? `Stopped after ${took}.` : "Stopped before it started.";
    case "queued": return "It starts once someone approves it.";
    case "ready": return "Waiting for an agent to pick it up.";
    case "leased": return "An agent picked it up and is getting started.";
    case "running": return revisesPlan(run) ? "The agent is changing its plan. It asks again when it is done." : "The agent is working on it.";
    case "waiting_approval": return waits === "wait" ? "Paused until a project contributor decides." : `Paused until someone ${waits === "answer" ? "answers" : "decides"} below.`;
    case "cancel_requested": return "Stopping: the agent was asked to cancel.";
    case "unknown": return "The agent stopped reporting. Requeue the run to try again, or cancel it.";
  }
}

/**
 * Text an agent wrote, with what the eye cannot see spelled out as its code ("\\u{202E}"): control, invisible and
 * text-reordering characters and odd spaces, so a command cannot look like another one.
 */
export function visibleText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}]/gu,
    (char) => char === " " || char === "\n" || char === "\t" ? char : `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`);
}

export interface PlanGrant { tool: string; pattern?: string; why: string }
export interface Plan { summary: string; steps: string[]; grants: PlanGrant[] }

const onlyKeys = (value: object, ...names: string[]) => Object.keys(value).every((name) => names.includes(name));
const isGrant = (value: unknown): value is { tool: string; pattern?: string | null; why: string } => {
  if (typeof value !== "object" || value === null || !onlyKeys(value, "tool", "pattern", "why")) return false;
  const { tool, pattern, why } = value as Record<string, unknown>;
  return typeof tool === "string" && typeof why === "string" && (pattern === undefined || pattern === null || typeof pattern === "string");
};

/**
 * A plan approval's plan (ADR 0078), or undefined when its payload is anything else: a name this app does not know or a
 * value of another type may mean something to whoever acts on it, so such a request is shown as it was sent (AgentCall).
 */
export function planOf({ payload }: Pick<Approval, "payload">): Plan | undefined {
  const { summary, steps, grants } = payload as Record<string, unknown>;
  const granted: unknown = grants ?? [];
  if (!onlyKeys(payload, "summary", "steps", "grants") || typeof summary !== "string" || !Array.isArray(steps) || !Array.isArray(granted)) return undefined;
  if (!steps.every((step) => typeof step === "string") || !granted.every(isGrant)) return undefined;
  return { summary, steps, grants: granted.map(({ tool, pattern, why }) => ({ tool, why, ...(pattern && { pattern }) })) };
}

/** A question's text (ADR 0077), or undefined when its payload holds anything else. */
export function questionOf({ payload }: Pick<Approval, "payload">): string | undefined {
  const question = (payload as Record<string, unknown>).question;
  return typeof question === "string" && onlyKeys(payload, "question") ? question : undefined;
}

/** A request whose payload is not in the form its kind has. */
export const unreadable = (a: Pick<Approval, "kind" | "payload">): boolean => a.kind === "plan" ? !planOf(a) : a.kind === "question" ? questionOf(a) === undefined
  : a.kind === "permission" && !(typeof a.payload.tool === "string" && "input" in a.payload && onlyKeys(a.payload, "tool", "input"));

/** The reference adapter's summary of a tool call only repeats the call, cut to 1000 characters. */
export function repeatsCall(a: Approval): boolean {
  const start = `Allow ${String(a.payload["tool"])} outside the plan`;
  return a.kind === "permission" && (a.summary === start || a.summary.startsWith(`${start}: {`));
}

/**
 * Whether a run waits for a person (Zeigarnik): a start approval, or a decision or answer during a stage. Its row says
 * "Waiting for you" and comes first in its group.
 */
export const waitsForPerson = (run: Pick<AgentRun, "state">): boolean => run.state === "queued" || run.state === "waiting_approval";

/** The choice a picker starts on (Parkinson's law): the newest one used here that is still offered, else the first offered, else none. */
export const prefilled = (recent: readonly string[], offered: readonly { id: string }[]): string =>
  recent.find((id) => offered.some((item) => item.id === id)) ?? offered[0]?.id ?? "";

/** Runs that wait for a person first, the rest in the order given (newest first, as listed). */
export const waitingFirst = <T extends Pick<AgentRun, "state">>(runs: readonly T[]): T[] =>
  [...runs.filter(waitsForPerson), ...runs.filter((run) => !waitsForPerson(run))];

/** Whether a run is at work, so its time goes on and its state should show a heartbeat (Doherty threshold). */
export const isWorking = (state: AgentRun["state"]): boolean => state === "leased" || state === "running" || state === "cancel_requested";

/** The run states by what they ask of the reader, for the State filter's groups (chunking): the same three groups as the list. */
export const stateGroups: { label: string; states: AgentRun["state"][] }[] = [
  { label: "Needs you", states: ["queued", "waiting_approval", "failed", "unknown"] },
  { label: "In progress", states: ["ready", "leased", "running", "cancel_requested"] },
  { label: "Finished", states: ["succeeded", "canceled"] },
];

/** Stages done of all, and the one at work (or the first not started): the run's progress (goal-gradient effect). */
export function stageProgress(stages: readonly Pick<NonNullable<AgentRun["stages"]>[number], "id" | "state">[]): { done: number; total: number; current: string | undefined } {
  const done = stages.filter((stage) => stage.state === "succeeded").length;
  const current = stages.find((stage) => stage.state === "running") ?? stages.find((stage) => stage.state === "failed") ?? stages.find((stage) => stage.state === "pending");
  return { done, total: stages.length, current: current?.id };
}

/** What a pending request asks of the reader, as the verb phrase that heads its row on My work (working memory: why it is there). */
export const askLabel: Record<Approval["kind"], string> = {
  start: "Approve the start of a run", stage: "Approve the next stage", merge: "Approve a merge", custom: "Decide on an agent’s request",
  question: "Answer an agent’s question", plan: "Approve an agent’s plan", permission: "Allow a tool call outside the plan",
};

/** A run's updates in runs from one stage each, in their order (chunking): a stage that reports again later starts a new run. */
export function eventGroups<T extends { stageId?: string | undefined }>(events: readonly T[]): { stage: string | undefined; items: T[] }[] {
  const groups: { stage: string | undefined; items: T[] }[] = [];
  for (const event of events) {
    const last = groups.at(-1);
    if (last && last.stage === event.stageId) last.items.push(event);
    else groups.push({ stage: event.stageId, items: [event] });
  }
  return groups;
}

/**
 * What deciding a request does, in plain words, for both answers (cognitive bias: the consequence of each is stated, and
 * saying no is as plain as saying yes). `yes` and `no` complete "Approve: …" and "Reject: …" with the button's own verb.
 */
export function decisionEffect(a: Pick<Approval, "kind">): { yes: string; no: string } {
  switch (a.kind) {
    case "start": return { yes: "the run starts and its usage counts against the agent’s budget.", no: "the run ends before it starts; nothing is spent." };
    case "stage": return { yes: "the stage starts.", no: "the run stops here; the work of earlier stages stays." };
    case "merge": return { yes: "the agent merges its work.", no: "nothing is merged; the run stops." };
    case "custom": return { yes: "the agent goes on as it asked.", no: "the run stops." };
    case "plan": return { yes: "the next stages carry out this plan and use the tools below without asking.", no: "the run stops; nothing of the plan is done." };
    case "permission": return { yes: "this one call runs, once.", no: "only this call is refused; the stage goes on." };
    case "question": return { yes: "the agent gets your answer and goes on.", no: "the run stops." };
  }
}

/** Agents report links; only https ones become links (ADR 0046). */
export function isHttps(url: string | undefined): url is string {
  try { return url !== undefined && new URL(url).protocol === "https:"; } catch { return false; }
}

/** Pending approvals in projects where the person contributes; shared by the page and the navigation badge. */
export function usePendingApprovals() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("approvals", "pending"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/approvals", { params: { path: { workspace }, query: { state: "pending" } }, signal })).items,
  });
}

/** Issues waiting for the person's workflow approval (ADR 0113, A07-7), in pages of 50; shared by the page and the navigation badge. */
export function useIssuesAwaitingApproval() {
  const { workspace } = useScope();
  const key = useKey();
  return useInfiniteQuery({
    queryKey: key("issues", "awaiting-approval"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: { nextCursor?: string | null }) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/approvals/issues", {
      params: { path: { workspace }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
}

/**
 * What the Approvals page lists, for its count in the navigator (P04-004): `more` when issues beyond the first page wait too.
 * Nothing until both lists have answered or failed, so the first number shown is the whole one.
 */
export function useApprovalCount(): { count: number; more: boolean } {
  const requests = usePendingApprovals();
  const issues = useIssuesAwaitingApproval();
  if (requests.isPending || issues.isPending) return { count: 0, more: false };
  return { count: (requests.data?.length ?? 0) + (issues.data?.pages.flatMap((page) => page.items).length ?? 0), more: issues.hasNextPage };
}
