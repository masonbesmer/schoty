import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { IssueRows } from "./IssueRows.tsx";
import { groupNotifications } from "./inbox.ts";
import { api, check, data, message } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useScope, type Issue } from "./issues.ts";
import { href, navigate, follow, plainClick } from "./route.ts";
import { NavIcon } from "@schoty/design-tokens";
import { formatDateTime, formatDay, useTimeZone } from "./time.ts";
import { Loading } from "./loading.tsx";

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
  const { workspace } = useScope();
  const key = useKey();
  // "Today" and the due-date buckets follow the display time zone (ADR 0095).
  const zone = useTimeZone();
  const dashboard = useQuery({
    queryKey: key("home", zone),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/me/dashboard", { params: { path: { workspace }, query: { timeZone: zone } }, signal })),
  });
  if (dashboard.error) return <Alert>{message(dashboard.error)}</Alert>;
  const d = dashboard.data;
  if (!d) return <Loading>Loading your work…</Loading>;
  const assigned: { title: string; kind: BucketKind; issues: Issue[]; count: string }[] = [
    { title: "Overdue", kind: "overdue", issues: d.overdue, count: "overdue" },
    { title: "Due today", kind: "today", issues: d.dueToday, count: "due today" },
    { title: "Next 7 days", kind: "week", issues: d.upcoming, count: "in the next 7 days" },
    { title: "Later or no due date", kind: "later", issues: d.later, count: "later" },
  ];
  const shown = assigned.filter((bucket) => bucket.issues.length > 0);
  const all = { workspace, page: "issues" as const };
  const inbox = { workspace, page: "inbox" as const };
  return <div className="home">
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
        {shown.length === 0 && <div className="plan-empty">
          <span className="plan-empty-icon"><NavIcon name="my-work" /></span>
          <p><strong>No open issues are assigned to you.</strong> Issues assigned to you show here by due date, overdue first.</p>
          <a href={href(all)} onClick={(event) => { follow(event, all); }}>Browse all issues</a>
        </div>}
        {shown.map((bucket) => <Bucket key={bucket.kind} {...bucket} />)}
      </div>
      {d.createdByMe.length > 0 && <div className="home-side"><Bucket title="Recently created by you" kind="created" issues={d.createdByMe} /></div>}
    </div>
  </div>;
}

