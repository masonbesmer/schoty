import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { EmptyState } from "./EmptyState.tsx";
import { focusAfter, nextRow, pageHeading } from "./focus.ts";
import { IssueRows } from "./IssueRows.tsx";
import { useNamesSettled } from "./IssueTable.tsx";
import { NoProjects } from "./NoProjects.tsx";
import { arrived, distinctIssues, groupNotifications, markInPages, workBuckets } from "./inbox.ts";
import { useNow } from "./AgentRuns.tsx";
import { approvalExpiry, askLabel, byExpiry, useIssuesAwaitingApproval, usePendingApprovals, type Approval } from "./agents.ts";
import { WarningIcon } from "./icons/approvals.tsx";
import { busy } from "./shortcuts.tsx";
import { InfoTip } from "./Tip.tsx";
import { Marker, Progress, SearchSelect, Section, SkeletonList, SuccessState, flashChanged } from "./ux/index.ts";
import { announce } from "./announce.tsx";
import { api, check, data, message } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, useTypesOf, workflowStatus, type Issue } from "./issues.ts";
import { href, navigate, follow, plainClick, rowClick, useAhead } from "./route.ts";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { counted, issueCount } from "./naming.ts";
import { formatDateTime, formatDay, formatWhen, useTimeZone } from "./time.ts";
import { Loading, PageLoading } from "./loading.tsx";
import { Stays, useStill } from "./keep.tsx";
import { useStands } from "./settled.ts";
import { LoadFailed, NamesMissing } from "./LoadFailed.tsx";
import { LoadMore } from "./LoadMore.tsx";
import "./css/feeds.css";
import { TableScroll } from "./Table.tsx";
import { cut, tip } from "./tooltip.ts";

type Notification = components["schemas"]["Notification"];
type Kind = components["schemas"]["NotificationKind"];
type Page = components["schemas"]["NotificationPage"];
const kindLabel: Record<Kind, string> = { assigned: "Assigned", mentioned: "Mentioned", commented: "Comments", status_changed: "Status changes", automation: "Automations",
  agent: "Agent runs", approval: "Approvals", approved: "Issue approvals", created: "New issues" };
const verb: Record<Kind, string> = { assigned: "assigned you to", mentioned: "mentioned you on", commented: "commented on", status_changed: "changed the status of", automation: "sent an automated notice about",
  agent: "reported on an agent run for", approval: "asked for an approval on", approved: "approved", created: "created" };

export function useUnread() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("notifications", "unread"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/notifications", { params: { path: { workspace }, query: { limit: 1, unread: true } }, signal })).unreadCount,
  });
}

type BucketKind = "overdue" | "active" | "today" | "week" | "later" | "created";
const bucketIcon: Record<BucketKind, ReactNode> = {
  overdue: <NavIcon name="clock" />, active: <StatusIcon category="active" />, today: <NavIcon name="today" />, week: <NavIcon name="my-issues" />,
  later: <NavIcon name="backlog" />, created: <NavIcon name="plus" />,
};

/** How many rows a group shows before "Show n more" (Miller's law: chunks the eye takes in at once; nothing is capped). */
const CHUNK = 7;

/** A bordered group of issues under its heading and count; past CHUNK rows the rest wait behind "Show n more" (Zeigarnik effect). */
function Bucket({ title, kind, issues }: { title: string; kind: BucketKind; issues: Issue[] }) {
  const id = `bucket-${title.toLowerCase().replace(/\W+/gu, "-")}`;
  const [all, setAll] = useState(false);
  const box = useRef<HTMLElement>(null);
  const shown = all ? issues : issues.slice(0, CHUNK);
  const left = issues.length - shown.length;
  return <section ref={box} className={`home-bucket ${kind}`} aria-labelledby={id}>
    <h3 id={id}><span className="home-bucket-icon">{bucketIcon[kind]}</span>{title} <span className="count">{issues.length}</span></h3>
    <IssueRows issues={shown} label={title} />
    {left > 0 && <button type="button" className="quiet home-more" onClick={() => {
      setAll(true);
      // Focus goes on with the first row that came, so the keyboard keeps its place.
      requestAnimationFrame(() => { [...box.current?.querySelectorAll<HTMLElement>(".row-title > a") ?? []][CHUNK]?.focus(); });
    }}>Show {left} more<span className="visually-hidden"> in {title}</span></button>}
  </section>;
}

const line = (inlineSize: string, kind?: string) => <span className={kind ? `skeleton-line ${kind}` : "skeleton-line"} style={{ inlineSize }} />;

/**
 * My work while its five reads come (Doherty threshold): the outline of the page that comes, the day's line and two bordered
 * groups of two-line rows where the first groups will stand, instead of a page spinner; nothing jumps when they land.
 */
function HomeSkeleton() {
  return <div className="ux-skeleton home-skeleton">
    <Loading className="visually-hidden">Loading your work…</Loading>
    <div className="home-summary" aria-hidden="true">{line("14rem", "head")}{line("min(24rem, 100%)", "sub")}</div>
    {[3, 4].map((rows) => <div key={rows} className="home-bucket" aria-hidden="true">
      <div className="home-skeleton-head">{line("8rem")}</div>
      <SkeletonList rows={rows} tall label="" />
    </div>)}
  </div>;
}

