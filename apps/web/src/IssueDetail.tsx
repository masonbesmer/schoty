import { Activity } from "./Activity.tsx";
import { IssueAgentRuns } from "./AgentRuns.tsx";
import { Assist } from "./Assist.tsx";
import { GitLinks } from "./GitLinks.tsx";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { announce } from "./announce.tsx";
import { api, data, message, problemCode, versionTag } from "./api.ts";
import { Transitions } from "./Transitions.tsx";
import { Alert, useAction } from "./forms.tsx";
import { BlockedBadge, IssueStatus } from "./Badges.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { AttachForm, Attachments, RelationForm, Relations } from "./IssueLinks.tsx";
import { isUUID, useKey, type Project, useProjectTypes, useRefresh, useScope, type Issue } from "./issues.ts";
import { DescriptionField, PropertiesAside, TitleField, useSave } from "./IssueProperties.tsx";
import { usePreference } from "./prefs.ts";
import { href, navigate, samePlace, useRoute, type Route } from "./route.ts";
import { usePresence } from "./realtime.tsx";
import { useIssueMenu } from "./IssueMenu.tsx";

type IssueBacklinkPage = components["schemas"]["IssueBacklinkPage"];

/** Approvals of the issue's current status (ADR 0055): who approved, approve, withdraw. */
function Approvals({ issue, canApprove, onStale }: { issue: Issue; canApprove: boolean; onStale: () => Promise<void> }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const list = useQuery({
    queryKey: key("issue", issue.id, "approvals"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/approvals", { params: { path: { workspace, issue: issue.id } }, signal })).items,
  });
  const mine = list.data?.some((item) => item.userId === user) ?? false;
  const change = (approve: boolean) => void action.run(async () => {
    const params = { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version) } };
    const result = approve ? await api.POST("/workspaces/{workspace}/issues/{issue}/approvals", { params }) : await api.DELETE("/workspaces/{workspace}/issues/{issue}/approvals/mine", { params });
    if (result.response.status === 412) {
      await onStale();
      throw new Error("The issue changed since you opened it. Review it, then try again.");
    }
    client.setQueryData(key("issue", issue.id, "approvals"), data(result).items);
  });
  return <section aria-labelledby="approvals-title">
    <h3 id="approvals-title">Approvals</h3>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.data && (list.data.length === 0 ? <p className="muted">No one has approved this status yet.</p> :
      <ul className="records" aria-label="Approved by">{list.data.map((item) => <li key={item.userId}>
        <strong>{item.userId === user ? "You" : item.displayName}</strong> <time className="muted" dateTime={item.approvedAt}>{new Date(item.approvedAt).toLocaleString()}</time>
      </li>)}</ul>)}
    {list.data && <div className="actions">
      {mine ? <button className="secondary" disabled={action.busy} onClick={() => { change(false); }}>Withdraw my approval</button>
        : canApprove && <button className="secondary" disabled={action.busy} onClick={() => { change(true); }}>Approve</button>}
    </div>}
    <Alert>{action.error}</Alert>
  </section>;
}

