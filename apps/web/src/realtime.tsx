import { useQueryClient, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useEffectEvent, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, APIError } from "./api.ts";
import { readTook } from "./settled.ts";
import { InfoTip } from "./Tip.tsx";
import "./css/feeds.css";

export type StreamStatus = "connecting" | "live" | "offline" | "revoked";
export type Viewer = { userId: string; displayName: string };

type Message = {
  type: string; workspace?: string; cursor?: string; reason?: string; code?: string; heartbeatMs?: number; presenceTtlMs?: number;
  eventId?: string; eventType?: string; resourceType?: string; resourceId?: string; version?: number;
  issueId?: string; viewers?: Viewer[];
};

// Query key segments (after ["schoty", user, workspace]) that an issue event can affect.
const issueKeys = new Set(["issues", "issue-children", "backlog", "board", "epics", "milestones", "search", "trash", "issue", "home", "notifications", "schedule", "dashboard"]);
/** The segments each kind of resource can affect. */
const resourceKeys: Record<string, Set<string>> = {
  issue: issueKeys, issue_relation: issueKeys,
  comment: new Set(["issue"]), attachment: new Set(["issue"]),
  view: new Set(["views", "view", "board", "schedule", "dashboard"]),
  dashboard: new Set(["dashboard"]),
  notification: new Set(["notifications", "home"]),
  agent_run: new Set(["agent-runs", "approvals"]),
  label: new Set(["labels", "search"]),
  field: new Set(["admin", "project-types"]),
  publication: new Set(["admin"]),
};
/** Events about one part of a project, a workflow or the workspace, whose resource says less than their type. */
const eventKeys: Record<string, Set<string>> = {
  "project.milestones_changed": new Set(["milestones", "schedule", "board", "home"]),
  "project.template_created": new Set(["templates"]), "project.template_updated": new Set(["templates"]), "project.template_deleted": new Set(["templates"]),
  "project.recurrence_created": new Set(["recurrences"]), "project.recurrence_updated": new Set(["recurrences"]), "project.recurrence_deleted": new Set(["recurrences"]),
  "project.recurrence_paused": new Set(["recurrences"]), "project.recurrence_resumed": new Set(["recurrences"]),
  "project.agent_runs_changed": new Set(["agent-runs", "approvals"]),
  "project.pipelines_changed": new Set(["pipelines", "pipeline-versions"]),
  "project.automations_changed": new Set(["automations"]),
  "workflow.created": new Set(["admin"]), "workflow.draft_updated": new Set(["admin"]), "workflow.draft_cloned": new Set(["admin"]), "workflow.draft_discarded": new Set(["admin"]),
  "workspace.agent_profiles_changed": new Set(["agent-profiles", "admin"]),
};

/**
 * What an event can have changed, as key segments, or undefined for everything (P26-011). A comment refetches the issue
 * it is on, not every list and the rate-limited schedule and dashboards; a project, a published workflow, a membership
 * or a kind this client does not know can change anything on screen.
 */
export const eventSegments = (eventType: string | undefined, resourceType: string | undefined): Set<string> | undefined =>
  eventKeys[eventType ?? ""] ?? resourceKeys[resourceType ?? ""];

const fetching = (query: Query) => query.state.fetchStatus === "fetching";
/** Queries already set to refetch once their fetch in flight lands. */
const deferred = new WeakSet<Query>();

/**
 * Refetches the queries under `scope` (only the given key segments, if any). A query already fetching is neither cancelled
 * nor restarted: it is refetched once after it lands, so a "Load more" in flight keeps its page, and a burst of events keeps
 * at most one request in flight and one waiting per query (A08-2).
 */
