import { Activity } from "./Activity.tsx";
import { IssueAgentRuns } from "./AgentRuns.tsx";
import { Assist } from "./Assist.tsx";
import { GitLinks } from "./GitLinks.tsx";
import { SubIssues } from "./SubIssues.tsx";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useLayoutEffect, use, useRef, useState, type RefObject } from "react";
import { formulaFonts } from "./Formula.tsx";
import { Staged } from "./keep.tsx";
import { message, problemCode } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { Attachments } from "./IssueLinks.tsx";
import { backlinksRead, childrenRead, issueRead, knownIssue, pluginLinksRead } from "./issueReads.ts";
import { PartsDrawn, useLate } from "./late.tsx";
import { isUUID, useProject, useProjectTypes, useScope, viewOnly, workflowStatus, type Issue } from "./issues.ts";
import { DescriptionField, PropertiesAside, TitleField } from "./IssueProperties.tsx";
import { useSave } from "./issueSave.ts";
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
import { booting, Loading, PageLoading } from "./loading.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { focusAfter, focusOn } from "./focus.ts";
import { useRestore, useTrash } from "./trash.ts";
import { UnsentTexts } from "./UnsentTexts.tsx";
import { unsentTexts } from "./unsaved.ts";
import { cut } from "./tooltip.ts";
import { LoadMore, remaining } from "./LoadMore.tsx";
import { NextStep, useCompleted } from "./Transitions.tsx";
import { Section } from "./ux/Layout.tsx";
import { Notice } from "./ux/Notice.tsx";
import { SkeletonList, SkeletonText } from "./ux/Skeleton.tsx";

/** Links of installed plugins (ADR 0053), built by the server from ids only; opened in a new tab without referrer. */
function PluginLinks({ issue }: { issue: Issue }) {
  const links = useQuery(pluginLinksRead(useScope(), issue.id));
  // Only https links are rendered, whatever the server sends.
  const safe = (links.data ?? []).filter((link) => { try { return new URL(link.url).protocol === "https:"; } catch { return false; } });
  const late = useLate("plugin links", links, safe.length === 0);
  if (late) return late;
  if (safe.length === 0) return links.error ? <LoadFailed inline what="The plugin links" error={links.error} busy={links.isFetching} onRetry={() => links.refetch()} /> : null;
  // One compact list, no rule under each link: a short list of links reads as one group (Laws of UX: common region, Occam).
  return <Section level={2} title="Plugin links" className="plugin-links">
    <ul className="plugin-link-list">{safe.map((link) => <li key={`${link.installId}:${link.url}`}>
      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}<span className="visually-hidden"> (opens in a new tab)</span></a>
      <span className="muted"> · {link.pluginName}</span>
    </li>)}</ul>
  </Section>;
}

/** Readable issues whose description or comments reference this one (ADR 0060), newest first. */
function ReferencedBy({ issue }: { issue: Issue }) {
  const route = useRoute();
  const sources = useInfiniteQuery(backlinksRead(useScope(), issue.id));
  const items = sources.data?.pages.flatMap((page) => page.items) ?? [];
  const late = useLate("references", sources, items.length === 0);
  if (late) return late;
  if (items.length === 0) return sources.error ? <LoadFailed inline what="The references" error={sources.error} busy={sources.isFetching} onRetry={() => sources.refetch()} /> : null;
  return <Section level={2} title="Referenced by" id="referenced-by">
    <ul className="records">{items.map((item) => <li key={`${item.issueId}:${item.commentId ?? ""}`}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: item.key }); }}><code>{item.key}</code> {item.title}</button>
      <span className="muted"> · {item.statusName ?? item.status} · {item.source === "comment" ? "in a comment" : "in the description"}</span>
    </li>)}</ul>
    {sources.error && <Alert>{message(sources.error)}</Alert>}
    {/* "Show n more" with the server's total of readable references (ADR 0210). */}
    <LoadMore query={sources} rows="#referenced-by .records .link" left={remaining(sources.data?.pages[0]?.total, items.length, 50)} />
  </Section>;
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

/** The sibling the user stepped to and by which arrow: its view puts focus back on that arrow. Said of that issue only, so a step that was called off says nothing of the next one opened. */
let stepped: { to: string; by: "previous" | "next" } | undefined;