/** Watching sends comment, status and approval notifications about the issue (ADR 0056). */
function WatchToggle({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const watch = useQuery({
    queryKey: key("issue", issue.id, "watch"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/watch", { params: { path: { workspace, issue: issue.id } }, signal })).watching,
  });
  if (watch.data === undefined) return watch.error ? <Alert>{message(watch.error)}</Alert> : null;
  const watching = watch.data;
  return <>
    <button className="secondary" aria-pressed={watching} disabled={action.busy} onClick={() => void action.run(async () => {
      const params = { params: { path: { workspace, issue: issue.id } } };
      const next = data(watching ? await api.DELETE("/workspaces/{workspace}/issues/{issue}/watch", params) : await api.PUT("/workspaces/{workspace}/issues/{issue}/watch", params));
      client.setQueryData(key("issue", issue.id, "watch"), next.watching);
    })}>Watch issue</button>
    <Alert>{action.error}</Alert>
  </>;
}

/** Links of installed plugins (ADR 0053), built by the server from ids only; opened in a new tab without referrer. */
function PluginLinks({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const links = useQuery({
    queryKey: key("issue", issue.id, "plugin-links"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/plugin-links", { params: { path: { workspace, issue: issue.id } }, signal })).items,
  });
  // Only https links are rendered, whatever the server sends.
  const safe = (links.data ?? []).filter((link) => { try { return new URL(link.url).protocol === "https:"; } catch { return false; } });
  if (safe.length === 0) return links.error ? <Alert>{message(links.error)}</Alert> : null;
  return <section aria-labelledby="plugin-links-title">
    <h3 id="plugin-links-title">Plugin links</h3>
    <ul className="records">{safe.map((link) => <li key={`${link.installId}:${link.url}`}>
      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}<span className="visually-hidden"> (opens in a new tab)</span></a>
      <span className="muted"> · {link.pluginName}</span>
    </li>)}</ul>
  </section>;
}

/** Direct children; nothing is drawn while there are none. */
function Children({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const children = useQuery({
    queryKey: key("issue", issue.id, "children"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", { params: { path: { workspace, issue: issue.id } }, signal })).items,
  });
  if (!children.data?.length) return children.error ? <Alert>{message(children.error)}</Alert> : null;
  return <section aria-labelledby="children-title">
    <h3 id="children-title">Child issues</h3>
    <ul className="records">{children.data.map((child) => <li key={child.id}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: child.key }); }}><code>{child.key}</code> {child.title}</button>
    </li>)}</ul>
  </section>;
}

/**
 * The compact row of actions under the description (ADR 0084): Add child issue opens the New issue dialog;
 * Add relation and Attach files open their form in place. Escape or Cancel closes a form and focus returns
 * to its button; so does a successful save.
 */
function IssueActions({ issue, project }: { issue: Issue; project: Project }) {
  const [form, setForm] = useState<"relation" | "files">();
  const [creating, setCreating] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const close = () => {
    const open = form;
    flushSync(() => { setForm(undefined); });
    row.current?.querySelector<HTMLElement>(`[data-open="${open ?? ""}"]`)?.focus();
  };
  const toggle = (next: "relation" | "files") => { if (form === next) close(); else setForm(next); };
  return <div className="issue-actions-area" onKeyDown={(event) => {
    if (event.key === "Escape" && form && !event.defaultPrevented) { event.preventDefault(); close(); }
  }}>
    <div ref={row} className="issue-actions">
      <button type="button" className="quiet" data-open="child" onClick={() => { setCreating(true); }}>Add child issue</button>
      <button type="button" className="quiet" data-open="relation" aria-expanded={form === "relation"} onClick={() => { toggle("relation"); }}>Add relation</button>
      <button type="button" className="quiet" data-open="files" aria-expanded={form === "files"} onClick={() => { toggle("files"); }}>Attach files</button>
    </div>
    {form === "relation" && <RelationForm issue={issue} onDone={close} />}
    {form === "files" && <AttachForm issue={issue} onDone={close} />}
    {creating && <CreateIssue project={project} parent={issue} onClose={() => {
      flushSync(() => { setCreating(false); });
      row.current?.querySelector<HTMLElement>('[data-open="child"]')?.focus();
    }} />}
  </div>;
}

/** Readable issues whose description or comments reference this one (ADR 0060), newest first. */
function ReferencedBy({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const sources = useInfiniteQuery({
    queryKey: key("issue", issue.id, "referenced-by"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssueBacklinkPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssueBacklinkPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/referenced-by", {
      params: { path: { workspace, issue: issue.id }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const items = sources.data?.pages.flatMap((page) => page.items) ?? [];
  if (sources.isPending) return <p role="status" className="muted">Loading references…</p>;
  if (items.length === 0) return sources.error ? <Alert>{message(sources.error)}</Alert> : null;
  return <section aria-labelledby="referenced-by-title">
    <h3 id="referenced-by-title">Referenced by</h3>
    <ul className="records">{items.map((item) => <li key={`${item.issueId}:${item.commentId ?? ""}`}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: item.key }); }}><code>{item.key}</code> {item.title}</button>
      <span className="muted"> · {item.statusName ?? item.status} · {item.source === "comment" ? "in a comment" : "in the description"}</span>
    </li>)}</ul>
    {sources.error && <Alert>{message(sources.error)}</Alert>}
    {sources.hasNextPage && <button className="secondary" disabled={sources.isFetchingNextPage} onClick={() => void sources.fetchNextPage()}>Load more</button>}
  </section>;
}

/**
 * Leaves the issue view. When the view was opened from the page behind it, going back keeps that page's
 * history entry, so browser back and × behave alike; a deep link replaces itself with the page instead.
 */
export function closeIssue(route: Route) {
  const from = (history.state as { from?: unknown } | null)?.from;
  if (typeof from === "string" && samePlace(from, href({ ...route, issue: undefined }))) history.back();
  else navigate({ ...route, issue: undefined }, true);
}

/** Which arrow had focus when the user stepped to a sibling: the new view puts focus back on it. */
let stepped: "previous" | "next" | undefined;

/** The parent, as a breadcrumb chip, and arrows through its children (the issue's siblings). */
function Lineage({ issue }: { issue: Issue }) {
  const arrows = useRef<HTMLLIElement>(null);
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const parentId = issue.parentId ?? "";
  const parent = useQuery({
    queryKey: key("issue", parentId), enabled: Boolean(issue.parentId),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: parentId } }, signal })),
  });
  const siblings = useQuery({
    queryKey: key("issue", parentId, "children"), enabled: Boolean(issue.parentId),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", { params: { path: { workspace, issue: parentId } }, signal })).items,
  });
  useEffect(() => {
    if (!stepped || !siblings.data) return;
    const buttons = [...(arrows.current?.querySelectorAll("button") ?? [])];
    const wanted = stepped === "previous" ? buttons[0] : buttons[1];
    (wanted && !wanted.disabled ? wanted : buttons.find((button) => !button.disabled))?.focus();
    stepped = undefined;
  }, [siblings.data]);
  if (!issue.parentId) return null;
  const list = siblings.data ?? [];
  const at = list.findIndex((item) => item.id === issue.id);
  const previous = list[at - 1];
  const next = list[at + 1];
  // Stepping replaces the history entry, so closing still returns to the page the view was opened from.
  const step = (to: (typeof list)[number], direction: "previous" | "next") => {
    stepped = direction;
    navigate({ ...route, issue: to.key }, true);
  };
  return <>
    <li><a className="parent-chip" href={href({ ...route, issue: parent.data?.key ?? parentId })} title={parent.data?.title}
      onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: parent.data?.key ?? parentId }); }}>{parent.data?.key ?? "Parent"}</a></li>
    {at >= 0 && list.length > 1 && <li className="siblings" ref={arrows}>
      <button type="button" className="quiet" disabled={!previous} aria-label={previous ? `Previous sibling: ${previous.key}` : "No previous sibling"}
        onClick={() => { if (previous) step(previous, "previous"); }}>‹</button>
      <span className="muted"><span className="visually-hidden">Sibling </span>{at + 1}<span aria-hidden="true">/</span><span className="visually-hidden"> of </span>{list.length}</span>
      <button type="button" className="quiet" disabled={!next} aria-label={next ? `Next sibling: ${next.key}` : "No next sibling"}
        onClick={() => { if (next) step(next, "next"); }}>›</button>
    </li>}
  </>;
}

