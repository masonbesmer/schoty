import { Activity } from "./Activity.tsx";
import { IssueAgentRuns } from "./AgentRuns.tsx";
import { Assist } from "./Assist.tsx";
import { GitLinks } from "./GitLinks.tsx";
import { SubIssues } from "./SubIssues.tsx";
import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, data, message, problemCode } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { Attachments } from "./IssueLinks.tsx";
import { isUUID, useKey, useProject, useProjectTypes, useScope, viewOnly, workflowStatus, type Issue } from "./issues.ts";
import { DescriptionField, PropertiesAside, TitleField, useSave } from "./IssueProperties.tsx";
import { usePreference } from "./prefs.ts";
import { useSettled } from "./settled.ts";
import { ReadOnlyNote } from "./ProjectHeader.tsx";
import { Elsewhere } from "./NotAvailable.tsx";
import { useTitle } from "./title.ts";
import { href, navigate, samePlace, useRoute, type Route, follow } from "./route.ts";
import { usePresence } from "./realtime.tsx";
import { copy, useFollowItems, useIssueMenu } from "./IssueMenu.tsx";
import { AsideIcon, CloseIcon, LinkIcon } from "./icons/issue-chrome.tsx";
import { ChevronLeft, ChevronRight } from "./icons/issue-view.tsx";
import "./css/issue-chrome.css";
import "./css/issue-view.css";
import { Loading, PageLoading } from "./loading.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { focusAfter, focusOn } from "./focus.ts";
import { useRestore, useTrash } from "./trash.ts";
import { UnsentTexts } from "./UnsentTexts.tsx";
import { unsentTexts } from "./unsaved.ts";
import { cut } from "./tooltip.ts";
import { LoadMore } from "./LoadMore.tsx";

type IssueBacklinkPage = components["schemas"]["IssueBacklinkPage"];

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
    <h3 aria-level={2} id="plugin-links-title">Plugin links</h3>
    <ul className="records">{safe.map((link) => <li key={`${link.installId}:${link.url}`}>
      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}<span className="visually-hidden"> (opens in a new tab)</span></a>
      <span className="muted"> · {link.pluginName}</span>
    </li>)}</ul>
  </section>;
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
  if (sources.isPending) return <Loading className="muted">Loading references…</Loading>;
  if (items.length === 0) return sources.error ? <Alert>{message(sources.error)}</Alert> : null;
  return <section aria-labelledby="referenced-by-title">
    <h3 aria-level={2} id="referenced-by-title">Referenced by</h3>
    <ul className="records">{items.map((item) => <li key={`${item.issueId}:${item.commentId ?? ""}`}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: item.key }); }}><code>{item.key}</code> {item.title}</button>
      <span className="muted"> · {item.statusName ?? item.status} · {item.source === "comment" ? "in a comment" : "in the description"}</span>
    </li>)}</ul>
    {sources.error && <Alert>{message(sources.error)}</Alert>}
    <LoadMore query={sources} rows="[aria-labelledby=referenced-by-title] .records .link" />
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

/** " (Task)" after the key in the breadcrumb: the issue's type. */
function CrumbType({ issue }: { issue: Issue }) {
  const name = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type)?.type.settings.name;
  return name ? <span className="crumb-type"> ({name})</span> : null;
}

/** The parent issue, loaded once for the breadcrumb and the parent card. */
function useParent(issue: Issue) {
  const { workspace } = useScope();
  const key = useKey();
  const parentId = issue.parentId ?? "";
  return useQuery({
    queryKey: key("issue", parentId), enabled: Boolean(issue.parentId),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: parentId } }, signal })),
  });
}

/** The parent's key in the breadcrumb ("Project › PARENT / KEY"), a link to it. */
function ParentCrumb({ issue }: { issue: Issue }) {
  const route = useRoute();
  const parent = useParent(issue);
  if (!issue.parentId) return null;
  // Until the parent's key is known the path stays back (CSS), so the issue's own key does not move when it lands (R03-1).
  return <li className="crumb-parent" data-pending={parent.isPending ? "" : undefined}><a className="parent-chip" href={href({ ...route, issue: parent.data?.key ?? issue.parentId })} data-tooltip={parent.data?.title}
    onClick={(event) => { follow(event, { ...route, issue: parent.data?.key ?? issue.parentId ?? "" }); }}>{parent.data?.key ?? "Parent"}</a></li>;
}