/** The person's issues that entered Done in the last day, counted for the day's progress (goal-gradient effect). */
function useFinishedToday() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("issues", "finished-today"),
    queryFn: async ({ signal }) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 1, hideClosedAfterDays: 1 } }, signal,
      body: { filter: { kind: "and", children: [{ kind: "assigned-to-me" }, { kind: "status-category", value: "done" }] } },
    })).total,
  });
}

/**
 * My work (ADR 0166, laws of UX): the day and its progress, then what needs the person now, first (Pareto, serial position):
 * agents' requests and issues waiting for their approval, overdue issues and those in progress; then what is coming, by due date.
 * Each issue is listed once. Groups show seven rows and say how many more there are. When nothing needs the person, the
 * first section ends calmly with what was done and where to go next (peak-end rule). On wide screens the issues the user
 * created recently sit in a column of their own.
 */
export function Home() {
  const { workspace, projects } = useScope();
  const key = useKey();
  // "Today" and the due-date buckets follow the display time zone (ADR 0095).
  const zone = useTimeZone();
  const dashboard = useQuery({
    queryKey: key("home", zone),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/me/dashboard", { params: { path: { workspace }, query: { timeZone: zone } }, signal })),
  });
  const requests = usePendingApprovals();
  const toApprove = useIssuesAwaitingApproval();
  const finished = useFinishedToday();
  const now = useNow();
  const failed = dashboard.error && <LoadFailed what="Your work" error={dashboard.error} busy={dashboard.isFetching} onRetry={dashboard.refetch} />;
  const d = dashboard.data;
  const issues = d ? [...d.overdue, ...d.dueToday, ...d.upcoming, ...d.later] : [];
  const projectIds = [...new Set(issues.map((issue) => issue.projectId))];
  const types = useTypesOf(projectIds);
  // The rows' types and labels are read per project: the page waits for them too, so no row's second line moves once drawn.
  // Only at first: a later refresh that brings another project's issue does not take the page away. The requests and the day's
  // count are waited for too (they fail quietly: the Approvals page says why), so the first section does not grow after drawing.
  const { settled, missing } = useNamesSettled(d && [...issues, ...d.createdByMe].map((issue) => issue.projectId));
  const asking = requests.isPending || toApprove.isPending || finished.isPending;
  if (!d || !settled || asking) return <div className="home page-column">{failed ?? <HomeSkeleton />}</div>;
  const category = (issue: Issue) => workflowStatus(types[projectIds.indexOf(issue.projectId)]?.data, issue)?.category;
  const buckets = workBuckets(d, (issue) => category(issue) === "active");
  const asks = byExpiry((requests.data ?? []).filter((a) => !approvalExpiry(a.expiresAt, now).expired), requests.dataUpdatedAt);
  const waiting = toApprove.data?.pages.flatMap((page) => page.items) ?? [];
  const decisions = asks.length + waiting.length;
  const needs = decisions + buckets.overdue.length + buckets.active.length;
  const coming: { title: string; kind: BucketKind; issues: Issue[] }[] = [
    { title: "Due today", kind: "today", issues: buckets.today },
    { title: "Next 7 days", kind: "week", issues: buckets.week },
    { title: "Later or no due date", kind: "later", issues: buckets.later },
  ];
  const shown = coming.filter((bucket) => bucket.issues.length > 0);
  const all = { workspace, page: "issues" as const };
  const inbox = { workspace, page: "inbox" as const };
  // The day's progress: issues finished in the last day, of those plus what is still due today or overdue (goal-gradient).
  const done = finished.data ?? 0;
  const day = done + buckets.overdue.length + d.dueToday.length;
  const assigned = issues.length > 0;
  return <div className="home page-column">
    <h2 className="visually-hidden">Your work</h2>
    {failed}
    <NamesMissing missing={missing} />
    {/* The day at a glance, in one place (proximity): the date, then the day's progress with its explanation beside its words,
        and what waits in the inbox, on one line where they fit. */}
    <div className="home-summary">
      <p className="home-today">{formatDay(d.today, { weekday: "long", month: "long", day: "numeric" })}</p>
      <div className="home-glance">
        {day > 0 && finished.data !== undefined && <div className="home-progress">
          <Progress done={done} total={day} label="Today" unit="done" />
          <InfoTip label="About today’s progress" text="Issues assigned to you that you finished in the last day, of those plus the ones still due today or overdue." />
        </div>}
        <a className="home-inbox" href={href(inbox)} onClick={(event) => { follow(event, inbox); }}>
          <NavIcon name="inbox" /><span><strong>{d.unreadNotifications}</strong> unread in your inbox</span></a>
      </div>
    </div>
    {!assigned && decisions === 0 ? (projects.length === 0 ? <NoProjects /> : <EmptyState icon="my-work" title="No open issues are assigned to you."
      action={<a className="button secondary" href={href(all)} onClick={(event) => { follow(event, all); }}>Browse all issues</a>}>
      Issues assigned to you show here: what needs you first, then the rest by due date.
    </EmptyState>) : <div className="home-columns">
      <div className="home-main">
        <Section title="Needs you now" className="home-section" description={needs > 0 ? "Decisions agents and teammates wait for, what is overdue and what you have started." : undefined}>
          {needs === 0 ? <SuccessState level={3} focus={false} title="Nothing needs you right now"
            next={<a className="button secondary" href={href(d.unreadNotifications > 0 ? inbox : all)} onClick={(event) => { follow(event, d.unreadNotifications > 0 ? inbox : all); }}>
              {d.unreadNotifications > 0 ? "Read your inbox" : "Browse all issues"}</a>}>
            <p>{done > 0 ? `You finished ${issueCount(done)} in the last day. ` : ""}No decision waits for you, nothing is overdue and nothing is in progress.
              {shown[0] ? ` Next up: ${shown[0].title.toLowerCase()}.` : ""}</p>
          </SuccessState> : <>
            {decisions > 0 && <Decisions asks={asks} issues={waiting} more={toApprove.hasNextPage} now={now} />}
            {buckets.overdue.length > 0 && <Bucket title="Overdue" kind="overdue" issues={buckets.overdue} />}
            {buckets.active.length > 0 && <Bucket title="In progress" kind="active" issues={buckets.active} />}
          </>}
        </Section>
        {shown.length > 0 && <Section title="Coming up" className="home-section">
          {shown.map((bucket) => <Bucket key={bucket.kind} {...bucket} />)}
        </Section>}
      </div>
      {d.createdByMe.length > 0 && <div className="home-side"><Bucket title="Recently created by you" kind="created" issues={d.createdByMe} /></div>}
    </div>}
  </div>;
}