/** " (Task)" after the key in the breadcrumb: the issue's type. */
function CrumbType({ issue }: { issue: Issue }) {
  const name = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type)?.type.settings.name;
  return name ? <span className="crumb-type"> ({name})</span> : null;
}

/** The parent issue, loaded once for the breadcrumb and the parent card. */
function useParent(issue: Issue) {
  return useQuery({ ...issueRead(useScope(), issue.parentId ?? ""), enabled: Boolean(issue.parentId) });
}

/** The parent's key in the breadcrumb ("Project › PARENT / KEY"), a link to it. `first`: the issue was drawn with this parent. */
function ParentCrumb({ issue, first }: { issue: Issue; first: boolean }) {
  const route = useRoute();
  const parent = useParent(issue);
  // A parent that was not known when the issue was drawn stays "Parent" here, so that the issue's own key does not move (R03-1).
  const [unnamed] = useState(first && parent.isPending);
  if (!issue.parentId) return null;
  return <li className="crumb-parent"><a className="parent-chip" href={href({ ...route, issue: parent.data?.key ?? issue.parentId })} data-tooltip={parent.data?.title}
    onClick={(event) => { follow(event, { ...route, issue: parent.data?.key ?? issue.parentId ?? "" }); }}>{unnamed ? "Parent" : parent.data?.key ?? "Parent"}</a></li>;
}

/**
 * The parent card above the title (ADR 0089): one bordered box with the parent (status icon, key, title; a link) and,
 * beside it, the arrows through the parent's children (this issue's siblings) and where this issue is among them.
 */
function ParentCard({ issue }: { issue: Issue }) {
  const arrows = useRef<HTMLDivElement>(null);
  const route = useRoute();
  const drawn = use(PartsDrawn);
  const parentId = issue.parentId ?? "";
  const parent = useParent(issue);
  const types = useProjectTypes(parent.data?.projectId ?? issue.projectId).data;
  const siblings = useQuery({ ...childrenRead(useScope(), parentId), enabled: Boolean(issue.parentId) });
  useEffect(() => {
    if (stepped?.to !== issue.key || !siblings.data || !drawn) return;
    const buttons = [...(arrows.current?.querySelectorAll("button") ?? [])];
    const wanted = stepped.by === "previous" ? buttons[0] : buttons[1];
    (wanted && !wanted.disabled ? wanted : buttons.find((button) => !button.disabled))?.focus();
    stepped = undefined;
  }, [issue.key, siblings.data, drawn]);
  if (!issue.parentId) return null;
  const list = siblings.data ?? [];
  const at = list.findIndex((item) => item.id === issue.id);
  const previous = list[at - 1];
  const next = list[at + 1];
  const status = parent.data && workflowStatus(types, parent.data);
  // Stepping replaces the history entry, so closing still returns to the page the view was opened from.
  const step = (to: (typeof list)[number], direction: "previous" | "next") => {
    stepped = { to: to.key, by: direction };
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
      <button type="button" className="quiet" disabled={!previous} data-opens={previous?.key} aria-label={previous ? `Previous sibling: ${previous.key}` : "No previous sibling"} data-tooltip={previous ? `Previous: ${previous.key} ${previous.title}` : undefined}
        onClick={() => { if (previous) step(previous, "previous"); }}><ChevronLeft /></button>
      <span><span className="visually-hidden">Sibling </span>{at + 1}<span aria-hidden="true">/</span><span className="visually-hidden"> of </span>{list.length}</span>
      <button type="button" className="quiet" disabled={!next} data-opens={next?.key} aria-label={next ? `Next sibling: ${next.key}` : "No next sibling"} data-tooltip={next ? `Next: ${next.key} ${next.title}` : undefined}
        onClick={() => { if (next) step(next, "next"); }}><ChevronRight /></button>
    </div>}
  </div>;
}

/**
 * In place of an issue the reader cannot open. When it was open here before (`last`), the text typed on it and not saved is
 * shown for copying, and someone who may restore it from the trash can do so (P14-004).
 */