/**
 * The parent card above the title (ADR 0089): one bordered box with the parent (status icon, key, title; a link) and,
 * beside it, the arrows through the parent's children (this issue's siblings) and where this issue is among them.
 */
function ParentCard({ issue }: { issue: Issue }) {
  const arrows = useRef<HTMLDivElement>(null);
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const parentId = issue.parentId ?? "";
  const parent = useParent(issue);
  const types = useProjectTypes(parent.data?.projectId ?? issue.projectId).data;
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
  const status = parent.data && workflowStatus(types, parent.data);
  // Stepping replaces the history entry, so closing still returns to the page the view was opened from.
  const step = (to: (typeof list)[number], direction: "previous" | "next") => {
    stepped = direction;
    navigate({ ...route, issue: to.key }, true);
  };
  return <div className="parent-card" role="group" aria-label="Parent issue">
    <a className="parent-card-issue" data-tooltip="Open parent issue" href={href({ ...route, issue: parent.data?.key ?? parentId })}
      onClick={(event) => { follow(event, { ...route, issue: parent.data?.key ?? parentId }); }}>
      {status && <span className={`row-status status-${status.category}`} data-tooltip={status.name}><StatusIcon category={status.category} /></span>}
      <span className="parent-card-key">{parent.data?.key ?? "Parent"}</span>
      <span className="parent-card-title">{parent.data?.title}</span>
    </a>
    {at >= 0 && list.length > 1 && <div className="siblings" ref={arrows}>
      <button type="button" className="quiet" disabled={!previous} aria-label={previous ? `Previous sibling: ${previous.key}` : "No previous sibling"} data-tooltip={previous ? `Previous: ${previous.key} ${previous.title}` : undefined}
        onClick={() => { if (previous) step(previous, "previous"); }}><ChevronLeft /></button>
      <span><span className="visually-hidden">Sibling </span>{at + 1}<span aria-hidden="true">/</span><span className="visually-hidden"> of </span>{list.length}</span>
      <button type="button" className="quiet" disabled={!next} aria-label={next ? `Next sibling: ${next.key}` : "No next sibling"} data-tooltip={next ? `Next: ${next.key} ${next.title}` : undefined}
        onClick={() => { if (next) step(next, "next"); }}><ChevronRight /></button>
    </div>}
  </div>;
}

/**
 * In place of an issue the reader cannot open. When it was open here before (`last`), the text typed on it and not saved is
 * shown for copying, and someone who may restore it from the trash can do so (P14-004).
 */
function Gone({ reference, last }: { reference: string; last: Pick<Issue, "id" | "projectId"> | undefined }) {
  const { workspace } = useScope();
  const { project } = useProject(last?.projectId);
  const trash = useTrash(project?.capabilities.mutateIssues && !project.archivedAt ? project.id : undefined).data;
  const trashed = trash?.find((item) => item.id === last?.id);
  const restore = useRestore();
  const action = useAction();
  // The issue went away under the reader: focus moves to what replaced it, so a keyboard or a screen reader is not left
  // on the page behind (R03b-29). A link to an issue that was never open here (no `last`) leaves focus alone.
  const box = useRef<HTMLDivElement>(null);
  const was = last?.id;
  useEffect(() => { if (was) box.current?.focus({ preventScroll: true }); }, [was]);
  return <div className="issue-gone" ref={box} tabIndex={-1}>
    {/* What NotAvailable says and offers for a project or a view: nothing failed, so no red box (R08b-4). */}
    <p className="muted" role="status">{trashed ? `${trashed.key} was moved to the trash.` : "This issue is not available. It was moved to the trash or deleted, or you can no longer see it."}</p>
    {trashed && <p><button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
      await restore(trashed, trash?.find((item) => item.id === trashed.parentId));
      focusAfter(() => document.querySelector(".issue-view .title-input"));
    })}>Restore {trashed.key}</button></p>}
    <Alert>{action.error}</Alert>
    <Elsewhere issue={reference} />
    {!trashed && <p><a className="button" href={href({ workspace })} onClick={(event) => { follow(event, { workspace }); }}>All projects</a></p>}
    <UnsentTexts texts={unsentTexts().filter((item) => item.issue !== undefined && item.issue === last?.id)} />
  </div>;
}