/**
 * What waits for the person's decision, soonest to expire first: agents' requests, then issues waiting for their approval. A row
 * says what is asked, on which issue and by whom, with "Waiting for you"; it opens where the decision is made (its run, or the
 * issue). Seven rows, then "Show n more"; the whole list is on Approvals.
 */
function Decisions({ asks, issues, more, now }: { asks: Approval[]; issues: Issue[]; more: boolean; now: number }) {
  const { workspace } = useScope();
  const [all, setAll] = useState(false);
  const rows = [
    ...asks.map((a) => {
      const to = { workspace, page: "agents" as const, item: a.runId };
      const expiry = approvalExpiry(a.expiresAt, now);
      return { id: a.id, to, title: <>{askLabel[a.kind]} <span className="visually-hidden">on {a.issueKey}</span></>, sub: <>
        <span className="feed-key">{a.issueKey}</span><span>{a.agentName ?? "An agent"}</span>
        <span className={expiry.soon ? "approval-expiry soon" : "approval-expiry"}>{expiry.soon && <WarningIcon />}{expiry.text}</span></> };
    }),
    ...issues.map((issue) => {
      const to = { workspace, page: "home" as const, issue: issue.key };
      return { id: issue.id, to, title: <>{issue.title}</>, sub: <><span className="feed-key">{issue.key}</span><span>Your approval of its current status</span></> };
    }),
  ];
  const shown = all ? rows : rows.slice(0, CHUNK);
  const left = rows.length - shown.length;
  const approvals = { workspace, page: "approvals" as const };
  return <section className="plan-group feed-group home-decisions" aria-labelledby="home-decisions">
    <h3 id="home-decisions" className="plan-group-head"><NavIcon name="approvals" /><span>Decisions</span> <span className="count">{rows.length}{more ? "+" : ""}</span></h3>
    <ul className="feed-rows" aria-label="Decisions">{shown.map((row) => <li key={row.id} className="feed-row" onClick={rowClick(() => { navigate(row.to); })}>
      <div className="feed-main">
        <a className="feed-title" href={href(row.to)} onClick={(event) => { follow(event, row.to); }}>{row.title}</a>
        <p className="feed-sub"><Marker tone="attention">Waiting for you</Marker>{row.sub}</p>
      </div>
    </li>)}</ul>
    <p className="home-group-foot">
      {left > 0 && <button type="button" className="quiet home-more" onClick={() => { setAll(true); }}>Show {left} more<span className="visually-hidden"> decisions</span></button>}
      <a href={href(approvals)} onClick={(event) => { follow(event, approvals); }}>Open Approvals</a></p>
  </section>;
}

/** Settings › Notifications: the levels per project, then the channels. Both are read before either is drawn, so neither moves the other. */
export function NotificationSettings() {
  const rules = useRules();
  const prefs = usePreferences();
  // Once: a panel that failed and is asked for again waits in its own place, beside the one that arrived.
  if (!rules.query.isFetched || !prefs.query.isFetched) return <PageLoading shape="table" rows={6}>Loading notification settings…</PageLoading>;
  return <><ProjectLevels /><Preferences /></>;
}