export function invalidateScope(client: QueryClient, scope: QueryKey, segments?: Set<string>, current?: (query: Query) => boolean) {
  const matches = (query: Query) => (!segments || segments.has(String(query.queryKey[3]))) && !current?.(query);
  for (const query of client.getQueryCache().findAll({ queryKey: scope, predicate: (query) => matches(query) && fetching(query) })) {
    if (deferred.has(query)) continue;
    deferred.add(query);
    const refetch = () => {
      deferred.delete(query);
      void client.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
    };
    void query.promise?.then(refetch, refetch);
  }
  void client.invalidateQueries({ queryKey: scope, predicate: (query) => matches(query) && !fetching(query) }, { cancelRefetch: false });
}

/** How long after a failed recheck of an access change the next one runs, at first and at most. */
const RECHECK_MS = 2_000;
const RECHECK_MAX_MS = 30_000;

/**
 * What the person may read changed: reads everything on the page again without blanking it, since a form, dialog or page
 * that loses its data unmounts and takes what was typed with it (ADR 0023). What was read before the change is dropped
 * when the server refuses it (403 or 404), however late that answer comes; until there is one (offline, a server fault) it
 * is asked for again and again. What no page shows is dropped at once. Returns how to report a change and how to stop.
 */
export function accessRecheck(client: QueryClient, scope: QueryKey) {
  const cache = client.getQueryCache();
  /** Queries on the page whose data was read before the latest change. */
  const unproven = new Set<Query>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changes = 0;
  const unsubscribe = cache.subscribe((event) => {
    const query = event.query as Query;
    if (!unproven.has(query)) return;
    if (event.type === "removed") unproven.delete(query);
    if (event.type !== "updated") return;
    // Data the app writes into the cache itself (`manual`) is no answer from the server.
    if (event.action.type === "success" && !event.action.manual) unproven.delete(query);
    if (event.action.type === "error" && event.action.error instanceof APIError && [403, 404].includes(event.action.error.status)) {
      unproven.delete(query);
      query.setState({ data: undefined, dataUpdatedAt: 0 });
    }
  });
  const drop = (queries: Iterable<Query>) => {
    for (const query of [...queries]) if (query.getObserversCount() === 0) cache.remove(query);
  };
  const check = async (wait: number, cancelRefetch: boolean) => {
    const change = changes;
    await client.refetchQueries({ queryKey: scope, type: "active", predicate: (query) => cancelRefetch || unproven.has(query) }, { cancelRefetch });
    if (change !== changes) return;
    drop(unproven);
    if (unproven.size > 0) timer = setTimeout(() => { void check(Math.min(RECHECK_MAX_MS, wait * 2), false); }, wait);
  };
  return {
    changed() {
      changes++;
      clearTimeout(timer);
      drop(cache.findAll({ queryKey: scope }));
      for (const query of cache.findAll({ queryKey: scope })) {
        // A first read under way may be answered from before the change; it shows nothing yet, so it starts over.
        if (query.state.data === undefined || !query.isActive()) query.reset();
        else unproven.add(query);
      }
      void check(RECHECK_MS, true);
    },
    stop() { changes++; clearTimeout(timer); unsubscribe(); unproven.clear(); },
  };
}

/** When each query's latest fetch began (performance.now()), for queries of clients that trackFetchStarts watches. */
const fetchStarts = new WeakMap<Query, number>();

/**
 * Records when each of the client's queries starts a fetch. Call it as the client is created, before any query runs: a
 * stream then knows which data was read after it subscribed and so needs no refetch (ADR 0164). How long they take says how
 * long an issue waits for one that hangs (settled.ts).
 */
export function trackFetchStarts(client: QueryClient) {
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const query = event.query as Query;
    if (event.action.type === "fetch") fetchStarts.set(query, performance.now());
    // Data the app writes into the cache itself (`manual`) took no time.
    else if (event.action.type === "success" && !event.action.manual) readTook(performance.now() - (fetchStarts.get(query) ?? performance.now()));
  });
}

/** How long "Back online" shows after a lost connection returned. */
const RECOVERED_MS = 4_000;

/** How long a workspace's first reads wait for its event stream to subscribe before they go ahead anyway (ADR 0164). */
export const SUBSCRIBE_WAIT_MS = 400;