function Gone({ reference, last, opened }: { reference: string; last: Pick<Issue, "id" | "projectId"> | undefined; opened: boolean }) {
  const { workspace } = useScope();
  const { project } = useProject(last?.projectId);
  const trash = useTrash(project?.capabilities.mutateIssues && !project.archivedAt ? project.id : undefined).data;
  const trashed = trash?.find((item) => item.id === last?.id);
  const restore = useRestore();
  const action = useAction();
  // The issue went away under the reader: focus moves to what replaced it, so a keyboard or a screen reader is not left
  // on the page behind (R03b-29). A link to an issue that was never open here leaves focus alone.
  const box = useRef<HTMLDivElement>(null);
  const was = opened ? last?.id : undefined;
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

/**
 * The calm end of finishing an issue here (Laws of UX: peak-end rule, flow): what happened and the one next step, the parent
 * when there is one, else back to the page the issue was opened from. It goes when dismissed or when the issue leaves done.
 */
function Completed({ issue }: { issue: Issue }) {
  const route = useRoute();
  const { done, dismiss } = useCompleted(issue.id);
  const parent = useParent(issue);
  const status = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  if (!done || status?.category !== "done") return null;
  const up = parent.data ? { ...route, issue: parent.data.key } : undefined;
  return <Notice tone="success" className="issue-completed" title={`${issue.key} is done`} onDismiss={dismiss}
    action={up && parent.data ? <a className="button secondary" href={href(up)} onClick={(event) => { follow(event, up); }}>Open parent {parent.data.key}</a>
      : <button type="button" className="secondary" onClick={() => { closeIssue(route); }}>Back to the list</button>}>
    <p>It is in {status.name} now. To take it back, use Undo in the message or pick its earlier status.</p>
  </Notice>;
}

/**
 * The issue's shape while it loads (Laws of UX: Doherty threshold, aesthetic-usability): a title, a few lines of text and a
 * list where they will stand, and rows in the properties panel, so nothing jumps when the issue lands. Hidden for its first
 * moment, so a quick answer never flashes it; one status for assistive technology.
 */
const IssueSkeleton = () => <div className="issue-skeleton">
  <div className="issue-skeleton-column">
    <span className="skeleton-line issue-skeleton-title" aria-hidden="true" />
    {/* The status is said after the same delay as the shapes appear, so a quick answer says nothing (BUG-11). */}
    <Loading className="visually-hidden">Loading issue…</Loading>
    <SkeletonText lines={4} />
    <SkeletonList rows={3} label="" />
  </div>
</div>;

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
 * The issue as a full view over the content area (docs/26, V12-6; ADR 0073, ADR 0086). It is drawn whole or not at all (ADR
 * 0188 §6). While another page is still on screen (not `shown`) it is made, and reads, outside the document: nothing of it is
 * styled with that page, found in it or read out. `onReady` asks for its `place` on screen. Shown before everything it is drawn
 * from has been read, it is its frame with one loader, and before anything else was (`first`) the loader alone, as for a page.
 * The header bar holds close, the breadcrumb and icon buttons for actions, copy link and the properties toggle; the title and
 * description edit in place; properties, status first, sit in an aside that stacks under 650px.
 */
export function IssueView({ reference, place, shown, first, onReady, onDrawn }: {
  reference: string; place: RefObject<HTMLElement | null>; shown: boolean; first: boolean; onReady: () => void;
  /** It is on screen, whole (or why it cannot be shown is). */
  onDrawn: () => void;
}) {
  const scope = useScope();
  const { workspace, user } = scope;
  const client = useQueryClient();
  const route = useRoute();
  const action = useAction();
  // What the page it was opened from knows of the issue stands in until the server answers: its parts are read at once, beside it.
  const [known] = useState(() => knownIssue(client, scope, reference));
  const issue = useQuery({ ...issueRead(scope, reference), ...(known && { placeholderData: known }) });
  // An older copy of it may be here from before: the page it was opened from can know better (REV Y1-C8).
  const newest = issue.data && known && known.version > issue.data.version ? known : issue.data;
  // An issue someone trashed while it was open: its last data is not shown as if it could still be edited, with an
  // alert on every panel; the view says once that it is gone (A09-2).
  const gone = problemCode(issue.error) === "not_found";
  const editorHere = useEditorHere();
  // Its parts are mounted, and so read, once the issue and the editor for its description are both here.
  const current = gone || !editorHere ? undefined : newest;
  // A read that failed with nothing to show; a failed refresh keeps the issue on screen.
  const failed = !gone && issue.error !== null && issue.data === undefined;
  // Which issue it was, and no more of it: its data is dropped with the reader's access (realtime.tsx).
  const [last, setLast] = useState<Pick<Issue, "id" | "projectId">>();
  if (issue.data && (last?.id !== issue.data.id || last.projectId !== issue.data.projectId)) setLast({ id: issue.data.id, projectId: issue.data.projectId });
  const viewers = usePresence(current?.id, user);
  const [host] = useState(() => document.createElement("div"));
  const settled = useSettled(current, () => formulaFonts(host));
  /** Everything is here: all of it is drawn in this frame. */
  const complete = current !== undefined && settled;
  const drawn = shown && complete;
  const [firstDrawn, setFirstDrawn] = useState<{ parentId: string | undefined }>();
  if (complete && !firstDrawn) setFirstDrawn({ parentId: current.parentId });
  /** Another page was on screen while this one began to load: the wait has run for as long as that page was held. */
  const [held] = useState(!shown);
  const ready = useEffectEvent(onReady);
  const answered = complete || gone || failed;
  // Before the paint, so that the page it takes over from goes in the same frame.
  useLayoutEffect(() => { if (!shown && answered) ready(); }, [shown, answered]);
  const stands = useEffectEvent(onDrawn);
  useLayoutEffect(() => { if (shown && answered) stands(); }, [shown, answered]);
  // A copied comment link: its comment was drawn while nothing had its place yet.
  useLayoutEffect(() => { if (drawn && location.hash.startsWith("#comment-")) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "center" }); }, [drawn]);
  // An issue of an archived project still names it and says why it cannot be changed (A03-19).
  const { project } = useProject(current?.projectId);
  const archived = Boolean(project?.archivedAt);
  const editable = !archived && (project?.capabilities.mutateIssues ?? false);
  const [aside, setAside] = usePreference("issue-aside", "shown");
  const menu = useIssueMenu(current, useFollowItems(current, editable));
  const ref = useRef<HTMLElement>(null);
  const save = useSave(current, reference);
  // Once the title has scrolled out of the column, the header bar names the issue (Laws of UX: working memory): its key and
  // title stay in view however far down the activity is read.
  const [away, setAway] = useState(false);
  useEffect(() => {
    const title = ref.current?.querySelector(".title-input");
    const column = ref.current?.querySelector(".issue-main");
    if (!drawn || !title) return;
    const seen = new IntersectionObserver(([entry]) => { setAway(entry ? !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) : false); },
      { root: column && getComputedStyle(column).overflowY !== "visible" ? column : null, threshold: 0 });
    seen.observe(title);
    return () => { seen.disconnect(); };
  }, [drawn]);
  // Focus moves into the view once, so the next Tab starts here and screen readers announce the issue.
  const focused = useRef(false);
  useEffect(() => {
    if (!drawn || focused.current) return;
    focused.current = true;
    if (stepped?.to !== reference && !ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
  }, [drawn, reference]);
  // The key it had, if this tab ever read it: an address can name an issue by id, which says nothing to people (P26-012).
  const name = current?.key ?? issue.data?.key ?? (isUUID(reference) ? "Issue" : reference);
  // The page still on screen names the tab until this one takes its place.
  useTitle(!shown ? undefined : complete ? `${current.key} ${current.title}` : gone ? "Issue not available" : name);
  const link = current ? new URL(href({ workspace, issue: current.key }), location.origin).href : "";
  // Closing once: a second × or a repeated Escape before the history moves must not go back twice.
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    closeIssue(route);
  };
  // Escape closes the view unless something inside it (a field with edits, menu, popover or dialog) is using the key. From the
  // frame it is shown in: until then the page it took over from listened (`useKept`).
  useLayoutEffect(() => {
    if (!shown) return;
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
  }, [route, shown]);

  const framed = shown && (answered || !first);
  return <>{shown && !framed && <PageLoading>{booting}</PageLoading>}<Staged host={host} place={place} shown={framed}><PartsDrawn value={drawn}><section ref={ref} className="issue-view" tabIndex={-1} aria-labelledby="issue-heading" data-aside={aside} data-title-away={away ? "" : undefined}>
    <header className="issue-head" {...menu.contextProps}>
      <button type="button" className="quiet icon-button" onClick={close} aria-label="Close issue" data-tooltip="Close (Escape)" aria-keyshortcuts="Escape"><CloseIcon /></button>
      {/* The path is drawn once the issue is known: its key alone, drawn first, moved when the project and parent came (R03-1). */}
      <nav className="crumbs" aria-label="Issue path"><ol>
        {complete && project && <li><a href={href({ workspace, project: project.id })} onClick={(event) => { follow(event, { workspace, project: project.id }); }}>
          <NavIcon name="boards" /><span className="crumb-project" {...cut(project.name)}>{project.name}</span></a></li>}
        {complete && <ParentCrumb key={current.parentId} issue={current} first={firstDrawn?.parentId === current.parentId} />}
        {answered && <li aria-current="page"><span className="crumb-key">{name}</span>{complete && <CrumbType issue={current} />}</li>}
      </ol>
      {/* Shown once the title is out of view, beside the path but not a part of it; the heading already names the issue to
          assistive technology. */}
      {complete && <span className="crumb-title" aria-hidden="true" {...cut(current.title)}>{current.title}</span>}</nav>
      <span className="issue-tools">
        {menu.trigger}
        {!gone && <>
          <button type="button" className="quiet icon-button copy-link" disabled={!complete} aria-label="Copy link" data-tooltip="Copy issue URL to clipboard"
            onClick={() => { copy(link, `Copied the link to ${current?.key ?? ""}.`); }}><LinkIcon /></button>
          <button type="button" className="quiet icon-button" aria-label="Properties" data-tooltip={aside === "shown" ? "Hide properties" : "Show properties"} aria-pressed={aside === "shown"}
            aria-controls={current && aside === "shown" ? "issue-aside" : undefined} onClick={() => { setAside(aside === "shown" ? "hidden" : "shown"); }}><AsideIcon /></button>
          {/* The view's one primary action, last in the bar (Von Restorff, serial position): the recommended next status. */}
          {complete && editable && <NextStep issue={current} />}
        </>}
      </span>
      {menu.element}
    </header>
    <h1 id="issue-heading" className="visually-hidden">{complete ? `${current.key} ${current.title}` : gone ? "Issue not available" : "Issue"}</h1>
    {gone || failed ? <div className="issue-column">
      {gone ? shown && <Gone reference={reference} last={last} opened={firstDrawn !== undefined} />
        : <LoadFailed what="This issue" error={issue.error} onRetry={() => issue.refetch()} busy={issue.isFetching} />}
    </div> : <div className="issue-body" data-settling={complete ? undefined : ""}>
      {/* The one loader stands in the issue's own frame, the empty properties panel beside it (R03-1); what is laid out under it
          meanwhile is not visible (CSS). */}
      {shown && !complete && (held ? <PageLoading held>Loading issue…</PageLoading> : <IssueSkeleton />)}
      <div className="issue-main">
        {current && <div className="issue-column">
          {/* The properties stand beside the title but come after the text and its comments in the Tab order (P12-017). */}
          {aside === "shown" && <a className="skip-to-properties" href="#issue-aside" onClick={(event) => { event.preventDefault(); focusOn("issue-aside"); }}>Skip to the properties</a>}
          {viewers.length > 0 && <p className="presence" role="status">Also viewing: {viewers.map((viewer) => viewer.displayName).join(", ")}</p>}
          {/* A viewer sees the issue as text; this says why and what to ask for (A17-3). */}
          {archived && project ? <ReadOnlyNote project={project} /> : project && !editable && <p className="presence">{viewOnly}</p>}
          <ParentCard issue={current} />
          <TitleField key={`title-${current.id}`} issue={current} save={save} editable={editable} />
          <Completed issue={current} />
          <DescriptionField key={`description-${current.id}`} issue={current} save={save} editable={editable} />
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
        : <div className="issue-aside">{shown && !held && <div className="issue-skeleton-aside" aria-hidden="true"><SkeletonList rows={6} label="" /></div>}</div>)}
    </div>}
  </section></PartsDrawn></Staged></>;
}