/** Whether the editor's chunk has been asked for and has answered, in this tab. */
let editorLoaded = false;

/**
 * Whether the description can be drawn: it is always the editor (ADR 0085), a chunk of its own that the shell warms. An
 * issue that lands before it was drawn with a one-line "Loading editor…" in the description's place and everything under
 * it moved when the editor came (R03-1), so the view waits for both. A chunk that fails counts as here: the description
 * then says so in its own place (chunk.tsx).
 */
function useEditorHere() {
  const [here, setHere] = useState(editorLoaded);
  useEffect(() => {
    if (editorLoaded) return;
    let mounted = true;
    const done = () => { editorLoaded = true; if (mounted) setHere(true); };
    // The same module the description asks for (chunk.tsx), so this is one download, not two.
    void import("./Editor.tsx").then(done, done);
    return () => { mounted = false; };
  }, []);
  return here;
}

/**
 * The issue as a full view over the content area (docs/26, V12-6; ADR 0073, ADR 0086). The header bar holds close,
 * the breadcrumb and icon buttons for actions, copy link and the properties toggle; the title and description edit
 * in place; properties, status first, sit in an aside that stacks under 650px.
 */
export function IssueView({ reference }: { reference: string }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const route = useRoute();
  const action = useAction();
  const issue = useQuery({
    queryKey: key("issue", reference),
    queryFn: async ({ signal }) => isUUID(reference)
      ? data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: reference } }, signal }))
      : data(await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace, issueKey: reference } }, signal })),
  });
  // An issue someone trashed while it was open: its last data is not shown as if it could still be edited, with an
  // alert on every panel; the view says once that it is gone (A09-2).
  const gone = problemCode(issue.error) === "not_found";
  const editorHere = useEditorHere();
  // Drawn once the issue and the editor for its description are both here; until then the view says it is loading.
  const current = gone || !editorHere ? undefined : issue.data;
  // A read that failed with nothing to show; a failed refresh keeps the issue on screen.
  const failed = !gone && issue.error !== null && issue.data === undefined;
  // Which issue it was, and no more of it: its data is dropped with the reader's access (realtime.tsx).
  const [last, setLast] = useState<Pick<Issue, "id" | "projectId">>();
  if (issue.data && (last?.id !== issue.data.id || last.projectId !== issue.data.projectId)) setLast({ id: issue.data.id, projectId: issue.data.projectId });
  const viewers = usePresence(current?.id, user);
  // A copied comment link scrolls to its comment as soon as that is drawn, so it does not wait for the other parts.
  const settled = useSettled(current) || location.hash.startsWith("#comment-");
  // An issue of an archived project still names it and says why it cannot be changed (A03-19).
  const { project } = useProject(current?.projectId);
  const archived = Boolean(project?.archivedAt);
  const editable = !archived && (project?.capabilities.mutateIssues ?? false);
  const [aside, setAside] = usePreference("issue-aside", "shown");
  const menu = useIssueMenu(current, useFollowItems(current, editable));
  const ref = useRef<HTMLElement>(null);
  const save = useSave(current, reference);
  // Focus moves into the view once, so the next Tab starts here and screen readers announce the issue.
  const focused = useRef(false);
  useEffect(() => {
    if (!current || focused.current) return;
    focused.current = true;
    if (!stepped && !ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
  }, [current]);
  // The key it had, if this tab ever read it: an address can name an issue by id, which says nothing to people (P26-012).
  const name = current?.key ?? issue.data?.key ?? (isUUID(reference) ? "Issue" : reference);
  useTitle(current ? `${current.key} ${current.title}` : gone ? "Issue not available" : name);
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
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.querySelector("dialog[open], :popover-open:not(.tooltip, .toast), .menu")) return;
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
      <button type="button" className="quiet icon-button" onClick={close} aria-label="Close issue" data-tooltip="Close (Escape)" aria-keyshortcuts="Escape"><CloseIcon /></button>
      {/* The path is drawn once the issue is known: its key alone, drawn first, moved when the project and parent came (R03-1). */}
      <nav className="crumbs" aria-label="Issue path"><ol>
        {project && <li><a href={href({ workspace, project: project.id })} onClick={(event) => { follow(event, { workspace, project: project.id }); }}>
          <NavIcon name="boards" /><span className="crumb-project" {...cut(project.name)}>{project.name}</span></a></li>}
        {current && <ParentCrumb issue={current} />}
        {(current !== undefined || gone || failed) && <li aria-current="page"><span className="crumb-key">{name}</span>{current && <CrumbType issue={current} />}</li>}
      </ol></nav>
      <span className="issue-tools">
        {menu.trigger}
        {!gone && <>
          <button type="button" className="quiet icon-button" disabled={!current} aria-label="Copy link" data-tooltip="Copy issue URL to clipboard"
            onClick={() => { copy(link, `Copied the link to ${current?.key ?? ""}.`); }}><LinkIcon /></button>
          <button type="button" className="quiet icon-button" aria-label="Properties" data-tooltip={aside === "shown" ? "Hide properties" : "Show properties"} aria-pressed={aside === "shown"}
            aria-controls={current && aside === "shown" ? "issue-aside" : undefined} onClick={() => { setAside(aside === "shown" ? "hidden" : "shown"); }}><AsideIcon /></button>
        </>}
      </span>
      {menu.element}
    </header>
    <h1 id="issue-heading" className="visually-hidden">{current ? `${current.key} ${current.title}` : gone ? "Issue not available" : "Issue"}</h1>
    {gone || failed ? <div className="issue-column">
      {gone ? <Gone reference={reference} last={last} />
        : <LoadFailed what="This issue" error={issue.error} onRetry={() => issue.refetch()} busy={issue.isFetching} />}
    </div> : <div className="issue-body" data-settling={current && !settled ? "" : undefined}>
      <div className="issue-main">
        {/* Loading is drawn inside the issue's own frame, the column and the empty properties panel beside it, so nothing
            changes place when the issue lands (R03-1, ADR 0164 §8). */}
        {!current && <div className="issue-column"><PageLoading>Loading issue…</PageLoading></div>}
        {current && <div className="issue-column">
          {/* The properties stand beside the title but come after the text and its comments in the Tab order (P12-017). */}
          {aside === "shown" && <a className="skip-to-properties" href="#issue-aside" onClick={(event) => { event.preventDefault(); focusOn("issue-aside"); }}>Skip to the properties</a>}
          {viewers.length > 0 && <p className="presence" role="status">Also viewing: {viewers.map((viewer) => viewer.displayName).join(", ")}</p>}
          {/* A viewer sees the issue as text; this says why and what to ask for (A17-3). */}
          {archived && project ? <ReadOnlyNote project={project} /> : project && !editable && <p className="presence">{viewOnly}</p>}
          <ParentCard issue={current} />
          <TitleField key={`title-${current.id}`} issue={current} save={save} editable={editable} />
          <DescriptionField key={`description-${current.id}`} issue={current} save={save} editable={editable} />
          {!settled && <Loading className="issue-settling">Loading issue details…</Loading>}
          <SubIssues issue={current} project={editable ? project : undefined} />
          <Attachments issue={current} can={{ mutate: editable, administer: !archived && (project?.capabilities.administer ?? false) }} />
          <ReferencedBy issue={current} />
          <Assist issue={current} />
          <IssueAgentRuns issue={current} />
          <GitLinks issue={current} />
          <PluginLinks issue={current} />
          <Activity issue={current} can={{ comment: !archived && (project?.capabilities.comment ?? false), administer: !archived && (project?.capabilities.administer ?? false), attach: editable }} />
          <Alert>{action.error}</Alert>
        </div>}
      </div>
      {aside === "shown" && (current
        ? <PropertiesAside key={current.id} issue={current} save={save} editable={editable} projectName={project ? `${project.name}${archived ? " (archived)" : ""}` : "—"} />
        : <div className="issue-aside" />)}
    </div>}
  </section>;
}
