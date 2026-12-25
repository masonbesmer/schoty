import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { EmptyState } from "./EmptyState.tsx";
import { focusAfter, nextRow, pageHeading } from "./focus.ts";
import { IssueRows } from "./IssueRows.tsx";
import { useNamesSettled } from "./IssueTable.tsx";
import { NoProjects } from "./NoProjects.tsx";
import { distinctIssues, groupNotifications } from "./inbox.ts";
import { announce } from "./announce.tsx";
import { api, check, data, message } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, type Issue } from "./issues.ts";
import { href, navigate, follow, plainClick, rowClick, useAhead } from "./route.ts";
import { NavIcon } from "@schoty/design-tokens";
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

type BucketKind = "overdue" | "today" | "week" | "later" | "created";
const bucketIcon: Record<BucketKind, ReactNode> = {
  overdue: <NavIcon name="clock" />, today: <NavIcon name="today" />, week: <NavIcon name="my-issues" />, later: <NavIcon name="backlog" />, created: <NavIcon name="plus" />,
};

function Bucket({ title, kind, issues }: { title: string; kind: BucketKind; issues: Issue[] }) {
  const id = `bucket-${title.toLowerCase().replace(/\W+/gu, "-")}`;
  return <section className={`home-bucket ${kind}`} aria-labelledby={id}>
    <h3 id={id}><span className="home-bucket-icon">{bucketIcon[kind]}</span>{title} <span className="count">{issues.length}</span></h3>
    <IssueRows issues={issues} label={title} />
  </section>;
}

/**
 * My work (ADR 0166): the day and a one-line count of what is due, with the inbox beside it; then the open issues assigned
 * to the user in due-date buckets (only those with issues), Overdue first, each a bordered group; on wide screens the
 * issues the user created recently sit in a column of their own.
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
  const failed = dashboard.error && <LoadFailed what="Your work" error={dashboard.error} busy={dashboard.isFetching} onRetry={dashboard.refetch} />;
  const d = dashboard.data;
  // The rows' types and labels are read per project: the page waits for them too, so no row's second line moves once drawn.
  // Only at first: a later refresh that brings another project's issue does not take the page away.
  const { settled, missing } = useNamesSettled(d && [...d.overdue, ...d.dueToday, ...d.upcoming, ...d.later, ...d.createdByMe].map((issue) => issue.projectId));
  if (!d || !settled) return <div className="home page-column">{failed ?? <PageLoading>Loading your work…</PageLoading>}</div>;
  const assigned: { title: string; kind: BucketKind; issues: Issue[]; count: string }[] = [
    { title: "Overdue", kind: "overdue", issues: d.overdue, count: "overdue" },
    { title: "Due today", kind: "today", issues: d.dueToday, count: "due today" },
    { title: "Next 7 days", kind: "week", issues: d.upcoming, count: "in the next 7 days" },
    { title: "Later or no due date", kind: "later", issues: d.later, count: "later" },
  ];
  const shown = assigned.filter((bucket) => bucket.issues.length > 0);
  const all = { workspace, page: "issues" as const };
  const inbox = { workspace, page: "inbox" as const };
  return <div className="home page-column">
    <h2 className="visually-hidden">Your work</h2>
    {failed}
    <NamesMissing missing={missing} />
    <div className="home-summary">
      <div>
        <p className="home-today">{formatDay(d.today, { weekday: "long", month: "long", day: "numeric" })}</p>
        <p className="plan-summary">
          {d.overdue.length === 0 && <span>Nothing overdue</span>}
          {shown.map((bucket) => <span key={bucket.kind} className={bucket.kind === "overdue" ? "late" : undefined}>
            {bucket.kind === "overdue" && <NavIcon name="clock" />}<strong>{bucket.issues.length}</strong> {bucket.count}</span>)}
        </p>
      </div>
      <a className="home-inbox" href={href(inbox)} onClick={(event) => { follow(event, inbox); }}>
        <NavIcon name="inbox" /><span><strong>{d.unreadNotifications}</strong> unread in your inbox</span></a>
    </div>
    <div className="home-columns">
      <div className="home-main">
        {shown.length === 0 && (projects.length === 0 ? <NoProjects /> : <EmptyState icon="my-work" title="No open issues are assigned to you."
          action={<a className="button secondary" href={href(all)} onClick={(event) => { follow(event, all); }}>Browse all issues</a>}>
          Issues assigned to you show here by due date, overdue first.
        </EmptyState>)}
        {shown.map((bucket) => <Bucket key={bucket.kind} {...bucket} />)}
      </div>
      {d.createdByMe.length > 0 && <div className="home-side"><Bucket title="Recently created by you" kind="created" issues={d.createdByMe} /></div>}
    </div>
  </div>;
}

/** Settings › Notifications: the levels per project, then the channels. Both are read before either is drawn, so neither moves the other. */
export function NotificationSettings() {
  const rules = useRules();
  const prefs = usePreferences();
  // Once: a panel that failed and is asked for again waits in its own place, beside the one that arrived.
  if (!rules.query.isFetched || !prefs.query.isFetched) return <PageLoading>Loading notification settings…</PageLoading>;
  return <><ProjectLevels /><Preferences page /></>;
}