/** How often, at most, a burst of events refetches what is on screen once its first few refetches are spent (A08-2). */
export const COALESCE_MS = 1_000;
/** Refetches that run at once before a burst is coalesced; one more is earned every COALESCE_MS (A14-Q1). */
export const COALESCE_BURST = 5;

/**
 * Collects the key segments events ask to refetch (undefined: everything) and runs `flush` with them. An event refetches at
 * once (on the next task, so events of one message batch share it) while fewer than `burst` refetches ran in the last
 * `burst` × `every` milliseconds, so another person's edits, even a few in a row, show without delay (A14-Q1). A longer burst
 * is coalesced to one run every `every` milliseconds, always with a trailing run, so a 1,000-row import still costs a few
 * refetches instead of thousands (A08-2).
 */
export function coalescer(flush: (segments: Set<string> | undefined) => void, every = COALESCE_MS, burst = COALESCE_BURST) {
  let pending: Set<string> | "all" | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A token bucket: `tokens` refetches may run at once, one more is earned every `every` milliseconds, up to `burst`.
  let tokens = burst;
  let stamp = Date.now();
  const refill = () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + (now - stamp) / every);
    stamp = now;
  };
  const run = () => {
    timer = undefined;
    refill();
    tokens = Math.max(0, tokens - 1);
    const segments = pending;
    pending = undefined;
    if (segments) flush(segments === "all" ? undefined : segments);
  };
  return {
    add(segments: Set<string> | undefined) {
      pending = !segments || pending === "all" ? "all" : new Set([...pending ?? [], ...segments]);
      if (timer) return;
      refill();
      timer = setTimeout(run, tokens >= 1 ? 0 : (1 - tokens) * every);
    },
    cancel() { clearTimeout(timer); timer = undefined; pending = undefined; },
  };
}

/**
 * One WebSocket per signed-in workspace. It subscribes to the current
 * workspace, resumes from its last cursor after a disconnect, and turns
 * events into query refetches. Events carry no issue content; the client always
 * refetches canonical state, ignoring duplicates and stale versions.
 */