/**
 * The issue as a full view over the content area (docs/26, V12-6; ADR 0073). The header holds the
 * breadcrumb, actions, copy link, the properties toggle and close, then status, transitions, approvals and
 * watch; the title and description edit in place; properties sit in an aside that stacks under 650px.
 */
export function IssueView({ reference }: { reference: string }) {
  const { workspace, projects, user } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const route = useRoute();
  const action = useAction();
  const issue = useQuery({
    queryKey: key("issue", reference),
    queryFn: async ({ signal }) => isUUID(reference)
      ? data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: reference } }, signal }))
      : data(await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace, issueKey: reference } }, signal })),
  });
  const current = issue.data;
  const types = useProjectTypes(current?.projectId).data;
  const viewers = usePresence(current?.id, user);
  const project = projects.find((item) => item.id === current?.projectId);
  const editable = project?.capabilities.mutateIssues ?? false;
  const [aside, setAside] = usePreference("issue-aside", "shown");
  const menu = useIssueMenu(current);
  const ref = useRef<HTMLElement>(null);
  const save = useSave(current, reference);
  // Focus moves into the view once, so the next Tab starts here and screen readers announce the issue.
  const focused = useRef(false);
  useEffect(() => {
    if (!current || focused.current) return;
    focused.current = true;
    if (!stepped && !ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
  }, [current]);
  const link = current ? new URL(href({ workspace, issue: current.key }), location.origin).href : "";
  // Closing once: a second × or a repeated Escape before the history moves must not go back twice.
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    closeIssue(route);
  };
  // Escape closes the view unless something inside it (a field with edits, menu, popover or dialog) is using the key.
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.querySelector("dialog[open], :popover-open, .menu")) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true']") && target.dataset.dirty !== "false") return;
      if (closing.current) return;
      closing.current = true;
      closeIssue(route);
    };
    addEventListener("keydown", keys);
    return () => { removeEventListener("keydown", keys); };
  }, [route]);

  return <section ref={ref} className="issue-view" tabIndex={-1} aria-labelledby="issue-heading" data-aside={aside}>
    <header className="issue-head" {...menu.contextProps}>
      <nav className="crumbs" aria-label="Issue path"><ol>
        {project && <li><a href={href({ workspace, project: project.id })} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id }); }}>{project.name}</a></li>}
        {current && <Lineage issue={current} />}
        <li aria-current="page"><code>{current?.key ?? reference}</code></li>
      </ol></nav>
      <span className="issue-tools">
        {menu.trigger}
        <button type="button" className="quiet" disabled={!current} onClick={() => {
          if (typeof navigator.clipboard === "undefined") { announce(`Copying needs a secure (https) connection. ${link}`); return; }
          navigator.clipboard.writeText(link).then(() => { announce(`Copied the link to ${current?.key ?? ""}.`); }, () => { announce(`Could not copy. ${link}`); });
        }}>Copy link</button>
        <button type="button" className="quiet" aria-pressed={aside === "shown"} aria-controls={aside === "shown" ? "issue-aside" : undefined}
          onClick={() => { setAside(aside === "shown" ? "hidden" : "shown"); }}>Properties</button>
        <button type="button" className="quiet" onClick={close} aria-label="Close issue" aria-keyshortcuts="Escape">×</button>
      </span>
      {menu.element}
    </header>
    <h1 id="issue-heading" className="visually-hidden">{current ? `${current.key} ${current.title}` : "Issue"}</h1>
    {viewers.length > 0 && <p className="presence" role="status">Also viewing: {viewers.map((viewer) => viewer.displayName).join(", ")}</p>}
    {issue.error && <Alert>{problemCode(issue.error) === "not_found" ? "This issue is not available." : message(issue.error)}</Alert>}
    {issue.isPending && <p role="status">Loading issue…</p>}
    {current && <div className="issue-body">
      <div className="issue-top">
        <TitleField key={current.id} issue={current} save={save} editable={editable} />
        <div className="issue-state">
          <IssueStatus types={types} issue={current} />
          {current.blocked && <BlockedBadge />}
          <Transitions issue={current} onChanged={refresh} />
          <Approvals issue={current} canApprove={editable} onStale={refresh} />
          <WatchToggle issue={current} />
        </div>
        <DescriptionField key={current.id} issue={current} save={save} editable={editable} />
        {editable && project && <IssueActions issue={current} project={project} />}
      </div>
      {aside === "shown" && <PropertiesAside key={current.id} issue={current} save={save} editable={editable} projectName={project?.name ?? "—"} />}
      <div className="issue-rest">
        <Children issue={current} />
        <Relations issue={current} editable={editable} />
        <Attachments issue={current} can={{ mutate: editable, administer: project?.capabilities.administer ?? false }} />
        <ReferencedBy issue={current} />
        <Assist issue={current} />
        <IssueAgentRuns issue={current} />
        <GitLinks issue={current} />
        <PluginLinks issue={current} />
        <Activity issue={current} can={{ comment: project?.capabilities.comment ?? false, administer: project?.capabilities.administer ?? false }} />
        <Alert>{action.error}</Alert>
        <div className="actions">
          <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
            const blob = data(await api.GET("/workspaces/{workspace}/issues/{issue}/markdown", { params: { path: { workspace, issue: current.id } }, parseAs: "blob" }));
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `${current.key}.md`;
            anchor.click();
            URL.revokeObjectURL(url);
          })}>Download as Markdown</button>
          {editable && <button className="secondary danger" onClick={(event) => { menu.choose("trash", event.currentTarget); }}>Move to trash…</button>}
        </div>
      </div>
    </div>}
  </section>;
}