function usePreferences() {
  const { workspace } = useScope();
  const key = useKey();
  const read = async (signal?: AbortSignal) => data(await api.GET("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } }, ...signal && { signal } }));
  return { read, query: useQuery({ queryKey: key("notifications", "preferences"), queryFn: ({ signal }) => read(signal) }) };
}

/**
 * Which notifications reach the person where: a section of Settings › Notifications (the Inbox links to it rather than mixing
 * settings into the triage page: cognitive load). Its frame is drawn at once; what it waits for, or could not read, shows inside it.
 */
function Preferences() {
  const { workspace } = useScope();
  const key = useKey();
  const { read, query: prefs } = usePreferences();
  const saves = useInstantSaves<components["schemas"]["NotificationPreferences"]>(key("notifications", "preferences"), read);
  const push = prefs.data?.pushAvailable === true;
  // Only the channel ticked changes: the row is read fresh first, so a tab or device that is out of date cannot turn the
  // other channels back (A09-1). Preference changes raise no event (ADR 0056), so the page also shows what it read.
  const set = (kind: Kind, change: { inApp?: boolean; email?: boolean; push?: boolean }) => {
    saves.save((now) => ({ ...now, items: now.items.map((item) => item.kind === kind ? { ...item, ...change } : item) }), async () => {
      const current = (await read()).items.find((item) => item.kind === kind);
      if (current) data(await api.PUT("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } }, body: { items: [{ ...current, ...change }] } }));
    });
  };
  const settings = <>
    {prefs.error && <LoadFailed inline what="Notification settings" error={prefs.error} busy={prefs.isFetching} onRetry={prefs.refetch} />}
    {prefs.isPending && <Loading shape="table" rows={9}>Loading notification settings…</Loading>}
    {prefs.data && <>
      {!prefs.data.emailAvailable && <p className="muted">This server does not send email; email settings take effect once an administrator configures it.</p>}
      {push && <p className="muted">Push goes to the Schoty iOS app on devices where you allowed notifications. A kind is pushed only while “In Schoty” is also on for it.</p>}
      <InstantTable label="Notification kinds" refused={saves.refused}><table className="issues levels"><thead><tr><th scope="col">Notify me about</th><th scope="col">In Schoty</th><th scope="col">By email</th>{push && <th scope="col">Push</th>}</tr></thead>
        <tbody>{prefs.data.items.map((p) => <tr key={p.kind}>
          <th scope="row">{kindLabel[p.kind]}</th>
          <td><label className="check-target"><input type="checkbox" aria-label={`${kindLabel[p.kind]} in Schoty`} checked={p.inApp} onChange={(e) => { set(p.kind, { inApp: e.target.checked }); }} /></label></td>
          <td><label className="check-target"><input type="checkbox" aria-label={`${kindLabel[p.kind]} by email`} checked={p.email} onChange={(e) => { set(p.kind, { email: e.target.checked }); }} /></label></td>
          {push && <td><label className="check-target"><input type="checkbox" aria-label={`${kindLabel[p.kind]} by push`} checked={p.push ?? false} onChange={(e) => { set(p.kind, { push: e.target.checked }); }} /></label></td>}
        </tr>)}</tbody></table></InstantTable>
    </>}
  </>;
  return <section className="panel" aria-labelledby="channels-title"><h2 id="channels-title">Notification channels</h2>{settings}</section>;
}

/**
 * Settings saved one by one as they are picked (P22-008): a choice shows at once and nothing is disabled, so focus stays where
 * it is. Requests go out in order; when the last is done the server's own state replaces what was shown and "Saved." is said,
 * or the refused choice goes back and `refused` holds the reason until later changes are saved. Its count tells two refusals
 * with the same words apart, so that each is announced. The table's own line says it (InstantTable), not a toast as well.
 */
function useInstantSaves<T>(queryKey: readonly unknown[], read: () => Promise<T>) {
  const client = useQueryClient();
  const queue = useRef({ waiting: 0, failed: false, last: Promise.resolve() });
  const [refused, setRefused] = useState<Refused>();
  const refuse = (reason: unknown) => {
    queue.current.failed = true;
    // An earlier "Saved." that is still up would contradict it, and on a phone stand over it.
    document.getElementById("toast")?.togglePopover(false);
    setRefused((before) => ({ text: `Not saved: ${message(reason)}`, count: (before?.count ?? 0) + 1 }));
  };
  const save = (apply: (now: T) => T, send: () => Promise<void>) => {
    const own = queue.current;
    if (own.waiting === 0) own.failed = false;
    own.waiting++;
    void client.cancelQueries({ queryKey });
    client.setQueryData<T>(queryKey, (now) => now && apply(now));
    own.last = own.last.then(send).catch(refuse).then(async () => {
      own.waiting--;
      if (own.waiting > 0) return;
      await read().then((now) => { if (own.waiting === 0) client.setQueryData<T>(queryKey, now); }, () => client.invalidateQueries({ queryKey }));
      if (own.failed) return;
      setRefused(undefined);
      announce("Saved.");
    });
  };
  return { save, refused };
}

interface Refused { text: string; count: number }

/**
 * A table of settings saved as they are picked, and the line under it that says why the last one was refused. The line's room
 * is always there, so nothing moves when it comes or goes (REV2-23). While the table's end is below the window it stands at
 * the window's end, or just above the row that was changed where it would cover that.
 */
function InstantTable({ label, refused, children }: { label: string; refused: Refused | undefined; children: ReactNode }) {
  const row = useRef<Element | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const said = line.current;
    if (!said || !row.current) return;
    const own = said.getBoundingClientRect();
    const changed = row.current.getBoundingClientRect();
    if (own.top < changed.bottom && own.bottom > changed.top) said.style.insetBlockEnd = `${String(parseFloat(getComputedStyle(said).bottom) + own.bottom - changed.top)}px`;
  }, [refused]);
  return <div className="instant" onChange={(event) => { row.current = (event.target as Element).closest("tr"); }}>
    <TableScroll label={label}>{children}</TableScroll>
    <div className="instant-said">{refused && <p key={refused.count} ref={line} className="notice error" role="alert">{refused.text}</p>}</div>
  </div>;
}

type Level = components["schemas"]["NotificationLevel"];
const levelLabel: Record<Level, string> = { participating: "Participating", all: "All activity", mute: "Mute" };

function useRules() {
  const { workspace } = useScope();
  const key = useKey();
  const read = async (signal?: AbortSignal) => data(await api.GET("/workspaces/{workspace}/me/notification-rules", { params: { path: { workspace } }, ...signal && { signal } })).items;
  return { read, query: useQuery({ queryKey: key("notifications", "rules"), queryFn: ({ signal }) => read(signal) }) };
}

/** Per-project notification levels (ADR 0056). Participating is the default and stores nothing. */
function ProjectLevels() {
  const { workspace, projects } = useScope();
  const key = useKey();
  const { read, query: rules } = useRules();
  const saves = useInstantSaves<components["schemas"]["NotificationRule"][]>(key("notifications", "rules"), read);
  const set = (project: string, level: Level) => {
    saves.save((now) => [...now.filter((rule) => rule.projectId !== project), ...level === "participating" ? [] : [{ projectId: project, level }]], async () => {
      const params = { params: { path: { workspace, project } } };
      if (level === "participating") check(await api.DELETE("/workspaces/{workspace}/me/notification-rules/projects/{project}", params));
      else data(await api.PUT("/workspaces/{workspace}/me/notification-rules/projects/{project}", { ...params, body: { level } }));
    });
  };
  return <section className="panel" aria-labelledby="levels-title">
    <h2 id="levels-title">Project notifications</h2>
    <p className="muted">Participating: issues you created, are assigned to, are mentioned on or watch. All activity: also every new issue, comment and status change
      in the project. Mute: only mentions, assignments and agent approval requests.</p>
    {rules.error && <LoadFailed inline what="Project notifications" error={rules.error} busy={rules.isFetching} onRetry={rules.refetch} />}
    {rules.isPending && <Loading shape="table" rows={Math.min(Math.max(projects.length, 1), 7)}>Loading project notifications…</Loading>}
    {rules.data && (projects.length === 0 ? <p>No projects are available to this account.</p> :
      <InstantTable label="Projects and levels" refused={saves.refused}><table className="issues levels"><thead><tr><th scope="col">Project</th><th scope="col">Notify me about</th></tr></thead>
        <tbody>{projects.map((project) => <tr key={project.id}>
          <th scope="row">{project.name}</th>
          <td><select aria-label={`Notifications for ${project.name}`}
            value={rules.data.find((rule) => rule.projectId === project.id)?.level ?? "participating"}
            onChange={(event) => { set(project.id, event.target.value as Level); }}>
            {Object.entries(levelLabel).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select></td>
        </tr>)}</tbody></table></InstantTable>)}
  </section>;
}

/** What happened, short, for the quiet line under an inbox row's title (the issue is the title). */
const did: Record<Kind, string> = { assigned: "assigned you", mentioned: "mentioned you", commented: "commented", status_changed: "changed the status", automation: "sent an automated notice",
  agent: "reported on an agent run", approval: "asked for an approval", approved: "approved it", created: "created it" };

/** Kinds that ask something of the person (they were mentioned, assigned or asked to approve); the rest are updates. */
const forYou = new Set<Kind>(["mentioned", "assigned", "approval"]);

/** The kinds in the Kind filter, in two labelled groups as the list has them (chunking): what asks something of you, then updates. */
const kindGroups: { label: string; kinds: Kind[] }[] = [
  { label: "For you", kinds: ["mentioned", "assigned", "approval"] },
  { label: "Updates", kinds: ["commented", "status_changed", "agent", "approved", "created", "automation"] },
];

/** The kind a filter value names, or "" (every kind). */
const kindOf = (value: string): Kind | "" => (Object.keys(kindLabel) as Kind[]).find((item) => item === value) ?? "";

/** The rows the inbox's keys move between, and what takes focus in each. */
const ROWS = ".inbox .feed-row";
const ROW_FOCUS = ":scope > .feed-main > a.feed-title, :scope > .feed-main > summary.feed-title";

/**
 * Inbox (ADR 0167, laws of UX): the unread count with Unread and All, the kind filter and Mark all read beside it; then two
 * bordered groups, newest first in each: For you (mentions, assignments, approval requests) and Updates (everything else). A
 * row is the issue's title over its key, who did what and when; unread rows carry a dot, a heavier title and the word
 * "Unread" for screen readers, and an approval request also "Decision needed" (never colour alone). Marking read or unread
 * happens at once and can be undone (Flow, Tesler's law); J and K move between rows, E marks the focused one, Enter opens it.
 * A run from one import or bulk edit is one row that opens to its issues (A17-13). Notifications that arrive while the page
 * is open are cued.
 */
export function Inbox() {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const [unreadOnly, setUnreadOnly] = useState(true);
  const [kind, setKind] = useState<Kind | "">("");
  const list = useInfiniteQuery({
    queryKey: key("notifications", "list", unreadOnly, kind),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: Page) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<Page> => data(await api.GET("/workspaces/{workspace}/notifications", {
      params: { path: { workspace }, query: { limit: 50, unread: unreadOnly, ...(kind && { kind }), ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  // The rows stay while the read ones, or those of another kind, are asked for.
  const stands = useStands(list.data !== undefined, list.error !== null);
  // Nor does the press that opens an issue change them while the inbox is still on screen: read, its notification leaves the
  // list, and another would stand under the pointer (REV Y1-C3).
  const steady = !useAhead();
  // The server's own counts: of every kind, and of the chosen one.
  const unreadCount = list.data?.pages[0]?.unreadCount ?? 0;
  const unreadShown = kind ? list.data?.pages[0]?.kindUnreadCount ?? 0 : unreadCount;
  const sections = [
    { id: "for-you", title: "For you", icon: <NavIcon name="my-work" />, items: items.filter((n) => forYou.has(n.kind)) },
    { id: "updates", title: "Updates", icon: <NavIcon name="inbox" />, items: items.filter((n) => !forYou.has(n.kind)) },
  ].filter((section) => section.items.length > 0);
  // Unread mode lists only unread rows, so its For you group can say how many are unread; All mixes in read ones (P04-016).
  const mine = unreadOnly && !kind ? items.filter((n) => forYou.has(n.kind)).length : 0;
  const refresh = () => client.invalidateQueries({ queryKey: key("notifications") });
  const settings = { workspace, settings: "notifications" };

  // What arrived since the list was last drawn (another person's mention, a run's report) is cued, one row at a time, and said.
  const filter = `${String(unreadOnly)} ${kind}`;
  const seen = useRef<{ filter: string; ids: Set<string> } | undefined>(undefined);
  const ids = items.map((n) => n.id).join(" ");
  useEffect(() => {
    if (!list.data) return;
    const before = seen.current?.filter === filter ? seen.current.ids : undefined;
    const fresh = arrived(before, items);
    seen.current = { filter, ids: new Set(items.map((n) => n.id)) };
    const [first] = fresh;
    if (first) flashChanged(document.querySelector(`[data-notification="${first.id}"]`), fresh.length === 1 ? "A new notification arrived." : `${String(fresh.length)} new notifications arrived.`);
  }, [ids, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Marks notifications read or unread at once, in every list on screen and in the counts, then tells the server (Doherty
   * threshold): a run is one request per 100 ids, so it does not shrink row by row (P04-018). A refusal puts the server's
   * state back and says why.
   */
  const setRead = (group: Notification[], read: boolean) => {
    const marked = new Set(group.map((n) => n.id));
    const stamp = new Date().toISOString();
    void client.cancelQueries({ queryKey: key("notifications", "list") });
    for (const [queryKey, pages] of client.getQueriesData<InfiniteData<Page>>({ queryKey: key("notifications", "list") })) {
      if (pages) client.setQueryData<InfiniteData<Page>>(queryKey, { ...pages, pages: markInPages(pages.pages, marked, read, queryKey.at(-2) === true, stamp) });
    }
    const changed = group.filter((n) => Boolean(n.readAt) !== read).length;
    client.setQueryData<number>(key("notifications", "unread"), (count) => count === undefined ? count : Math.max(0, count + (read ? -changed : changed)));
    const send = async () => {
      for (let at = 0; at < group.length; at += 100) {
        data(await api.PUT("/workspaces/{workspace}/notifications", { params: { path: { workspace } }, body: { ids: group.slice(at, at + 100).map((n) => n.id), read } }));
      }
    };
    return send().catch((error: unknown) => { action.fail(`Not marked ${read ? "read" : "unread"}: ${message(error)}`); }).finally(() => { void refresh(); });
  };
  /** Opens a notification's issue and marks it read, with the others in its row about the same issue (`row`), also while another action runs. */
  const open = (n: Notification, row: Notification[] = [n]) => {
    const unread = row.filter((item) => item.issueId === n.issueId && !item.readAt);
    // Over the inbox itself, so closing the issue comes back here (V12-10). First, so the rows hold still until it is there (Y1-C3).
    navigate({ workspace, page: "inbox", issue: n.issueKey });
    if (unread.length > 0) void setRead(unread, true);
  };
  // The link reads as one sentence ("Ava Chen changed the status of ATL-17 API shows the wrong time zone to To do"); the
  // title is what shows, the rest is said by the line under it.
  // Its unread state is its description, not part of the name.
  const link = (n: Notification, className?: string, row?: Notification[]) => <a className={className} aria-describedby={n.readAt ? undefined : `unread-${n.id}`} {...cut(className && n.issueTitle)} href={`/?workspace=${workspace}&page=inbox&issue=${n.issueKey}`}
    onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); open(n, row); }}>
    <span className="visually-hidden">{n.actorName} {verb[n.kind]} {n.issueKey} </span><span className="issue-title" {...cut(className ? undefined : n.issueTitle)}>{n.issueTitle}</span>
    {n.kind === "status_changed" && n.message && <span className="visually-hidden"> to {n.message}</span>}</a>;
  const toggle = (group: Notification[], context: string) => {
    const unread = group.filter((n) => !n.readAt);
    const read = unread.length > 0;
    // Marked read, a row leaves the Unread list: focus goes to the next row's button, else to a group's heading (R06-22). The
    // button is never disabled, which would drop focus while the request runs; marking is instant, so triage never waits.
    const press = (event: MouseEvent<HTMLButtonElement>) => {
      const next = nextRow(event.currentTarget, ".feed-row", ".feed-action");
      const changed = read ? unread : group;
      void setRead(changed, read);
      announce(`Marked ${context} ${read ? "read" : "unread"}.`, { undo: () => {
        void setRead(changed, !read);
        announce(`Marked ${context} ${read ? "unread" : "read"} again.`);
      } });
      if (read && unreadOnly) focusAfter(next, "inbox-for-you", "inbox-updates", pageHeading);
    };
    return <button type="button" className="quiet feed-action" onClick={press} {...tip(read ? "Mark read" : "Mark unread", "E")}>
      {read ? "Mark read" : "Mark unread"}<span className="visually-hidden"> {context}</span></button>;
  };
  const when = (n: Notification) => <time className="feed-time" dateTime={n.createdAt} {...tip(formatDateTime(n.createdAt))}>{formatWhen(n.createdAt)}</time>;

  /** J and K (or ↓ and ↑) go from row to row, E marks the focused row read or unread; Enter opens it, as on any link (Flow). */
  const triage = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || busy(event.target)) return;
    const rows = [...document.querySelectorAll<HTMLElement>(ROWS)];
    const at = rows.findIndex((row) => row.contains(event.target as Node));
    const key = event.key.toLowerCase();
    const go = (index: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
      row?.querySelector<HTMLElement>(ROW_FOCUS)?.focus();
      row?.scrollIntoView({ block: "nearest" });
    };
    if (key === "j" || event.key === "ArrowDown") go(at + 1);
    else if (key === "k" || event.key === "ArrowUp") go(at < 0 ? 0 : at - 1);
    else if (key === "e" && at >= 0) rows[at]?.querySelector<HTMLButtonElement>(".feed-action")?.click();
    else return;
    event.preventDefault();
  };
  // From anywhere on the page that is not a field, J goes to the first row (Jakob's law: the keys of mail clients).
  // Heard first (capture), before the shell's own keys, which treat a letter typed soon after another (E, then Ctrl Z) as more
  // typing, and so with nothing focused (the page's body) J still reaches the list. A field, an open dialog, menu or popover
  // (a picker's list takes letters) keeps the key; a toast or tooltip does not.
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing || event.key.toLowerCase() !== "j") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(`${ROWS}, [popover], dialog, input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox']`)
        || document.querySelector("dialog[open], [role='menu']")) return;
      const first = [...document.querySelectorAll<HTMLElement>(`${ROWS} > .feed-main > a.feed-title, ${ROWS} > .feed-main > summary.feed-title`)]
        .find((title) => title.checkVisibility());
      if (!first) return;
      event.preventDefault();
      event.stopPropagation();
      first.focus();
      first.closest(ROWS)?.scrollIntoView({ block: "nearest" });
    };
    addEventListener("keydown", keys, true);
    return () => { removeEventListener("keydown", keys, true); };
  }, []);

  const markAll = () => void action.run(async () => {
    // What can be put back: the unread rows on screen, when they are all there is (no further page).
    const back = !list.hasNextPage ? items.filter((n) => !n.readAt) : [];
    // Only the kind the list shows (P04-002).
    const { updated } = data(await api.POST("/workspaces/{workspace}/notifications/read-all", { params: { path: { workspace }, query: { ...(kind && { kind }) } } }));
    await refresh();
    const said = `Marked ${counted(updated, "notification")}${kind && ` in ${kindLabel[kind]}`} read.`;
    announce(said, back.length > 0 && back.length === updated ? { undo: () => { void setRead(back, false); announce(`Marked ${counted(back.length, "notification")} unread again.`); } } : {});
  });
  return <div className="feed-page inbox" {...useStill(list.isPending && stands)}>
    <div className="feed-head">
      <Stays ready={(!list.isPending || !stands) && steady}><p className="plan-summary">{!list.data ? null : unreadShown > 0 ? <span><strong>{unreadShown}</strong> unread{kind && ` in ${kindLabel[kind]}`}</span> : <span>Nothing unread{kind && ` in ${kindLabel[kind]}`}</span>}
        {mine > 0 && <span><strong>{mine}{list.hasNextPage ? "+" : ""}</strong> unread for you</span>}</p></Stays>
      <div className="feed-tools">
        <div className="segmented" role="group" aria-label="Show">
          <button type="button" aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(true); }}>Unread</button>
          <button type="button" aria-pressed={!unreadOnly} onClick={() => { setUnreadOnly(false); }}>All</button>
        </div>
        {/* Ten kinds: a searchable choice in the two groups the list has, its label on the same line as the other tools (choice overload). */}
        <SearchSelect label="Kind" value={kind} recommended="" onChange={(value) => { setKind(kindOf(value)); }}
          options={[{ value: "", label: "All" }, ...kindGroups.flatMap((group) => group.kinds.map((k) => ({ value: k, label: kindLabel[k], group: group.label })))]} />
        <button className="secondary" disabled={action.busy || unreadShown === 0} onClick={markAll}>Mark all read<span className="visually-hidden">{kind && ` in ${kindLabel[kind]}`}</span></button>
        <InfoTip label="Inbox keys" text="J and K move between notifications, E marks the focused one read or unread, Enter opens its issue. Undo with Ctrl or ⌘ Z while the message shows." />
      </div>
    </div>
    <Alert>{action.error}</Alert>
    {list.error && <LoadFailed what="Your notifications" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
    {list.isPending && (stands ? <Loading className="visually-hidden">Loading notifications…</Loading> : <SkeletonList tall rows={6} label="Loading notifications…" />)}
    <Stays ready={(!list.isPending || !stands) && steady}>
    {list.data && items.length === 0 && (kind
      ? <EmptyState icon="inbox" title={`${unreadOnly ? "Nothing unread" : "No notifications"} in ${kindLabel[kind]}.`}
        action={<button type="button" className="secondary" onClick={() => { setKind(""); }}>Show all kinds</button>}>
        {unreadOnly && unreadCount > 0 ? `${String(unreadCount)} of other kinds ${unreadCount === 1 ? "is" : "are"} unread.` : "Other kinds may have some."}</EmptyState>
      : <EmptyState icon="inbox" title={unreadOnly ? "You’re all caught up." : "No notifications yet."}
        action={<a className="button secondary" href={href({ workspace, page: "home" })} onClick={(event) => { follow(event, { workspace, page: "home" }); }}>Go to My work</a>}>
        {unreadOnly ? "New assignments, mentions and replies show here. Your issues wait on My work." : "Assignments, mentions, comments and agent updates on your issues show here."}</EmptyState>)}
    {items.length > 0 && <div className="feed-groups" role="list" aria-label="Notifications" onKeyDown={triage}>{sections.map((section) => {
      const id = `inbox-${section.id}`;
      return <div key={section.id} role="listitem" className="plan-group feed-group" aria-labelledby={id}>
        <h2 id={id} className="plan-group-head">{section.icon}<span>{section.title}</span> <span className="count">{section.items.length}{list.hasNextPage ? "+" : ""}</span></h2>
        <ul className="feed-rows" aria-label={section.title}>{groupNotifications(section.items).map((group) => {
          const [first] = group;
          if (!first) return null;
          const unread = group.some((n) => !n.readAt);
          const single = group.length === 1;
          const dot = <><span className="feed-lead" aria-hidden="true">{unread && <span className="unread-dot" />}</span>
            {unread && <span id={single ? `unread-${first.id}` : `unread-run-${first.id}`} className="visually-hidden">Unread</span>}</>;
          if (single) return <li key={first.id} data-notification={first.id} className={`feed-row ${unread ? "unread" : "read"}`} onClick={rowClick(() => { open(first); })}>
            {dot}
            <div className="feed-main">
              {link(first, "feed-title")}
              {/* Read as part of the link; without a message of its own the line is only drawn. */}
              <p className="feed-sub" aria-hidden={first.message && first.kind !== "status_changed" ? undefined : true}>
                {first.kind === "approval" && unread && <Marker tone="attention">Decision needed</Marker>}
                {/* On a narrow page the time moves here, so the row keeps two lines (feeds.css shows one of the two). */}
                <span className="feed-key" aria-hidden="true">{first.issueKey}</span>
                {when(first)}
                <span className="feed-did" aria-hidden="true"><strong>{first.actorName}</strong> {did[first.kind]}{first.kind === "status_changed" && first.message && <> to <strong>{first.message}</strong></>}</span>
                {first.message && first.kind !== "status_changed" && <span className="feed-message" {...cut(first.message)}>{first.message}</span>}
              </p>
            </div>
            <div className="feed-aside">{toggle(group, first.issueKey)}{when(first)}</div>
          </li>;
          // An issue the run touched twice is one line, unread while any of its notifications is (P28-004).
          const issues = distinctIssues(group);
          return <li key={first.id} data-notification={first.id} className={`feed-row ${unread ? "unread" : "read"}`}>
            {dot}
            <details className="feed-main inbox-group">
              <summary className="feed-title" aria-describedby={unread ? `unread-run-${first.id}` : undefined}><NavIcon name="expand" /><span><strong>{first.actorName}</strong> {verb[first.kind]} {issues.length === 1 ? first.issueKey : issueCount(issues.length)}</span></summary>
              <ul>{issues.map((n) => <li key={n.id} className={n.readAt ? "read" : "unread"}>
                {!n.readAt && <span id={`unread-${n.id}`} className="visually-hidden">Unread</span>}<span className="feed-key">{n.issueKey}</span> {link(n, undefined, group)}</li>)}</ul>
            </details>
            <div className="feed-aside">{toggle(group, `${issues.length === 1 ? first.issueKey : issueCount(issues.length)} from ${first.actorName}`)}{when(first)}</div>
          </li>;
        })}</ul>
      </div>;
    })}</div>}
    <LoadMore className="secondary feed-more" query={list} rows=".inbox .feed-row > a, .inbox .feed-main > a, .inbox .feed-main > summary" />
    </Stays>
    {/* What reaches the person, and where, is a setting: one link to it under the list, not the settings table on the triage page
        (cognitive load). With the list, not before it, so it does not move when the rows arrive. */}
    {!list.isPending && <p className="feed-foot muted">Choose which notifications reach you, in Schoty and by email, in{" "}
      <a href={href(settings)} onClick={(event) => { follow(event, settings); }}>Settings › Notifications</a>.</p>}
  </div>;
}