export class Stream {
  status: StreamStatus = "connecting";
  private socket: WebSocket | undefined;
  private cursor: string | undefined;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private seen = new Set<string>();
  private versions = new Map<string, number>();
  private presence = new Map<string, Viewer[]>();
  private watching: string | undefined;
  private presenceTimer: ReturnType<typeof setInterval> | undefined;
  private presenceEvery = 20_000;
  /** How long the stream may be silent before it counts as dead; the server says how often it speaks (`heartbeatMs`). */
  private silence: number | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  private refetches = coalescer((segments) => { invalidateScope(this.client, this.key(), segments); });
  private access: ReturnType<typeof accessRecheck> | undefined;
  /** Everything is being read again since the server refused the cursor: the subscription that follows needs no other refetch. */
  private resynced = false;
  /**
   * The workspace's reads wait (gated) until the first subscription, so the data they bring is newer than the stream's
   * start and needs no refetch then; without that, every query of a page load ran twice (ADR 0164). `synced` is undefined
   * while they wait, true once the subscription let them go, and false when they went ahead without it (a slow or
   * failed connection), which keeps the refetch of everything on subscribing.
   */
  private readonly created = performance.now();
  private synced: boolean | undefined;
  private openGate: () => void = () => undefined;
  private readonly gate = new Promise<void>((resolve) => { this.openGate = resolve; });
  private gateTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly client: QueryClient, private readonly user: string, private readonly workspace: string) {
    // Installed now, as the provider first renders and before any child's query starts; removed when the gate opens.
    api.use(this.gateReads);
    this.gateTimer = setTimeout(() => { this.release(false); }, SUBSCRIBE_WAIT_MS);
  }

  /** Holds a read of this workspace until the first subscription, or SUBSCRIBE_WAIT_MS. */
  readonly gateReads = {
    onRequest: async ({ request }: { request: Request }) => {
      if (this.synced !== undefined || (request.method !== "GET" && !request.url.includes("/issues/query"))) return undefined;
      if (!new URL(request.url, location.origin).pathname.startsWith(`/api/v4/workspaces/${this.workspace}/`)) return undefined;
      await this.gate;
      return undefined;
    },
  };

  private release(synced: boolean) {
    if (this.synced !== undefined) return;
    this.synced = synced;
    clearTimeout(this.gateTimer);
    api.eject(this.gateReads);
    this.openGate();
  }

  /** Data read before this stream existed: what the first subscription must refetch once reads were gated. */
  private readBefore = (query: Query) => (fetchStarts.get(query) ?? -1) < this.created;

  start() {
    if (this.status === "revoked") return;
    this.closed = false;
    this.access ??= accessRecheck(this.client, this.key());
    this.connect();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  viewers(issue: string): Viewer[] | undefined { return this.presence.get(issue); }

  private notify() { for (const listener of this.listeners) listener(); }

  /** For a moment after a lost connection came back, so the indicator can say so (mental model: system state stays visible). */
  recovered = false;
  private recoveredTimer: ReturnType<typeof setTimeout> | undefined;

  private setStatus(status: StreamStatus) {
    const was = this.status;
    this.status = status;
    clearTimeout(this.recoveredTimer);
    this.recovered = was === "offline" && status === "live";
    if (this.recovered) this.recoveredTimer = setTimeout(() => { this.recovered = false; this.notify(); }, RECOVERED_MS);
    this.notify();
  }

  /** Tries to connect again now instead of at the end of the backoff (Flow: the person need not wait for the timer). */
  reconnectNow() {
    if (this.closed || this.status !== "offline" || this.socket) return;
    clearTimeout(this.timer);
    this.connect();
  }

  private connect() {
    const url = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/v4/events`;
    const socket = new WebSocket(url);
    this.socket = socket;
    let greeted = false;
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") return;
      greeted = true;
      this.receive(JSON.parse(event.data) as Message);
      this.listen(socket);
    };
    socket.onclose = (event) => { this.lost(socket, event.code, greeted); };
  }

  /**
   * Expects to hear from the server again within two and a half heartbeats. A connection that died without a close
   * (sleep, a changed network) would otherwise read as live while nothing arrives (P26-010).
   */
  private listen(socket: WebSocket) {
    clearTimeout(this.watchdog);
    if (this.socket !== socket || !this.silence) return;
    this.watchdog = setTimeout(() => {
      // The close handshake needs the dead connection too, so its close event is not waited for.
      this.lost(socket, undefined, true);
      socket.close();
    }, this.silence);
  }

  /** The connection ended or fell silent: says so, forgets who else is viewing, and reconnects unless access ended. */
  private lost(socket: WebSocket, code: number | undefined, greeted: boolean) {
    if (this.socket !== socket) return;
    this.socket = undefined;
    clearTimeout(this.watchdog);
    clearInterval(this.presenceTimer);
    this.release(false);
    if (this.closed || this.status === "revoked") return;
    if (code === 4403) { this.revoke(); return; }
    // A refused connection looks like a broken one from here: asking who is signed in tells an ended session apart, which
    // switches the tab to its "session ended" screen (P01-019).
    if (!greeted) void api.GET("/me").catch(() => undefined);
    // Who is viewing is unknown until the next subscription (P14-017).
    this.presence.clear();
    this.setStatus("offline");
    // Exponential backoff with full jitter, capped at 30 seconds.
    const delay = Math.random() * Math.min(30_000, 1_000 * 2 ** this.attempts++);
    this.timer = setTimeout(() => { this.connect(); }, delay);
  }

  private send(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private key(...parts: unknown[]): QueryKey { return ["schoty", this.user, this.workspace, ...parts]; }

  private invalidate(segments?: Set<string>) {
    this.refetches.add(segments);
  }

  /** The workspace list carries the caller's role and two-factor state; Workspace reads them from it. */
  private refreshWorkspaces() {
    void this.client.invalidateQueries({ queryKey: ["schoty", this.user, "workspaces"] });
  }

  private revoke() {
    this.release(false);
    // A revoked stream may mean the session ended: asking who is signed in answers 401 then, which switches the tab to
    // the "session ended" screen with its sign-in link (A09-3) instead of the general "Access changed" one.
    void api.GET("/me").catch(() => undefined);
    this.closed = true;
    this.stopAccess();
    this.client.removeQueries({ queryKey: this.key() });
    this.setStatus("revoked");
    this.socket?.close();
  }

  private stopAccess() {
    this.access?.stop();
    this.access = undefined;
  }

  /** What the person may read changed, or may have (a cursor the server no longer knows, after its restart). */
  private accessChanged() {
    this.presence.clear();
    this.notify();
    this.watch(this.watching);
    this.refreshWorkspaces();
    this.access?.changed();
  }

  private receive(m: Message) {
    switch (m.type) {
      case "hello":
        this.silence = m.heartbeatMs && m.heartbeatMs * 2.5;
        if (m.presenceTtlMs) this.presenceEvery = Math.max(1_000, m.presenceTtlMs / 3);
        this.send({ type: "subscribe", workspace: this.workspace, ...(this.cursor && { cursor: this.cursor }) });
        return;
      case "subscribed":
        this.attempts = 0;
        this.cursor = m.cursor;
        // Without a usable cursor, the stream starts now: refetch the snapshot. On the first subscription, reads this
        // stream held back are newer than its start; only data read before it was created is refetched.
        if (this.synced === undefined) {
          this.release(true);
          invalidateScope(this.client, this.key(), undefined, (query) => !this.readBefore(query));
        } else if (m.reason !== "resumed" && !this.resynced) this.invalidate();
        this.resynced = false;
        this.setStatus("live");
        this.watch(this.watching);
        return;
      case "resync_required":
        this.cursor = m.cursor;
        this.resynced = m.reason !== "access_changed";
        this.accessChanged();
        return;
      case "permission_revoked":
        this.revoke();
        // Refused by the two-factor policy (ADR 0057): the workspace read now says so, and
        // Workspace shows the enrollment screen, then a new subscription once the person enrolls.
        if (m.code === "two_factor_required") this.refreshWorkspaces();
        return;
      case "presence":
        if (m.issueId) {
          this.presence.set(m.issueId, m.viewers ?? []);
          this.notify();
        }
        return;
      case "error": {
        // The server no longer counts this person among an issue's viewers and sends no more of its list (P26-014).
        const issue = m.issueId ?? this.watching;
        if (m.code === "presence_denied" && issue && this.presence.delete(issue)) this.notify();
        return;
      }
      case "event": {
        if (m.cursor) this.cursor = m.cursor;
        if (!m.eventId || this.seen.has(m.eventId)) return;
        this.seen.add(m.eventId);
        if (this.seen.size > 1_000) this.seen = new Set([...this.seen].slice(-500));
        if (m.resourceId && m.version !== undefined) {
          const known = this.versions.get(m.resourceId);
          if (known !== undefined && known >= m.version) return;
          this.versions.set(m.resourceId, m.version);
        }
        if (m.resourceType === "workspace") this.refreshWorkspaces();
        this.invalidate(eventSegments(m.eventType, m.resourceType));
        return;
      }
      default:
    }
  }

  /** The issues whose pages are mounted, the newest last: while the next one gets ready the one before it is still open. */
  private readonly viewed: string[] = [];

  /** This client views an issue, until the function returned is called. The server hears of the newest one. */
  view(issue: string): () => void {
    const newest = () => { if (this.viewed.at(-1) !== this.watching) this.watch(this.viewed.at(-1)); };
    this.viewed.push(issue);
    newest();
    return () => { this.viewed.splice(this.viewed.lastIndexOf(issue), 1); newest(); };
  }

  /** Announces that this client views an issue, or nothing. */
  watch(issue: string | undefined) {
    this.watching = issue;
    clearInterval(this.presenceTimer);
    if (this.status !== "live") return;
    this.send({ type: "presence", issueId: issue ?? null });
    if (issue) this.presenceTimer = setInterval(() => { this.send({ type: "presence", issueId: issue }); }, this.presenceEvery);
  }

  close() {
    this.release(false);
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    this.refetches.cancel();
    clearTimeout(this.recoveredTimer);
    this.stopAccess();
    clearInterval(this.presenceTimer);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
}

const StreamContext = createContext<Stream | undefined>(undefined);

export function RealtimeProvider({ user, workspace, onRevoked, children }: { user: string; workspace: string; onRevoked?: () => void; children: ReactNode }) {
  const client = useQueryClient();
  // The provider is keyed by user and workspace, so one stream serves one scope.
  const [stream] = useState(() => new Stream(client, user, workspace));
  useEffect(() => {
    stream.start();
    return () => { stream.close(); };
  }, [stream]);
  const revoked = useEffectEvent(() => onRevoked?.());
  useEffect(() => stream.subscribe(() => { if (stream.status === "revoked") revoked(); }), [stream]);
  return <StreamContext value={stream}>{children}</StreamContext>;
}

export function useStreamStatus(): StreamStatus {
  const stream = useContext(StreamContext);
  return useSyncExternalStore(stream?.subscribe ?? (() => () => undefined), () => stream?.status ?? "connecting");
}

/** Reports this viewer on an issue and returns the other people viewing it. */
export function usePresence(issue: string | undefined, self: string): Viewer[] {
  const stream = useContext(StreamContext);
  useEffect(() => issue ? stream?.view(issue) : undefined, [stream, issue]);
  const viewers = useSyncExternalStore(stream?.subscribe ?? (() => () => undefined), () => issue ? stream?.viewers(issue) : undefined);
  return (viewers ?? []).filter((viewer) => viewer.userId !== self);
}

/** Whether the connection just came back after it was lost. */
function useRecovered(): boolean {
  const stream = useContext(StreamContext);
  return useSyncExternalStore(stream?.subscribe ?? (() => () => undefined), () => stream?.recovered ?? false);
}

/**
 * The state of live updates, in the top bar beside the account (laws of UX: mental model, Doherty threshold, selective
 * attention): nothing while they flow; "Reconnecting…" with its reason and Try now while the connection is lost; "Back online"
 * for a moment when it returns; "Access changed" when they stopped. A quiet dot and words, never a banner over the work.
 */
export function StreamIndicator() {
  const status = useStreamStatus();
  const stream = useContext(StreamContext);
  const back = useRecovered() && status === "live";
  const label = back ? "Back online" : { connecting: "Connecting…", live: "Live", offline: "Reconnecting…", revoked: "Access changed" }[status];
  // Shown only while something is wrong or just came right (styles.css); live and connecting stay announced but draw nothing.
  const explain = { connecting: undefined, live: undefined, offline: "Live updates paused: other people’s changes show up again once the connection is back. What you change is still saved when you press Save.",
    revoked: "Live updates stopped because your access changed. Reload the page to start them again." }[status];
  const mark = <><span aria-hidden="true" className="dot" /><span className="stream-label">{label}</span></>;
  return <span className={`stream stream-${status}${back ? " stream-back" : ""}`}>
    <span role="status" aria-live="polite" className="stream-said">{explain ? <InfoTip text={explain}>{mark}</InfoTip> : mark}</span>
    {status === "offline" && <button type="button" className="quiet stream-retry" onClick={() => { stream?.reconnectNow(); }}>Try now<span className="visually-hidden"> to reconnect</span></button>}
  </span>;
}