function usePreferences() {
  const { workspace } = useScope();
  const key = useKey();
  const read = async (signal?: AbortSignal) => data(await api.GET("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } }, ...signal && { signal } }));
  return { read, query: useQuery({ queryKey: key("notifications", "preferences"), queryFn: ({ signal }) => read(signal) }) };
}

/**
 * Which notifications reach the person where: folded under the Inbox, or (`page`) a section of Settings › Notifications. Its
 * frame is drawn at once; what it waits for, or could not read, shows inside it.
 */
function Preferences({ page = false }: { page?: boolean }) {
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
    {prefs.isPending && (page ? <PageLoading>Loading notification settings…</PageLoading> : <Loading>Loading notification settings…</Loading>)}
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
  return page ? <section className="panel" aria-labelledby="channels-title"><h2 id="channels-title">Notification channels</h2>{settings}</section>
    : <details className="panel folded"><summary><NavIcon name="expand" />Notification settings</summary>{settings}</details>;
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
    {rules.isPending && <PageLoading>Loading project notifications…</PageLoading>}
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

/**
 * Inbox (ADR 0167): the unread count with Unread and All, the kind filter and Mark all read beside it; then two bordered
 * groups, newest first in each: For you (mentions, assignments, approval requests) and Updates (everything else). A row is the issue's title over who did what; unread rows carry a dot and a heavier
 * title. Mark read sits at the right, shown on hover or focus under a fine pointer. A run from one import or bulk edit is
 * one row that opens to its issues (A17-13).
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
  // A run is marked in one request (at most 100 ids each), so it does not shrink row by row while it is under way (P04-018).
  const mark = async (group: Notification[], read: boolean) => {
    for (let at = 0; at < group.length; at += 100) {
      data(await api.PUT("/workspaces/{workspace}/notifications", { params: { path: { workspace } }, body: { ids: group.slice(at, at + 100).map((n) => n.id), read } }));
    }
    await refresh();
  };
  /** Opens a notification's issue and marks it read, with the others in its row about the same issue (`row`), also while another action runs. */
  const open = (n: Notification, row: Notification[] = [n]) => {
    const unread = row.filter((item) => item.issueId === n.issueId && !item.readAt);
    if (unread.length > 0) mark(unread, true).catch((error: unknown) => { action.fail(message(error)); });
    // Over the inbox itself, so closing the issue comes back here (V12-10).
    navigate({ workspace, page: "inbox", issue: n.issueKey });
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
    // button is never disabled, which would drop focus while the request runs.
    const press = (event: MouseEvent<HTMLButtonElement>) => {
      if (action.busy) return;
      const next = nextRow(event.currentTarget, ".feed-row", ".feed-action");
      void action.run(async () => {
        await mark(read ? unread : group, read);
        announce(`Marked ${context} ${read ? "read" : "unread"}.`);
        focusAfter(next, "inbox-for-you", "inbox-updates", pageHeading);
      });
    };
    return <button type="button" className="quiet feed-action" aria-disabled={action.busy || undefined} onClick={press}>
      {unread.length > 0 ? "Mark read" : "Mark unread"}<span className="visually-hidden"> {context}</span></button>;
  };
  const when = (n: Notification) => <time className="feed-time" dateTime={n.createdAt} {...tip(formatDateTime(n.createdAt))}>{formatWhen(n.createdAt)}</time>;
  return <div className="feed-page inbox" {...useStill(list.isPending && stands)}>
    <div className="feed-head">
      <Stays ready={(!list.isPending || !stands) && steady}><p className="plan-summary">{!list.data ? null : unreadShown > 0 ? <span><strong>{unreadShown}</strong> unread{kind && ` in ${kindLabel[kind]}`}</span> : <span>Nothing unread{kind && ` in ${kindLabel[kind]}`}</span>}
        {mine > 0 && <span><strong>{mine}{list.hasNextPage ? "+" : ""}</strong> unread for you</span>}</p></Stays>
      <div className="feed-tools">
        <div className="segmented" role="group" aria-label="Show">
          <button type="button" aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(true); }}>Unread</button>
          <button type="button" aria-pressed={!unreadOnly} onClick={() => { setUnreadOnly(false); }}>All</button>
        </div>
        <label><span>Kind</span><select value={kind} onChange={(e) => { setKind(e.target.value as Kind | ""); }}>
          <option value="">All</option>{(Object.keys(kindLabel) as Kind[]).map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
        </select></label>
        <button className="secondary" disabled={action.busy || unreadShown === 0} onClick={() => void action.run(async () => {
          // Only the kind the list shows (P04-002).
          const { updated } = data(await api.POST("/workspaces/{workspace}/notifications/read-all", { params: { path: { workspace }, query: { ...(kind && { kind }) } } }));
          await refresh();
          announce(`Marked ${counted(updated, "notification")}${kind && ` in ${kindLabel[kind]}`} read.`);
        })}>Mark all read<span className="visually-hidden">{kind && ` in ${kindLabel[kind]}`}</span></button>
      </div>
    </div>
    <Alert>{action.error}</Alert>
    {list.error && <LoadFailed what="Your notifications" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
    {list.isPending && (stands ? <Loading className="visually-hidden">Loading notifications…</Loading> : <PageLoading>Loading notifications…</PageLoading>)}
    <Stays ready={(!list.isPending || !stands) && steady}>
    {list.data && items.length === 0 && (kind
      ? <EmptyState icon="inbox" title={`${unreadOnly ? "Nothing unread" : "No notifications"} in ${kindLabel[kind]}.`}>
        {unreadOnly && unreadCount > 0 ? `${String(unreadCount)} of other kinds ${unreadCount === 1 ? "is" : "are"} unread: choose All kinds to see them.` : "Choose All kinds to see the rest."}</EmptyState>
      : <EmptyState icon="inbox" title={unreadOnly ? "You’re all caught up." : "No notifications yet."}>
        {unreadOnly ? "New assignments, mentions and replies show here." : "Assignments, mentions, comments and agent updates on your issues show here."}</EmptyState>)}
    {items.length > 0 && <div className="feed-groups" role="list" aria-label="Notifications">{sections.map((section) => {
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
          if (single) return <li key={first.id} className={`feed-row ${unread ? "unread" : "read"}`} onClick={rowClick(() => { open(first); })}>
            {dot}
            <div className="feed-main">
              {link(first, "feed-title")}
              {/* Read as part of the link; without a message of its own the line is only drawn. */}
              <p className="feed-sub" aria-hidden={first.message && first.kind !== "status_changed" ? undefined : true}>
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
          return <li key={first.id} className={`feed-row ${unread ? "unread" : "read"}`}>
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
    {/* With the list, not before it: one loader fills the page, and the panel does not move when the rows arrive. Hidden, not
        gone, while another filter's list loads: it stays open. */}
    <div hidden={list.isPending}><Preferences /></div>
  </div>;
}