export function Preferences({ open = false }: { open?: boolean }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const prefs = useQuery({
    queryKey: key("notifications", "preferences"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } }, signal })),
  });
  if (prefs.error) return <Alert>{`Notification settings could not be loaded: ${message(prefs.error)}`}</Alert>;
  if (!prefs.data) return <Loading>Loading notification settings…</Loading>;
  const push = prefs.data.pushAvailable === true;
  // Only the channel ticked changes: the row is read fresh first, so a tab or device that is out of date cannot turn the
  // other channels back (A09-1). Preference changes raise no event (ADR 0056), so the page also shows what it read.
  const set = (kind: Kind, change: { inApp?: boolean; email?: boolean; push?: boolean }) => {
    void action.run(async () => {
      const fresh = data(await api.GET("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } } }));
      const current = fresh.items.find((item) => item.kind === kind);
      if (!current) { client.setQueryData(key("notifications", "preferences"), fresh); return; }
      const next = data(await api.PUT("/workspaces/{workspace}/notification-preferences", { params: { path: { workspace } }, body: { items: [{ ...current, ...change }] } }));
      client.setQueryData(key("notifications", "preferences"), next);
    });
  };
  return <details className="panel" open={open}>
    <summary>Notification settings</summary>
    {!prefs.data.emailAvailable && <p className="muted">This server does not send email; email settings take effect once an administrator configures it.</p>}
    {push && <p className="muted">Push goes to the Schoty iOS app on devices where you allowed notifications. A kind is pushed only while “In Schoty” is also on for it.</p>}
    <div className="table-scroll"><table className="issues"><thead><tr><th scope="col">Notify me about</th><th scope="col">In Schoty</th><th scope="col">By email</th>{push && <th scope="col">Push</th>}</tr></thead>
      <tbody>{prefs.data.items.map((p) => <tr key={p.kind}>
        <th scope="row">{kindLabel[p.kind]}</th>
        <td><input type="checkbox" aria-label={`${kindLabel[p.kind]} in Schoty`} checked={p.inApp} disabled={action.busy} onChange={(e) => { set(p.kind, { inApp: e.target.checked }); }} /></td>
        <td><input type="checkbox" aria-label={`${kindLabel[p.kind]} by email`} checked={p.email} disabled={action.busy} onChange={(e) => { set(p.kind, { email: e.target.checked }); }} /></td>
        {push && <td><input type="checkbox" aria-label={`${kindLabel[p.kind]} by push`} checked={p.push ?? false} disabled={action.busy} onChange={(e) => { set(p.kind, { push: e.target.checked }); }} /></td>}
      </tr>)}</tbody></table></div>
    <Alert>{action.error}</Alert>
  </details>;
}

type Level = components["schemas"]["NotificationLevel"];
const levelLabel: Record<Level, string> = { participating: "Participating", all: "All activity", mute: "Mute" };

/** Per-project notification levels (ADR 0056). Participating is the default and stores nothing. */
export function ProjectLevels() {
  const { workspace, projects } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const rules = useQuery({
    queryKey: key("notifications", "rules"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/me/notification-rules", { params: { path: { workspace } }, signal })).items,
  });
  const set = (project: string, level: Level) => void action.run(async () => {
    const params = { params: { path: { workspace, project } } };
    if (level === "participating") check(await api.DELETE("/workspaces/{workspace}/me/notification-rules/projects/{project}", params));
    else data(await api.PUT("/workspaces/{workspace}/me/notification-rules/projects/{project}", { ...params, body: { level } }));
    await client.invalidateQueries({ queryKey: key("notifications", "rules") });
  });
  return <section className="panel" aria-labelledby="levels-title">
    <h2 id="levels-title">Project notifications</h2>
    <p className="muted">Participating: issues you created, are assigned to, are mentioned on or watch. All activity: also every new issue, comment and status change
      in the project. Mute: only mentions, assignments and agent approval requests.</p>
    {rules.error && <Alert>{message(rules.error)}</Alert>}
    {rules.data && (projects.length === 0 ? <p>No projects are available to this account.</p> :
      <div className="table-scroll"><table className="issues"><thead><tr><th scope="col">Project</th><th scope="col">Notify me about</th></tr></thead>
        <tbody>{projects.map((project) => <tr key={project.id}>
          <th scope="row">{project.name}</th>
          <td><select aria-label={`Notifications for ${project.name}`} disabled={action.busy}
            value={rules.data.find((rule) => rule.projectId === project.id)?.level ?? "participating"}
            onChange={(event) => { set(project.id, event.target.value as Level); }}>
            {Object.entries(levelLabel).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select></td>
        </tr>)}</tbody></table></div>)}
    {rules.isPending && <Loading>Loading project notifications…</Loading>}
    <Alert>{action.error}</Alert>
  </section>;
}

/** Inbox: notifications about issues the person can still read, newest first. */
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
  const refresh = () => client.invalidateQueries({ queryKey: key("notifications") });
  const mark = (n: Notification, read: boolean) => action.run(async () => {
    data(await api.PUT("/workspaces/{workspace}/notifications/{notification}", { params: { path: { workspace, notification: n.id } }, body: { read } }));
    await refresh();
  });
  const markAll = (group: Notification[], read: boolean) => action.run(async () => {
    for (const n of group) data(await api.PUT("/workspaces/{workspace}/notifications/{notification}", { params: { path: { workspace, notification: n.id } }, body: { read } }));
    await refresh();
  });
  const open = (n: Notification) => {
    if (!n.readAt) void mark(n, true);
    // Over the inbox itself, so closing the issue comes back here (V12-10).
    navigate({ workspace, page: "inbox", issue: n.issueKey });
  };
  return <>
    <div className="list-controls">
      <label className="switcher"><input type="checkbox" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); }} /> <span>Unread only</span></label>
      <label className="switcher"><span>Kind</span><select value={kind} onChange={(e) => { setKind(e.target.value as Kind | ""); }}>
        <option value="">All</option>{(Object.keys(kindLabel) as Kind[]).map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
      </select></label>
      <span className="muted">{list.data?.pages[0]?.unreadCount ?? 0} unread</span>
      <button className="secondary" disabled={action.busy || !list.data?.pages[0]?.unreadCount} onClick={() => void action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/notifications/read-all", { params: { path: { workspace } } }));
        await refresh();
      })}>Mark all read</button>
    </div>
    <Alert>{action.error}</Alert>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.isPending && <Loading>Loading notifications…</Loading>}
    {list.data && items.length === 0 && <p>{unreadOnly ? "You’re all caught up." : "No notifications yet."}</p>}
    {/* One row per notification, its time and Mark read beside it; a run from one import or bulk edit is one row that opens
        to its issues (A17-13). A status change names the status. */}
    <ul className="records inbox" aria-label="Notifications">{groupNotifications(items).map((group) => {
      const [first] = group;
      if (!first) return null;
      const link = (n: Notification, children: ReactNode) => <a href={`/?workspace=${workspace}&page=inbox&issue=${n.issueKey}`}
        onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); open(n); }}>{children}</a>;
      const issue = (n: Notification) => <><code>{n.issueKey}</code> {n.issueTitle}{n.kind === "status_changed" && n.message && <> to <strong>{n.message}</strong></>}</>;
      const unread = group.filter((n) => !n.readAt);
      const meta = <p className="muted inbox-meta"><time dateTime={first.createdAt}>{formatDateTime(first.createdAt)}</time>{" · "}
        <button className="link" disabled={action.busy} onClick={() => void markAll(unread.length > 0 ? unread : group, unread.length > 0)}>{unread.length > 0 ? "Mark read" : "Mark unread"}</button></p>;
      if (group.length === 1) return <li key={first.id} className={first.readAt ? "read" : "unread"}>
        <p>{link(first, <><strong>{first.actorName}</strong> {verb[first.kind]} {issue(first)}</>)}</p>
        {meta}
        {first.message && first.kind !== "status_changed" && <p className="muted inbox-message">{first.message}</p>}
      </li>;
      return <li key={first.id} className={unread.length > 0 ? "unread" : "read"}>
        <details className="inbox-group">
          <summary><strong>{first.actorName}</strong> {verb[first.kind]} {group.length} issues</summary>
          <ul>{group.map((n) => <li key={n.id} className={n.readAt ? "read" : "unread"}>{link(n, issue(n))}</li>)}</ul>
        </details>
        {meta}
      </li>;
    })}</ul>
    {list.hasNextPage && <button className="secondary" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</button>}
    <Preferences />
  </>;
}
