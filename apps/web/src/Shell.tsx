import { CreateWorkspace } from "./Workspaces.tsx";
import { ProjectsHome } from "./ProjectsHome.tsx";
import type { components } from "@schoty/sdk";
import { QueryClient, QueryClientProvider, queryOptions, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { memo, Suspense, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { AuthFrame, type Me } from "./Auth.tsx";
import { leaveSession } from "./session.ts";
import { hasUnsaved, unsentTexts } from "./unsaved.ts";
import { UnsentTexts } from "./UnsentTexts.tsx";
import { ask } from "./confirm.tsx";
import { Board } from "./Board.tsx";
import { EpicPage, Epics, ProjectBoard } from "./ProjectViews.tsx";
import { IssueView } from "./IssueDetail.tsx";
import { Announcer } from "./announce.tsx";
import { ProjectIssues } from "./IssueList.tsx";
import { ProjectMenu, ViewHead } from "./ProjectHeader.tsx";
import { Labels, WorkspaceIssues } from "./WorkspaceIssues.tsx";
import { Menu, useMenuButton } from "./IssueMenu.tsx";
import { Milestones } from "./Milestones.tsx";
import { NavIcon } from "@schoty/design-tokens";
import { Approvals } from "./AgentRuns.tsx";
import { useApprovalCount } from "./agents.ts";
import { Home, Inbox, useUnread } from "./Personal.tsx";
import { ViewList } from "./ViewList.tsx";
import { commandsKey, focusSearchField, SearchBox, SearchResults } from "./Search.tsx";
import { ExportCsv } from "./CsvImport.tsx";
import { RealtimeProvider, StreamIndicator, trackFetchStarts, useStreamStatus } from "./realtime.tsx";
import { CommandPalette, usePaletteShortcut } from "./CommandPalette.tsx";
import { CreateIssue, useNewIssueAhead } from "./CreateIssue.tsx";
import { ariaKeys, ShortcutList, showShortcutList, tipKeys, useShortcutListRequest, useShortcuts, type ShortcutAction } from "./shortcuts.tsx";
import { Breadcrumbs } from "./ux/Breadcrumbs.tsx";
import { Marker } from "./ux/Marker.tsx";
import { Notice as InlineNotice } from "./ux/Notice.tsx";
import { Steps } from "./ux/Progress.tsx";
import { ErrorState } from "./ux/Result.tsx";
import { fill, recentIds, withRecent } from "./ux/remember.ts";
import { FirstRun, firstRunSteps } from "./NoProjects.tsx";
import { Resizer } from "./Resizer.tsx";
import { DRAWER_QUERY } from "./drawer.ts";
import { applyTheme, readPreference, usePreference, writePreference, type Theme } from "./prefs.ts";
import { APIError, api, check, data, pages, safeNext } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { TwoFactorRequired } from "./TwoFactor.tsx";
import { ScopeContext, isWorkspaceAdmin, projectOfView, useKey, useProject, useScope, useViews, viewsQuery, type Issue, type Project, type SavedView, type Scope } from "./issues.ts";
import { entry, href, isAhead, navigate, PageRoute, pageOf, uncovered, useAhead, useRoute, type Route, follow } from "./route.ts";
import { useHeldRoute, useWarmIssues } from "./opening.ts";
import { ISSUE_FRESH_MS } from "./issueReads.ts";
import { MenuIcon } from "./icons/navigator.tsx";
import "./css/navigator.css";
import { focusAfter, focusLost, focusOn, pageHeading } from "./focus.ts";
import { initials } from "./initials.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { booting, PageLoading } from "./loading.tsx";
import { LazyEditor, lazyComponent } from "./chunk.tsx";
import { PageLayer, type Code } from "./PageLayer.tsx";
import { Elsewhere, NotAvailable } from "./NotAvailable.tsx";
import { useTitle } from "./title.ts";
import { keepFailures, keepLeaving } from "./retry.ts";
import { cut, tip } from "./tooltip.ts";

// Pages away from the board and lists load when first opened, so the first page downloads less (ADR 0164).
const Agents = lazyComponent(() => import("./AgentDashboard.tsx").then((m) => m.Agents));
const Calendar = lazyComponent(() => import("./Schedule.tsx").then((m) => m.Calendar));
const Timeline = lazyComponent(() => import("./Schedule.tsx").then((m) => m.Timeline));
const Dashboards = lazyComponent(() => import("./Dashboards.tsx").then((m) => m.Dashboards));
const Settings = lazyComponent(() => import("./admin/Settings.tsx").then((m) => m.Settings));

/** The page a route opens that has code of its own. */
const codeOf = (route: Route): Code | undefined => route.settings ? Settings : route.page === "dashboards" ? Dashboards : route.page === "agents" ? Agents
  : route.view && route.as === "calendar" ? Calendar : route.view && route.as === "timeline" ? Timeline : undefined;

/** Fetches the code of the other pages once a page is on screen and the browser has nothing to do, so that opening one waits only for its data (Y2-13). */
function usePreloads(on: boolean) {
  useEffect(() => {
    if (!on || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return undefined;
    let next: ReturnType<typeof setTimeout>;
    const left = [LazyEditor, Settings, Dashboards, Agents, Calendar];
    // One after another, so that what the person opens meanwhile does not wait behind them.
    // Without a connection the rest would fail too: they are then fetched when they are opened.
    const load = () => { const page = left.shift(); if (page) void page.preload().then((here) => { if (here) next = setTimeout(load, 100); }); };
    next = setTimeout(load, 500);
    return () => { clearTimeout(next); };
  }, [on]);
}

type Workspace = components["schemas"]["Workspace"];
type Notice = components["schemas"]["UpgradeNotice"];

type NavIconName = Parameters<typeof NavIcon>[0]["name"];

/**
 * A navigator row (ADR 0086): a 16px icon and a 14px label. A count is read as part of the link's name (NavCount). A row with a
 * keyboard shortcut shows it in its tooltip (paradox of the active user). The code of a page that loads on first use is fetched
 * when the pointer or focus comes to its row, so the click waits only for its data (Doherty threshold).
 */
function Link({ to, current, icon, label, keys, children }: {
  to: Route; current: boolean; icon: NavIconName; label: string; keys?: string | undefined; children?: ReactNode;
}) {
  const warm = () => { void codeOf(to)?.preload(); };
  return <a className="nav-row" href={href(to)} aria-current={current ? "page" : undefined} {...(keys ? tip(label, keys) : {})}
    onPointerEnter={warm} onFocus={warm} onClick={(event) => { follow(event, to); }}><NavIcon name={icon} /><span className="nav-label" data-cut={keys ? undefined : label}>{label}</span>{children}</a>;
}

/** A labelled group of navigator rows (Miller's law, chunking): a small caption, then at most seven rows. */
function NavGroup({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div role="group" aria-labelledby={id} className="nav-group"><div id={id} className="nav-group-label">{label}</div>{children}</div>;
}

/** Pages under More are rarely used: they are folded (Hick's law, Pareto principle), except while one of them is on screen. */
const morePages = new Set<Route["page"]>(["dashboards", "labels"]);

/**
 * The fold for the rarely used pages (Hick's law): closed until opened, then as the person left it on this device. It opens by
 * itself when one of its pages is on screen, so the current page is always marked in the navigator (working memory).
 */
function NavMore({ here, children }: { here: boolean; children: ReactNode }) {
  const [stored, setStored] = usePreference("nav-more", "closed");
  const [was, setWas] = useState(false);
  if (here !== was) {
    setWas(here);
    if (here && stored !== "open") setStored("open");
  }
  const open = stored === "open";
  return <>
    <button type="button" className="nav-row nav-more" aria-expanded={open} aria-controls="nav-more-rows" onClick={() => { setStored(open ? "closed" : "open"); }}>
      <NavIcon name="expand" /><span className="nav-label">More<span className="visually-hidden"> pages</span></span></button>
    {open && <div id="nav-more-rows" className="nav-more-rows">{children}</div>}
  </>;
}

/**
 * New issue, the shell's create button (Von Restorff effect): tinted, not filled, so the one filled button on screen stays the
 * view's own primary; in the navigator's top corner, and at the top bar's end
 * when the navigator is hidden (Fitts's law). An unsent draft is marked on it, and the button opens with it (Zeigarnik effect).
 * Its name stays "New issue"; the mark is a picture of what the description says.
 */
function NewIssueButton({ className, draft, ahead, onClick }: { className: string; draft: boolean; ahead: () => void; onClick: () => void }) {
  const described = useId();
  return <button type="button" className={className} aria-keyshortcuts={ariaKeys("new-issue")} aria-describedby={draft ? described : undefined}
    data-draft={draft || undefined} {...tip(draft ? "New issue: your draft is kept" : "New issue", tipKeys("new-issue"))} onPointerEnter={ahead} onFocus={ahead} onClick={onClick}>
    <NavIcon name="plus" /><span className="new-issue-label">New issue</span>
    {draft && <span className="new-issue-draft" aria-hidden="true"><Marker>Draft</Marker></span>}
    {draft && <span id={described} hidden>Your unsent draft is kept and opens with it.</span>}
  </button>;
}

/** A row's count pill (ADR 0168): seen as the number, read as "3 unread" after the label. An aria-label on the link would not match its text. */
const NavCount = ({ count, more = false, what }: { count: number; more?: boolean; what: string }) => count > 0 && <>
  <span className="visually-hidden"> {count}{more && "+"} {what}</span><span className="nav-count" aria-hidden="true">{count}{more && "+"}</span></>;

/** The workspace select in the top bar, shown when no navigator is (no workspace open, or two-step verification refused). */
function WorkspaceSwitcher({ workspaces, current }: { workspaces: Workspace[]; current: Workspace | undefined }) {
  return <label className="switcher"><span>Workspace</span>
    <select value={current?.id ?? ""} onChange={(event) => { navigate({ workspace: event.target.value }); }}>
      {!current && <option value="" disabled>Choose a workspace</option>}
      {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
  </label>;
}

/** An address that names a workspace the reader cannot open: NotAvailable's shape (which needs a workspace), and the ones they can (R01-9). */
function WorkspaceNotAvailable({ workspaces }: { workspaces: Workspace[] }) {
  const link = (item: Workspace, label: string, className?: string) =>
    <a className={className} href={href({ workspace: item.id })} onClick={(event) => { follow(event, { workspace: item.id }); }}>{label}</a>;
  const [only, more] = workspaces;
  return <div className="not-available">
    <h1>Workspace not available</h1>
    <p className="muted" role="status">This workspace is not available. It was deleted, or you are not a member of it.</p>
    {only && !more ? <p>{link(only, `Open ${only.name}`, "button")}</p> : <>
      <p>Your workspaces:</p>
      <ul>{workspaces.map((item) => <li key={item.id}>{link(item, item.name)}</li>)}</ul>
    </>}
  </div>;
}

/** The workspace at the top of the navigator (ADR 0168): its initials and name, opening the workspaces as a menu. */
function WorkspaceBadge({ workspaces, current }: { workspaces: Workspace[]; current: Workspace }) {
  const menu = useMenuButton();
  return <>
    <button {...menu.props} className="workspace-badge" title={current.name}>
      <span className="workspace-tile" aria-hidden="true">{initials(current.name)}</span>
      <span className="workspace-name"><span className="visually-hidden">Workspace: </span>{current.name}</span><NavIcon name="expand" /></button>
    {menu.at && <Menu label="Workspaces" at={menu.at} trigger={menu.button} onClose={menu.close} className="workspace-menu">
      {workspaces.map((item) => <button key={item.id} type="button" role="menuitemradio" tabIndex={-1} aria-checked={item.id === current.id}
        onClick={() => { menu.close(true); if (item.id !== current.id) navigate({ workspace: item.id }); }}>{item.name}</button>)}
      <hr />
      {/* Any active person can create a workspace (ADR 0081); the form is on the Account page (A03-6). */}
      <a role="menuitem" tabIndex={-1} href={"/account?" + new URLSearchParams({ next: location.pathname + location.search }).toString() + "#new-workspace"}>Create workspace…</a>
    </Menu>}
  </>;
}

const themes = [["system", "Match system"], ["light", "Light"], ["dark", "Dark"]] as const;

/**
 * The account menu on the person's initials (ADR 0084): Account page, Theme, Commands, Instance administration for those who
 * have it (R08-15) and Sign out. It sits at the bottom of the
 * navigator (ADR 0168), and in the top bar on narrow screens, with the navigator hidden, and where there is no navigator.
 */
function AccountMenu({ user, theme, setTheme, openPalette, signOut, busy, beside }: {
  user: Me; theme: string; setTheme: (theme: Theme) => void; openPalette: (() => void) | undefined; signOut: () => void; busy: boolean; beside: boolean;
}) {
  const menu = useMenuButton(beside);
  return <>
    <button {...menu.props} className="quiet account-button" {...tip(user.email)}>
      <span className="visually-hidden">Account: </span><span className="avatar" aria-hidden="true">{initials(user.displayName)}</span><span className="account-name">{user.displayName}</span>
    </button>
    {menu.at && <Menu label={`Account: ${user.displayName}`} at={menu.at} trigger={menu.button} onClose={menu.close}>
      <a role="menuitem" tabIndex={-1} href="/account">Account and security</a>
      <div role="group" aria-label="Theme">
        <div className="menu-heading" aria-hidden="true">Theme</div>
        {themes.map(([value, label]) => <button key={value} type="button" role="menuitemradio" tabIndex={-1} aria-checked={theme === value}
          onClick={() => { setTheme(value); menu.close(true); }}>{label}</button>)}
      </div>
      {openPalette && <button type="button" role="menuitem" tabIndex={-1} aria-keyshortcuts="Control+K Meta+K" onClick={() => { menu.close(true); openPalette(); }}>
        Commands <kbd>{commandsKey}</kbd></button>}
      {/* Where people look for help (Jakob's law, paradox of the active user): the full list of keys, also on "?". */}
      {openPalette && <button type="button" role="menuitem" tabIndex={-1} aria-keyshortcuts="?" onClick={() => { menu.close(true); showShortcutList(); }}>
        Keyboard shortcuts <kbd>?</kbd></button>}
      {user.isInstanceAdmin && <a role="menuitem" tabIndex={-1} href="/admin">Instance administration</a>}
      <button type="button" role="menuitem" tabIndex={-1} disabled={busy} onClick={() => { menu.close(false); signOut(); }}>Sign out</button>
    </Menu>}
  </>;
}

/** The projects whose pages are unfolded in the sidebar, for this tab. */
const openProjects = new Set<string>();

/**
 * A project in the navigator (ADR 0086): a header that collapses its pages, Board, Issues, Epics and Milestones, then its
 * saved views (V21-9). It opens by itself when the user enters the project or one of its views and otherwise stays as the
 * user left it.
 */
function ProjectLink({ project, views }: { project: Project; views: SavedView[] }) {
  const { workspace } = useScope();
  const route = useRoute();
  const here = route.project === project.id && !route.view && !route.q && !route.page && !route.settings;
  const inView = views.some((view) => view.id === route.view);
  // Remembered for the tab, so a page that draws the sidebar anew (Settings) does not fold the project (A17-14 h).
  if (here || inView) openProjects.add(project.id);
  const [open, setOpenState] = useState(openProjects.has(project.id));
  const setOpen = (value: boolean) => {
    if (value) openProjects.add(project.id); else openProjects.delete(project.id);
    setOpenState(value);
  };
  const [wasHere, setWasHere] = useState(here || inView);
  if ((here || inView) !== wasHere) {
    setWasHere(here || inView);
    if (here || inView) setOpen(true);
  }
  const base = { workspace, project: project.id };
  const pages = [
    { label: "Board", icon: "boards", to: base, current: here && (!route.tab || route.tab === "board") && !route.trash && !route.csv },
    { label: "Issues", icon: "issues", to: { ...base, tab: "issues" }, current: here && !route.trash && (route.tab === "issues" || Boolean(route.csv)) },
    { label: "Epics", icon: "epics", to: { ...base, tab: "epics" }, current: here && route.tab === "epics" },
    { label: "Milestones", icon: "milestones", to: { ...base, tab: "milestones" }, current: here && route.tab === "milestones" },
  ] as const;
  return <div className="nav-project" data-current={here || inView}>
    <div className="nav-project-row">
      <button type="button" className="nav-project-head" aria-expanded={open} aria-controls={`pages-${project.id}`} onClick={() => { setOpen(!open); }}>
        <span className="nav-pill"><span className="project-tile" aria-hidden="true">{project.key.slice(0, 1)}</span>
          <span className="visually-hidden">Pages of </span><span className="nav-project-name" {...cut(project.name)}>{project.name}</span></span>
      </button>
      <ProjectMenu project={project} />
    </div>
    {open && <ul className="project-pages" id={`pages-${project.id}`}>{pages.map((page) => <li key={page.label}>
      <Link to={page.to} current={page.current} icon={page.icon} label={page.label}><span className="visually-hidden"> of {project.name}</span></Link>
    </li>)}
    {views.map((view) => <li key={view.id}>
      <Link to={{ workspace, view: view.id }} current={route.view === view.id} icon={view.display.layout === "list" ? "issues" : "boards"} label={view.name}>
        <span className="visually-hidden"> in {project.name}</span></Link>
    </li>)}</ul>}
  </div>;
}

/** The caret of the split New issue button: the other things a workspace admin can create here (New project). */
function CreateMenu({ to }: { to: Route }) {
  const menu = useMenuButton();
  return <>
    <button {...menu.props} className="tinted new-issue-more" aria-label="More create actions" {...tip("More create actions")}><NavIcon name="expand" /></button>
    {menu.at && <Menu label="More create actions" at={menu.at} trigger={menu.button} onClose={menu.close}>
      <a role="menuitem" tabIndex={-1} href={href(to)} onClick={(event) => { event.preventDefault(); menu.close(true); navigate(to); }}>New project</a>
    </Menu>}
  </>;
}

/** The order projects are listed in, here and as the landing page's other projects: by name, not by age. */
const byName = (projects: Project[]) => [...projects].sort((a, b) => a.name.localeCompare(b.name));

/** "2.1.0-dev+8ea03274" as "2.1.0-dev · 8ea0327"; a version without a build commit stays as it is. */
const shortVersion = (version: string) => { const [release, build] = version.split("+"); return build ? `${release ?? ""} · ${build.slice(0, 7)}` : version; };

/**
 * Whether Your projects starts unfolded. In the phone menu it starts folded, except on a project's page: unfolded, a dozen
 * projects put the rest of the menu a screen away, and All projects lists them (P02-022).
 */
const projectsStartOpen = (route: Route) => !matchMedia("(max-width: 650px)").matches || Boolean(route.project);

/** How many projects the navigator lists before the recently opened ones go first (Hick's law): fewer are found at a glance. */
const RECENT_AFTER = 7;
/** The projects opened last on this device in a workspace, newest first. */
const recentProjectsKey = (workspace: string) => `recent:project:${workspace}`;

/**
 * The projects of the navigator in their groups: by name, and with more than RECENT_AFTER of them the three opened last on this
 * device first, under Recent (Hick's law). The order is taken when the navigator is drawn, so a project does not jump to the
 * top under the pointer that opened it.
 */
function useProjectOrder(projects: Project[], workspace: string, filter: string): { recent: Project[]; rest: Project[] } {
  const [opened] = useState(() => recentIds(recentProjectsKey(workspace)));
  // A filter typed in any case and spacing finds a project by its name or its key (choice overload, Postel's law).
  const typed = filter.trim().toLowerCase().replace(/\s+/gu, " ");
  if (typed) return { recent: [], rest: byName(projects).filter((item) => item.name.toLowerCase().includes(typed) || item.key.toLowerCase().startsWith(typed.replace(/[\s-]/gu, ""))) };
  if (projects.length <= RECENT_AFTER) return { recent: [], rest: byName(projects) };
  const recent = opened.flatMap((id) => projects.filter((item) => item.id === id)).slice(0, 3);
  return { recent, rest: byName(projects).filter((item) => !recent.includes(item)) };
}

/**
 * The navigator (ADR 0168), one column, in labelled groups of at most seven rows (Miller's law, chunking), the most used first
 * and last (serial position effect): the workspace (opens the workspaces), the split New issue button (the shell's one filled
 * button), Personal (My work, Inbox and Approvals with what waits for the person, My issues), Workspace (Projects, All issues,
 * Agents, and the rarely used pages under More), then the projects with their pages and saved views, and the other views. At
 * the bottom: Settings, the account menu and the server's version.
 */
function Sidebar({ open, collapsed, badge, account, version, draft, onNewIssue, onDismiss }: {
  open: boolean; collapsed: boolean; badge: ReactNode; account: ReactNode; version: string; onNewIssue: () => void;
  /** An unsent New issue draft is kept on this device. */
  draft: boolean;
  /** Mid-width screens with the drawer open: a click beside it closes it. */
  onDismiss: (() => void) | undefined;
}) {
  const { workspace, role, projects } = useScope();
  const route = useRoute();
  const ahead = useNewIssueAhead();
  const views = useViews();
  const [projectsOpen, setProjectsOpen] = useState(() => projectsStartOpen(route));
  const [filter, setFilter] = useState("");
  const order = useProjectOrder(projects, workspace, filter);
  // A project's default board is its Board page; other views tied to one project are listed under it, the rest under Views.
  const saved = views.data?.filter((item) => !item.projectDefault) ?? [];
  const readable = new Set(projects.map((item) => item.id));
  const owner = (view: SavedView) => { const id = projectOfView(view); return id && readable.has(id) ? id : undefined; };
  const loose = saved.filter((view) => !owner(view));
  const unread = useUnread().data ?? 0;
  const pending = useApprovalCount();
  // Projects are created in Settings → Projects, by workspace admins.
  const admin = isWorkspaceAdmin(role);
  const newProject = admin ? { workspace, settings: "projects" } : undefined;
  const creates = projects.some((item) => item.capabilities.mutateIssues);
  // What the next first load's outline draws at the top (navigatorShape).
  const long = projects.length > RECENT_AFTER;
  useEffect(() => { writePreference("nav-shape", `${creates ? "issue" : ""} ${admin ? "project" : ""} ${long ? "filter" : ""}`.trim() || "none"); }, [creates, admin, long]);
  // The row of the page on screen is in view, also when it is far down a long list of views (P09-018).
  const rows = useRef<HTMLDivElement>(null);
  const here = href(route);
  const listed = views.data !== undefined;
  useEffect(() => {
    const box = rows.current;
    const row = box?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    if (!box || !row || row.height === 0) return;
    const { top, bottom } = box.getBoundingClientRect();
    if (row.top < top || row.bottom > bottom) box.scrollTop += (row.top + row.bottom - top - bottom) / 2;
  }, [here, listed, collapsed]);
  return <aside className="navigator" id="workspace-nav" aria-label="Workspace navigation" data-open={open} data-collapsed={collapsed}>
    <div className="nav-panel" id="nav-panel">
      <div className="nav-head">{badge}</div>
      {creates && <div className="new-issue-split">
        <NewIssueButton className="tinted new-issue" draft={draft} ahead={ahead} onClick={onNewIssue} />
        {newProject && <CreateMenu to={newProject} />}
      </div>}
      <div className="nav-scroll" ref={rows}>
        <nav aria-label="Areas">
          {/* The person's own loop first (Pareto principle): what to do, what came in, what agents wait for, what is theirs. */}
          <NavGroup id="nav-personal" label="Personal">
            <Link to={{ workspace, page: "home" }} current={route.page === "home"} icon="my-work" label="My work" keys={tipKeys("home")} />
            <Link to={{ workspace, page: "inbox" }} current={route.page === "inbox"} icon="inbox" label="Inbox" keys={tipKeys("inbox")}><NavCount count={unread} what="unread" /></Link>
            <Link to={{ workspace, page: "approvals" }} current={route.page === "approvals"} icon="approvals" label="Approvals"><NavCount count={pending.count} more={pending.more} what="pending" /></Link>
            <Link to={{ workspace, page: "my-issues" }} current={route.page === "my-issues"} icon="my-issues" label="My issues" />
          </NavGroup>
          {/* "Projects" is what the page is called (mental model). Dashboards and Labels are used least: under More (Hick's law). */}
          <NavGroup id="nav-workspace" label="Workspace">
            <Link to={{ workspace }} current={!route.project && !route.page && !route.view && !route.settings && !route.q} icon="projects" label="Projects" />
            <Link to={{ workspace, page: "issues" }} current={route.page === "issues"} icon="all-issues" label="All issues" />
            <Link to={{ workspace, page: "agents" }} current={route.page === "agents"} icon="agents" label="Agents" />
            <NavMore here={morePages.has(route.page)}>
              <Link to={{ workspace, page: "dashboards" }} current={route.page === "dashboards"} icon="dashboards" label="Dashboards" />
              <Link to={{ workspace, page: "labels" }} current={route.page === "labels"} icon="labels" label="Labels" />
            </NavMore>
          </NavGroup>
        </nav>
        <nav aria-labelledby="nav-projects">
          <div className="nav-group-head">
            <button type="button" id="nav-projects" className="nav-group-toggle" aria-expanded={projectsOpen} aria-controls="nav-projects-list"
              onClick={() => { setProjectsOpen(!projectsOpen); }}><NavIcon name="expand" /><span className="nav-pill">Your projects</span></button>
            {newProject && <a className="nav-tool" href={href(newProject)} aria-label="New project" {...tip("New project")}
              onClick={(event) => { follow(event, newProject); }}><NavIcon name="plus" /></a>}
          </div>
          {projectsOpen && <div id="nav-projects-list">
            {projects.length === 0 && <p className="muted nav-empty">{newProject
              ? <a href={href(newProject)} onClick={(event) => { follow(event, newProject); }}>Create a project</a> : "No projects yet."}</p>}
            {/* A long list has a filter at its top (choice overload); Escape empties it. */}
            {projects.length > RECENT_AFTER && <div className="nav-filter">
              <input aria-label="Filter your projects" placeholder="Filter projects" value={filter} {...fill.search()}
                onChange={(event) => { setFilter(event.target.value); }} onKeyDown={(event) => { if (event.key === "Escape" && filter) { event.preventDefault(); setFilter(""); } }} />
            </div>}
            {filter.trim() && order.rest.length === 0 && <p className="muted nav-empty" role="status">No project matches.</p>}
            {order.recent.length > 0 && <div role="group" aria-labelledby="nav-projects-recent">
              <div id="nav-projects-recent" className="nav-sub-label">Recent</div>
              {order.recent.map((item) => <ProjectLink key={item.id} project={item} views={saved.filter((view) => owner(view) === item.id)} />)}
            </div>}
            {order.recent.length > 0 ? <div role="group" aria-labelledby="nav-projects-all">
              <div id="nav-projects-all" className="nav-sub-label">All, by name</div>
              {order.rest.map((item) => <ProjectLink key={item.id} project={item} views={saved.filter((view) => owner(view) === item.id)} />)}
            </div> : order.rest.map((item) => <ProjectLink key={item.id} project={item} views={saved.filter((view) => owner(view) === item.id)} />)}
          </div>}
        </nav>
        {views.error && <LoadFailed inline what="Saved views" error={views.error} onRetry={() => views.refetch()} busy={views.isFetching} />}
        {loose.length > 0 && <nav aria-labelledby="nav-views">
          {/* A caption like Your projects, not a heading: it stands before the page's own h1 (R09b-10). */}
          <div id="nav-views" className="nav-group-label">Views</div>
          {loose.map((item) => <Link key={item.id} to={{ workspace, view: item.id }} current={route.view === item.id} icon={item.display.layout === "list" ? "issues" : "boards"} label={item.name} />)}
        </nav>}
      </div>
      {/* The footer: Settings, the account menu and (ADR 0091) the server's version, with the build's commit shortened to 7 characters. */}
      <div className="nav-foot">
        <Link to={{ workspace, settings: "projects" }} current={Boolean(route.settings)} icon="settings" label="Settings" keys={tipKeys("settings")} />
        <div className="nav-foot-row">{account}<Version version={version} /></div>
      </div>
    </div>
    {/* Takes the click that closes the drawer, so it does not also open what is under it (P02-003). */}
    {onDismiss && <div className="nav-catcher" onClick={onDismiss} />}
  </aside>;
}

const Version = ({ version }: { version: string | undefined }) => version && <span className="nav-version" {...tip(version)}>{shortVersion(version)}</span>;

/**
 * Whether the navigator had New issue and the New project buttons when this device last drew it, for the outline: those
 * depend on projects and a role that are still loading. Unknown on a first visit: New issue, which most people have.
 */
function navigatorShape() {
  const shape = readPreference("nav-shape") ?? "issue";
  return { issue: shape.includes("issue"), project: shape.includes("project"), filter: shape.includes("filter") };
}

/** A navigator row's box before its link exists. */
const RowOutline = ({ icon, label }: { icon: NavIconName; label: string }) => <span className="nav-row"><NavIcon name={icon} /><span className="nav-label">{label}</span></span>;

/**
 * The navigator while the workspace, its projects and saved views load (ADR 0164): Sidebar's fixed rows in their places
 * and placeholder project rows, so nothing moves when it fills in. Keep it in step with Sidebar. The rows are a picture
 * (inert) until then; the content card says what is loading.
 */
function NavigatorOutline({ open, collapsed, badge, account, version, failed = false }: {
  open: boolean; collapsed: boolean;
  /** The projects could not be read: the workspace and account menus are here and work. While loading their places are empty:
      what is known first would come one after another (Y2-18), and the navigator that replaces this one would close them (P02-013). */
  failed?: boolean; badge?: ReactNode; account?: ReactNode; version?: string | undefined;
}) {
  const shape = navigatorShape();
  const route = useRoute();
  // As Sidebar will start, so no placeholder rows show that then vanish. The failure is said in the unfolded group.
  const projectsOpen = failed || projectsStartOpen(route);
  const moreOpen = readPreference("nav-more") === "open" || morePages.has(route.page);
  return <aside className="navigator" id="workspace-nav" aria-label="Workspace navigation" data-open={open} data-collapsed={collapsed}>
    <div className="nav-panel" id="nav-panel">
      <div className="nav-head" inert={!failed}>{badge ?? <button type="button" className="workspace-badge" inert><span className="workspace-tile" /><span className="skeleton-line" /></button>}</div>
      {shape.issue && <div className="new-issue-split" inert><button type="button" className="tinted new-issue"><NavIcon name="plus" /><span className="new-issue-label">New issue</span></button>
        {shape.project && <button type="button" className="tinted new-issue-more"><NavIcon name="expand" /></button>}</div>}
      <div className="nav-scroll" inert>
        <div className="nav-group"><div className="nav-group-label">Personal</div>
          <RowOutline icon="my-work" label="My work" /><RowOutline icon="inbox" label="Inbox" /><RowOutline icon="approvals" label="Approvals" />
          <RowOutline icon="my-issues" label="My issues" /></div>
        <div className="nav-group"><div className="nav-group-label">Workspace</div>
          <RowOutline icon="projects" label="Projects" /><RowOutline icon="all-issues" label="All issues" /><RowOutline icon="agents" label="Agents" />
          <span className="nav-row nav-more" data-open={moreOpen}><NavIcon name="expand" /><span className="nav-label">More</span></span>
          {moreOpen && <><RowOutline icon="dashboards" label="Dashboards" /><RowOutline icon="labels" label="Labels" /></>}</div>
        <div className="nav-group-head"><button type="button" className="nav-group-toggle" aria-expanded={projectsOpen}><NavIcon name="expand" /><span className="nav-pill">Your projects</span></button>
          {shape.project && <span className="nav-tool"><NavIcon name="plus" /></span>}</div>
        {!failed && projectsOpen && shape.filter && <div className="nav-filter"><span className="nav-filter-outline" /></div>}
        {failed ? <p className="muted nav-empty">Projects could not be loaded.</p> : projectsOpen && [70, 55, 62].map((width) => <div key={width} className="nav-project-row"><span className="project-tile" /><span className="skeleton-line" style={{ inlineSize: `${String(width)}%` }} /></div>)}
      </div>
      <div className="nav-foot">
        <span inert><RowOutline icon="settings" label="Settings" /></span>
        <div className="nav-foot-row" inert={!failed}>{account ?? <AccountOutline />}<Version version={version} /></div>
      </div>
    </div>
  </aside>;
}

/** The account button's place before the name in it is drawn. */
const AccountOutline = () => <button type="button" className="quiet account-button" inert><span className="avatar" /></button>;

/** The splitter's place while the navigator loads, so the content card does not move when it arrives. */
const SplitterOutline = () => <div className="resizer" />;

/** The content card while the shell loads: what is loading, or why it failed. */
const ContentOutline = ({ children }: { children: ReactNode }) =>
  <div className="content"><main className="workspace-main" id="main-content">{children}</main></div>;

/**
 * The whole shell before the session or the workspace list is known (ADR 0164): the top bar, navigator and content card
 * where they will be, sized from the stored navigator preferences, instead of a centred card or a page without a navigator.
 */
export function ShellOutline() {
  const [sidebar] = usePreference("sidebar-width", "280");
  const [collapsedPreference] = usePreference("sidebar-collapsed", "false");
  const collapsed = useMedia(DRAWER_QUERY) || collapsedPreference === "true";
  useTitle("");
  const searched = useRoute().q;
  const inNav = !useMedia("(max-width: 650px)") && !collapsed;
  return <div className="shell">
    <header className="toolbar">
      <button type="button" className="quiet menu-toggle" inert><NavIcon name="menu" />Menu</button>
      <button type="button" className="quiet nav-collapse" inert><MenuIcon /></button>
      <a className="brand" href="/"><span className="mark" aria-hidden="true">S</span>Schoty</a>
      <div className="search" inert><span className="search-icon"><NavIcon name="search" /></span><input type="search" placeholder="Search issues, projects, people" defaultValue={searched} />
        <span className="search-commands"><kbd>{commandsKey}</kbd></span></div>
      <div className="toolbar-actions" inert>{!inNav && <div className="toolbar-account"><AccountOutline /></div>}</div>
    </header>
    <div className="workspace-layout" style={{ "--navigator-width": collapsed ? "0px" : `${sidebar}px` } as CSSProperties}>
      <NavigatorOutline open={false} collapsed={collapsed} />
      {!collapsed && <SplitterOutline />}
      <ContentOutline><PageLoading>{booting}</PageLoading></ContentOutline>
    </div>
  </div>;
}

const ProjectMilestones = ({ project }: { project: Project }) => <Milestones project={project} page />;

const viewQuery = (user: string, workspace: string, id: string | undefined) => queryOptions({
  queryKey: ["schoty", user, workspace, "view", id ?? ""],
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/views/{view}", { params: { path: { workspace, view: id ?? "" } }, signal })),
  enabled: id !== undefined,
  // A view that is gone stays gone while its page mounts: only a new visit or an event asks again (P02-001).
  retryOnMount: false,
});

function useView(id: string | undefined) {
  const { user, workspace } = useScope();
  const client = useQueryClient();
  // The navigator's list holds the same views, so a view opened from it is known at the click (Y2-6). It is read again all the same.
  const listed = viewsQuery(user, workspace).queryKey;
  return useQuery({ ...viewQuery(user, workspace, id), initialData: () => client.getQueryData(listed)?.find((view) => view.id === id),
    initialDataUpdatedAt: () => client.getQueryState(listed)?.dataUpdatedAt });
}

function ViewPage({ id }: { id: string }) {
  const { workspace } = useScope();
  const route = useRoute();
  const view = useView(id);
  if (view.error) {
    return view.error instanceof APIError && view.error.status === 404
      ? <NotAvailable title="View not available"><p className="muted" role="status">This view is not available. It was deleted, or you can no longer see it.</p></NotAvailable>
      : <LoadFailed what="This view" error={view.error} onRetry={() => view.refetch()} busy={view.isFetching} />;
  }
  if (!view.data) return <PageLoading>Loading view…</PageLoading>;
  const modes = [{ as: undefined, label: view.data.display.layout === "list" ? "List" : "Board" }, { as: "calendar", label: "Calendar" }, { as: "timeline", label: "Timeline" }] as const;
  // ADR 0091's header with the view's name (A06-7): the view's display modes where a project page has its switcher.
  const chrome = {
    modes: <nav className="view-switch text" aria-label="Show view as">{modes.map((mode) => <a key={mode.label} href={href({ workspace, view: id, as: mode.as })}
      aria-current={route.as === mode.as ? "page" : undefined} onClick={(event) => { follow(event, { workspace, view: id, as: mode.as }); }}>{mode.label}</a>)}</nav>,
    extra: <ExportCsv view={view.data} />,
  };
  if (route.as === "calendar" || route.as === "timeline") {
    return <>
      <ViewHead top nav={chrome.modes} title={<h1 className="view-page-name">{view.data.name}</h1>} actions={chrome.extra} />
      <Suspense fallback={<PageLoading>Loading {route.as}…</PageLoading>}>
        {route.as === "calendar" ? <Calendar key={view.data.id} view={view.data} /> : <Timeline key={view.data.id} view={view.data} />}
      </Suspense>
    </>;
  }
  return view.data.display.layout === "list" ? <ViewList key={view.data.id} view={view.data} chrome={chrome} /> : <Board key={view.data.id} view={view.data} chrome={chrome} />;
}

/** The controls that one page can share with the next, and what makes two of them the same. */
const SHARED = "nav a[href], nav button, .view-head a[href], .view-head button";
const sameIn = (control: Element) => `${control.tagName} ${control.getAttribute("href") ?? control.getAttribute("aria-label") ?? control.textContent}`;

/**
 * Where the page stands while an issue is open over it (docs/26, V12-6). It stays mounted but hidden, so its filters, sort and
 * loaded rows are kept; its scroll position is remembered, and closing the issue scrolls back and focuses the issue just closed
 * (or what had focus before). Areas in it that scroll by themselves put their own back (`uncovered`).
 * It also places a page that takes the place of another (`arrive`, once it is drawn): at its top, or where it was left if the
 * browser's Back or Forward leads to it, and with focus on the control that was used where the new page has it too: a link of a
 * menu (the sections of Settings, the pages of a project) or a button of the header. `held`: the address is ahead of what is on screen.
 */
function useStand(route: Route, held: boolean) {
  const { issue } = route;
  const name = pageOf(route);
  const box = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const focus = useRef<HTMLElement | null>(null);
  const shown = useRef({ issue, name, held, entry: entry.now() });
  /** The page drawn last, and the control in a menu or header of the page before it that had focus. */
  const drawn = useRef<string>(undefined);
  const followed = useRef<string>(undefined);
  const client = useQueryClient();
  const key = useKey();
  useEffect(() => {
    const record = () => {
      if (shown.current.issue || shown.current.held) return;
      scroll.current = scrollY;
      entry.leave(shown.current.entry, scrollY);
    };
    addEventListener("scroll", record, { passive: true });
    return () => { removeEventListener("scroll", record); };
  }, []);
  useLayoutEffect(() => {
    const control = held ? document.activeElement : null;
    if (held) followed.current = control && box.current?.contains(control) && control.matches(SHARED) ? sameIn(control) : undefined;
  }, [held]);
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { issue, name, held, entry: held ? before.entry : entry.now() };
    if (issue === before.issue && name === before.name) return;
    // Also from one issue to the next, which takes its place without an empty page in between: on a phone the page scrolls.
    if (issue) { scrollTo(0, 0); return; }
    // Another page: at its top with its loader, until it is drawn (`arrive`, which runs before this when it is already).
    if (name !== before.name) { if (drawn.current !== name) scrollTo(0, 0); return; }
    scrollTo(0, scroll.current);
    for (const back of uncovered) back();
    const id = before.issue ? client.getQueryData<Issue>(key("issue", before.issue))?.id : undefined;
    const last = focus.current?.isConnected ? focus.current : null;
    const mine = id ? box.current?.querySelector<HTMLElement>(`[data-issue="${id}"]`) : null;
    // What had focus if it belongs to the closed issue, else that issue's first link, else what had focus.
    const target = last && (!mine || mine.contains(last)) ? last : mine?.querySelector<HTMLElement>("a[href]") ?? last;
    target?.focus({ preventScroll: true });
  }, [issue, name, held, route, client, key]);
  const arrive = () => {
    const first = drawn.current === undefined;
    drawn.current = name;
    if (first) return;
    scroll.current = entry.place();
    if (issue) return;
    scrollTo(0, scroll.current);
    const control = followed.current;
    if (control && focusLost()) focusOn([...box.current?.querySelectorAll(SHARED) ?? []].find((item) => sameIn(item) === control), { preventScroll: true });
  };
  return { box: { ref: box, hidden: Boolean(issue), onFocus: (event: { target: HTMLElement }) => { focus.current = event.target; } }, arrive };
}

const pageTitles = { home: "My work", inbox: "Inbox", approvals: "Approvals", agents: "Agents", dashboards: "Dashboards", "my-issues": "My issues", issues: "All issues", labels: "Labels" };
// The pages drawn in the feeds' centred column (feeds.css): their title stands in it from the first frame, whatever is under it (R06-7).
const feedPages = new Set(["inbox", "approvals", "agents"]);
const tabTitles = { board: "Board", issues: "Issues", epics: "Epics", milestones: "Milestones" };

/** What the address names on the page: its project and its saved view. */
function usePlace(route: Route) {
  // The address names a project by id; an archived one is not in the workspace's list and is read on its own (P19-002).
  const named = useProject(route.project);
  return { named, project: named.project, viewed: useView(route.view) };
}

/** An archived project joins the scope of its own pages only: the navigator, New issue and the pickers list active ones. */
function OwnScope({ children }: { children: ReactNode }) {
  const scope = useScope();
  const { project } = useProject(useRoute().project);
  const archived = project?.archivedAt ? project : undefined;
  const own = useMemo(() => archived ? { ...scope, projects: [...scope.projects, archived] } : scope, [scope, archived]);
  return <ScopeContext value={own}>{children}</ScopeContext>;
}

/** The one loader of a page that takes longer than the page before it stays. */
function loadingOf(route: Route): string {
  const what = route.settings ? "settings" : route.page ? { home: "your work", inbox: "notifications", approvals: "approvals", agents: route.item ? "run" : "runs", dashboards: route.item ? "dashboard" : "dashboards", "my-issues": "issues", issues: "issues", labels: "labels" }[route.page]
    : route.view ? "view" : !route.project ? "your work" : route.trash ? "trash" : route.csv ? "import" : route.tab === "epics" && route.item ? "epic" : route.tab ?? "board";
  return route.q ? "Searching…" : `Loading ${what}…`;
}

/** What the tab is called while a page that names it itself is on its way: not still the page before it (Y3-C10). */
const ownTitle = (route: Route): string | undefined => route.settings ? "Settings" : !route.item ? undefined
  : route.page === "dashboards" ? "Dashboard" : route.page === "agents" ? "Agent run" : route.project && route.tab === "epics" ? "Epic" : undefined;

/** The page of the address, without the issue open over it: opening and closing one does not draw it again (`PageRoute`). */
const Page = memo(function Page({ workspace }: { workspace: Workspace }) {
  const { projects } = useScope();
  const route = useRoute();
  const client = useQueryClient();
  const key = useKey();
  const { named, project, viewed } = usePlace(route);
  const onProject = Boolean(route.project && !route.settings && !route.page && !route.q && !route.view);
  // A board or view is titled by its project, as trackers title a board by its project.
  const view = viewed.data;
  const viewProjectId = view && projectOfView(view);
  const viewProject = route.view && viewProjectId ? projects.find((item) => item.id === viewProjectId) : undefined;
  const titled = project ?? viewProject;
  // Project pages and the workspace's issue and label pages name themselves in the project header (ADR 0091).
  const projectPage = onProject
    || route.page === "my-issues" || route.page === "issues" || route.page === "labels"
    // A saved view names itself in the same header (ADR 0091 §3).
    || Boolean(route.view && !route.settings && !route.page && !route.q);
  let content;
  let landing = false;
  if (route.settings) content = <Settings section={route.settings} />;
  else if (route.page === "home") content = <Home />;
  else if (route.page === "my-issues" || route.page === "issues") content = <WorkspaceIssues key={route.page} mine={route.page === "my-issues"} />;
  else if (route.page === "labels") content = <Labels />;
  else if (route.page === "inbox") content = <Inbox />;
  else if (route.page === "approvals") content = <Approvals />;
  else if (route.page === "agents") content = <Agents run={route.item} />;
  else if (route.page === "dashboards") content = <Dashboards key={route.item ?? ""} id={route.item} />;
  else if (route.q) content = <SearchResults q={route.q} />;
  else if (route.view) content = <ViewPage id={route.view} />;
  else if (project && (route.tab === "issues" || route.trash || route.csv)) content = <ProjectIssues key={project.id} project={project} trash={Boolean(route.trash)} csv={Boolean(route.csv)} />;
  else if (project && route.tab === "epics" && route.item) content = <EpicPage key={route.item} project={project} id={route.item} />;
  else if (project && route.tab === "epics") content = <Epics key={project.id} project={project} />;
  else if (project && route.tab === "milestones") content = <ProjectMilestones key={project.id} project={project} />;
  else if (project) content = <ProjectBoard key={project.id} project={project} />;
  else if (route.project && named.pending) content = <PageLoading>Loading project…</PageLoading>;
  else if (route.project && named.error && !(named.error instanceof APIError && named.error.status === 404)) content = <LoadFailed what="This project" error={named.error} busy={named.fetching} onRetry={() => client.refetchQueries({ queryKey: key("project", route.project ?? "") })} />;
  else if (route.project) content = <NotAvailable title="Project not available">
    <p className="muted" role="status">This project is not available. It was deleted, it is in another workspace, or you have no access to it.</p>
    <Elsewhere project={route.project} />
  </NotAvailable>;
  // The workspace's landing page names itself (ADR 0163).
  else if (projects.length > 0) { content = <ProjectsHome />; landing = true; }
  // First run: where the workspace stands on the way to its first issue, and the one step that comes next (A01-7, goal-gradient effect).
  else { landing = true; content = <><h1>Projects</h1><FirstRun /></>; }
  const heading = route.settings ? "Settings" : route.q ? "Search" : route.page ? pageTitles[route.page] : titled?.name ?? workspace.name;
  return <>
      {/* A project page names the project in its own header (ADR 0091); a search covers the workspace, whatever project its address names (P02-018).
          Elsewhere the trail says where the page stands, each level a link (working memory). */}
      {titled && !projectPage && !route.q && <Breadcrumbs items={[{ label: "Projects", to: { workspace: workspace.id } },
        { label: titled.name, to: { workspace: workspace.id, project: titled.id } }, { label: heading }]} />}
      {/* A dashboard and an agent run are headed by their own name (R09b-6). */}
      {!projectPage && !landing && route.page !== "dashboards" && !(route.page === "agents" && route.item)
        && <div className={route.page && feedPages.has(route.page) ? "page-title feed" : "page-title"}><h1>{heading}</h1></div>}
      {/* A page loaded on first use (ADR 0164) shows its loading state here, under the page title. */}
      <Suspense fallback={<PageLoading>Loading page…</PageLoading>}>{content}</Suspense>
  </>;
});

/** The route of a page, without the issue open over it: the same object for as long as nothing in it changes. */
function useOwnRoute(route: Route): Route {
  const own = { ...route, issue: undefined };
  const [page, setPage] = useState(own);
  if (href(own) === href(page)) return page;
  setPage(own);
  return own;
}

/** One page of the workspace in its layer (PageLayer.tsx), drawn for its own route: the one on screen, or the one that gets ready. */
function PageOf({ workspace, route, ...layer }: { workspace: Workspace; route: Route } & Omit<Parameters<typeof PageLayer>[0], "name" | "code" | "title" | "loading" | "children">) {
  const own = useOwnRoute(route);
  return <PageLayer {...layer} name={pageOf(route)} code={codeOf(route)} title={route.issue ? undefined : ownTitle(route)} loading={layer.first ? booting : loadingOf(route)}>
    <PageRoute value={own}><OwnScope><Page workspace={workspace} /></OwnScope></PageRoute>
  </PageLayer>;
}

/** Names the tab after the page on screen. Keyed by it: a hook that goes from one page to the next would ask once more for one that is gone (Y3-C11). */
function PageName({ route }: { route: Route }) {
  const { named, project, viewed } = usePlace(route);
  const view = viewed.data;
  // The tab's name says what the heading leaves to its place on the page: the project's tab, the words searched for.
  // An open issue, a dashboard, an agent run, an epic and a settings section name the tab themselves (R09b-5, R09b-6).
  // Until such a page is drawn its loader does (`ownTitle`).
  useTitle(route.issue || (ownTitle(route) && (route.settings || route.page || project)) ? undefined
    : route.q ? `Search: ${route.q}` : route.page ? pageTitles[route.page] : route.view ? view ? `${view.name}${route.as === "calendar" ? " · Calendar" : route.as === "timeline" ? " · Timeline" : ""}` : (viewed.error ? "View not available" : "View")
    : project ? `${route.trash ? "Trash" : route.csv ? "Import CSV" : tabTitles[route.tab ?? "board"]} · ${project.name}` : route.project ? named.error ? "Project not available" : "Project" : "Projects");
  return null;
}

/** `onWhole`: the first page, or the issue the address names, is drawn. */
function Main({ workspace, notice, onWhole }: { workspace: Workspace; notice: ReactNode; onWhole: () => void }) {
  // While a view is being opened, everything here is still the one before it (ADR 0188 §3 and §6).
  const { route, opening, show } = useHeldRoute();
  const live = useRoute();
  const issuePlace = useRef<HTMLDivElement>(null), pagePlace = useRef<HTMLDivElement>(null);
  useWarmIssues();
  const { box, arrive } = useStand(route, opening !== undefined);
  const [whole, setWhole] = useState(false);
  const drawn = () => { setWhole(true); onWhole(); };
  // The page on screen and the one that gets ready; the same for the issue over it. Each keeps its place in the tree, and so all
  // it has read and drawn, when it is shown. A page that an issue is opened over from elsewhere is made once the issue is there.
  const pages = [route, ...opening !== undefined && live.issue === undefined ? [live] : []];
  const issues = [route, ...opening !== undefined ? [live] : []].filter((item) => item.issue !== undefined);
  return <div className="content">
    <main className="workspace-main" id="main-content">
      <PageName key={pageOf(route)} route={route} />
      <div {...box}>
        {/* A notice about the workspace stands in the page, above what it is about, not as a banner over the shell (selective attention). */}
        {notice}
        <div ref={pagePlace} className="view-slot" />
        {pages.map((item) => <PageOf key={pageOf(item)} workspace={workspace} route={item} first={!whole} shown={item === route} place={pagePlace} onReady={show}
          onDrawn={() => { arrive(); if (!route.issue) drawn(); }} />)}
      </div>
      <div ref={issuePlace} className="view-slot" />
      {issues.map((item) => <PageRoute key={item.issue} value={item === live ? undefined : item}><OwnScope>
        <IssueView reference={item.issue ?? ""} place={issuePlace} shown={item === route} first={!whole} onReady={show} onDrawn={drawn} />
      </OwnScope></PageRoute>)}
      <Announcer />
    </main>
  </div>;
}

type Layout = {
  navOpen: boolean; collapsed: boolean; palette: boolean; closePalette: () => void; setTheme: (theme: Theme) => void;
  sidebar: number; setSidebar: (width: number) => void; badge: ReactNode; account: ReactNode; signOut: () => void; theme: string; version: string;
  /** The shell and the first page are on screen, all of them. */
  onFilled: () => void;
  /** Closes the drawer, while it is open. */
  dismiss: (() => void) | undefined;
  /** Mid-width screens (DRAWER_QUERY): the panel opens over the content, so it has no splitter. */
  overlay: boolean;
  /** The navigator is on screen: beside the content, as the open drawer, or as the open phone menu. */
  navShown: boolean;
  /** The place at the end of the top bar where New issue stands while the navigator is hidden. */
  createSlot: HTMLElement | null;
  /** A notice about the workspace, drawn at the top of the page. */
  notice: ReactNode;
};

function ShellContents({ user, workspace, layout }: { user: Me; workspace: Workspace; layout: Layout }) {
  const { onFilled } = layout;
  // A query, so access changes reported by the event stream refetch the project list.
  const projects = useQuery({
    queryKey: ["schoty", user.id, workspace.id, "projects"],
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects", {
      params: { path: { workspace: workspace.id }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });

  // The navigator lists saved views under their projects: loaded together, it arrives whole instead of growing rows.
  const views = useQuery(viewsQuery(user.id, workspace.id));
  // A saved view opened by address titles the page: loaded with them, its page draws its header at once.
  const [firstView] = useState(useRoute().view);
  const opened = useQuery(viewQuery(user.id, workspace.id, firstView));
  // Only the first answer is waited for, whatever it is: a view that is gone shows as gone (P02-001).
  const [answered, setAnswered] = useState(firstView === undefined);
  if (!answered && !opened.isPending) setAnswered(true);
  // The same for the list of views: a failed read that is asked again is pending again, and must not take the page away.
  const [listed, setListed] = useState(false);
  if (!listed && !views.isPending) setListed(true);
  const waiting = !projects.data || !listed || !answered;
  const { role } = workspace;
  // One object until something in it changes: everything on the page reads it.
  const scope = useMemo<Scope>(() => ({ user: user.id, workspace: workspace.id, role, projects: projects.data ?? [], instanceAdmin: user.isInstanceAdmin }),
    [user.id, user.isInstanceAdmin, workspace.id, role, projects.data]);
  // The navigator keeps its outline until the first page is drawn, so that both come in one step, for FILL_MS at most: then it
  // comes first, to be used (ADR 0188 §12). The names in the top bar come with it.
  const [filled, setFilled] = useState(false);
  const fill = useCallback(() => { setFilled(true); onFilled(); }, [onFilled]);
  useEffect(() => {
    if (waiting) return undefined;
    const timer = setTimeout(fill, FILL_MS);
    return () => { clearTimeout(timer); };
  }, [waiting, fill]);
  usePreloads(filled);

  const stream = useStreamStatus();
  if (stream === "revoked") {
    // A humane end (peak-end rule): what happened in plain words, what is kept, and the one way on.
    const texts = unsentTexts();
    return <main className="workspace-main" id="main-content">
      <h1>{workspace.name}</h1>
      <ErrorState title="This workspace can no longer be opened here" onRetry={() => { location.reload(); }} retryLabel="Reload"
        kept={texts.length > 0 ? "The text you typed and did not save is below, to copy." : undefined}>
        <p>Your access to this workspace changed, the workspace was deleted, or your session ended. Cached data was cleared.</p>
      </ErrorState>
      <UnsentTexts texts={texts} />
    </main>;
  }
  if (waiting) {
    return <>
      {projects.error ? <NavigatorOutline open={layout.navOpen} collapsed={layout.collapsed} badge={layout.badge} account={layout.account} version={layout.version} failed />
        : <NavigatorOutline open={layout.navOpen} collapsed={layout.collapsed} />}
      {!layout.collapsed && !layout.overlay && <SplitterOutline />}
      <ContentOutline>{projects.error ? <><h1>{workspace.name}</h1><LoadFailed what="The projects" error={projects.error} onRetry={() => projects.refetch()} busy={projects.isFetching} /></> :
        <PageLoading>{booting}</PageLoading>}</ContentOutline>
    </>;
  }
  return <ScopeContext value={scope}>
    {filled ? <Shortcuts workspace={workspace.id} layout={layout} /> : <><NavigatorOutline open={layout.navOpen} collapsed={layout.collapsed} /><CountsAhead /></>}
    {!layout.collapsed && !layout.overlay && <Resizer label="Resize navigation" value={layout.sidebar} min={176} max={480} edge="start" onChange={layout.setSidebar} />}
    <Main workspace={workspace} notice={layout.notice} onWhole={fill} />
  </ScopeContext>;
}

/** How long a navigator that is ready waits for the first page. */
const FILL_MS = 1000;

/** Reads the navigator's counts while it still has its outline, so that they are in it from the start. */
function CountsAhead() {
  useUnread();
  useApprovalCount();
  return null;
}

/**
 * The navigator with its New issue button, and the keyboard shortcuts and what they open (V12-9): New issue,
 * the shortcut list, and the command palette,
 * which lists the same actions with their keys. Closing a dialog returns focus to what opened it.
 */
function Shortcuts({ workspace, layout }: { workspace: string; layout: Layout }) {
  const { user, projects } = useScope();
  const [open, setOpen] = useState<"new-issue" | "help">();
  const readAhead = useNewIssueAhead();
  const ahead = useEffectEvent(readAhead);
  const creatable = projects.some((item) => item.capabilities.mutateIssues);
  const here = useRoute().project;
  // What New issue shows in this project is read a moment after its page, for the C key and a finger, which do not point first (Y2-16).
  useEffect(() => {
    if (!creatable) return undefined;
    const timer = setTimeout(ahead, 1_000);
    return () => { clearTimeout(timer); };
  }, [here, creatable]);
  const run = useCallback((action: ShortcutAction) => {
    if (action === "new-issue" ? creatable : action === "help") setOpen(action as "new-issue" | "help");
    else if (action === "search") focusSearchField();
    else if (action === "home" || action === "inbox") navigate({ workspace, page: action });
    else if (action === "settings") navigate({ workspace, settings: "projects" });
    // The board of the project on screen, else of the one last opened on this device, else of the navigator's first; focus goes to that project's Board link in the
    // navigator, which opens it (A17-12). On narrow screens the navigator is closed: the board opens and focus stays.
    else if (action === "boards") {
      const last = readPreference(`last-project:${workspace}`);
      const project = projects.find((item) => item.id === here) ?? projects.find((item) => item.id === last) ?? byName(projects)[0];
      if (!project) { document.getElementById("nav-projects")?.focus(); return; }
      navigate({ workspace, project: project.id });
      requestAnimationFrame(() => { document.querySelector<HTMLElement>(`#pages-${CSS.escape(project.id)} .nav-row[aria-current="page"]`)?.focus(); });
    }
  }, [workspace, creatable, projects, here]);
  useShortcuts(run);
  // The account menu's Keyboard shortcuts opens the same list as "?".
  const showList = useCallback(() => { setOpen("help"); }, []);
  useShortcutListRequest(showList);
  useEffect(() => {
    if (!here || !projects.some((item) => item.id === here)) return;
    writePreference(`last-project:${workspace}`, here);
    // The projects opened last come first in a long navigator and on the landing page (Hick's law).
    writePreference(recentProjectsKey(workspace), JSON.stringify(withRecent(recentIds(recentProjectsKey(workspace)), here, 5)));
  }, [here, projects, workspace]);
  const close = () => { setOpen(undefined); };
  // An unsent New issue draft (CreateIssue's key) is marked on the buttons that resume it; read again whenever the dialog closes.
  const draft = open === undefined && readPreference(`draft:new-issue:${user}:${workspace}`) !== undefined;
  const newIssue = () => { run("new-issue"); };
  return <>
    <Sidebar open={layout.navOpen} collapsed={layout.collapsed} badge={layout.badge} account={layout.account} version={layout.version} onDismiss={layout.dismiss}
      draft={draft} onNewIssue={newIssue} />
    {/* With the navigator hidden, New issue is at the top bar's end, so capturing an issue is one press from every page (Pareto, Fitts). */}
    {creatable && !layout.navShown && layout.createSlot && createPortal(
      <NewIssueButton className="tinted button-lg toolbar-new-issue" draft={draft} ahead={readAhead} onClick={newIssue} />, layout.createSlot)}
    {open === "new-issue" && <CreateIssue onClose={close} />}
    {open === "help" && <ShortcutList onClose={close} />}
    {layout.palette && <CommandPalette onClose={layout.closePalette} theme={layout.theme} setTheme={layout.setTheme} signOut={layout.signOut} run={run} />}
  </>;
}

/**
 * The 2.0 upgrade notice (ADR 0083), until the person dismisses it or the server stops listing it after 30 days. It is an
 * in-flow notice at the top of the page, with an icon and words, not a promo-style banner across the shell that people learn
 * to skip (selective attention: banner blindness).
 */
function UpgradeNotice({ notices, workspace }: { notices: UseQueryResult<Notice[]>; workspace: string | undefined }) {
  const action = useAction();
  const notice = notices.data?.find((item) => item.key === "workspaces-2.0");
  if (!notice) return null;
  const settings = workspace && { workspace, settings: "projects" } as const;
  const dismiss = () => {
    if (action.busy) return;
    void action.run(async () => {
      check(await api.POST("/me/notices/{notice}/dismiss", { params: { path: { notice: notice.id } } }));
      await notices.refetch();
    });
  };
  return <section className="upgrade-notice" aria-labelledby="upgrade-notice-title">
    {/* Not a heading: it stands above the page's own (P02-020). */}
    <InlineNotice tone="info" live={false} title={<span id="upgrade-notice-title">Schoty 2.0</span>} onDismiss={dismiss}>
      <details open={!matchMedia("(max-width: 650px)").matches}><summary>What changed</summary><ul>
        <li>Organizations are now workspaces.</li>
        <li>Teams are gone. Team access became direct project grants{settings ? <>, shown in <a href={href(settings)}
          onClick={(event) => { follow(event, settings); }}>Settings → Projects</a></> : ""}.</li>
        <li>API clients, plugins and agent adapters must move to the workspace paths of the API (<code>/api/v4</code> since Schoty 4.0). Plugins must be enabled again after review.</li>
      </ul></details>
      <p><a href="https://github.com/masonbesmer/schoty/releases/tag/v2.0.0">Schoty 2.0 release notes</a></p>
    </InlineNotice>
    <Alert>{action.error}</Alert>
  </section>;
}

/** A refusal (4xx) is an answer, not a failure: only a broken connection or a server fault is tried again, once. */
const retry = (count: number, error: Error) => count < 1 && !(error instanceof APIError && error.status >= 400 && error.status < 500);

export function Shell({ user, version }: { user: Me; version: string }) {
  const [client] = useState(() => {
    const created = new QueryClient({ defaultOptions: { queries: { retry, refetchOnWindowFocus: true, staleTime: (query) => query.queryKey[3] === "issue" ? ISSUE_FRESH_MS : 0 } } });
    trackFetchStarts(created);
    keepFailures(created);
    keepLeaving(created);
    return created;
  });
  // A query, so workspace and access events refresh the caller's role and two-factor state (realtime.tsx).
  const workspaceList = useQuery({
    queryKey: ["schoty", user.id, "workspaces"],
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces", { params: { query: cursor ? { cursor } : {} }, signal }))),
    // A refused person has no event stream (ADR 0057): check now and then whether the owner lifted the requirement (A02-5).
    refetchInterval: (query) => query.state.data?.some((item) => item.requireTwoFactor === true && item.callerCompliant === false) ? 15_000 : false,
  }, client);
  const workspaces = workspaceList.data;
  // The upgrade notice stands at the top of the page, so the shell waits for it rather than push the page down when it lands.
  const notices = useQuery({
    queryKey: ["schoty", user.id, "notices"],
    queryFn: async ({ signal }) => data(await api.GET("/me/notices", { signal })).items,
  }, client);
  const pending = (!workspaces && !workspaceList.error) || notices.isPending;
  const action = useAction();
  const route = useRoute();
  // The code of the page the address opens is fetched beside the workspace's data, not after it: one wait less on a first load (R11-2).
  const [first] = useState(route);
  useEffect(() => { void codeOf(first)?.preload(); }, [first]);
  const [arrived, setArrived] = useState(false);
  const onFilled = useCallback(() => { setArrived(true); }, []);
  const workspace = route.workspace ? workspaces?.find((item) => item.id === route.workspace) : workspaces?.[0];
  const refused = workspace?.requireTwoFactor === true && workspace.callerCompliant === false;
  // The event stream ended because access did (P02-007): the workspace's page then has no navigator, as for a refused person.
  // Another workspace, or the way back in after setting up two-step verification, starts afresh.
  const [revokedIn, setRevokedIn] = useState<string>();
  if (revokedIn && (revokedIn !== workspace?.id || refused)) setRevokedIn(undefined);
  const revoked = workspace !== undefined && revokedIn === workspace.id;
  const bare = refused || revoked;
  const [theme, setTheme] = usePreference("theme", "system", true);
  // The navigator's width.
  const [sidebar, setSidebar] = usePreference("sidebar-width", "280");
  // Wide screens only: on narrow screens the Menu button shows the whole navigator instead (V12-10).
  const [collapsedPreference, setCollapsed] = usePreference("sidebar-collapsed", "false");
  // The narrow-screen menu stays open only on the page where it was opened: it goes in the frame the next one comes, not
  // before it, when the page that is left would show once more (ADR 0188 §3).
  const [here, setHere] = useState(href(route));
  const held = useAhead();
  // eslint-disable-next-line react-hooks/set-state-in-effect -- before the paint: whether the page is held is known once it was asked for
  useLayoutEffect(() => { if (!isAhead()) setHere(href(route)); }, [route, held]);
  // On mid-width screens the panel is a drawer over the content (DRAWER_QUERY). It starts closed whatever the stored
  // preference says, opens only from the top bar's toggle, closes when a destination is chosen, and never changes the
  // preference, which belongs to wide screens. Crossing the breakpoint closes it again.
  const overlay = useMedia(DRAWER_QUERY);
  const [drawerAt, setDrawerAt] = useState<string>();
  const [overlayBefore, setOverlayBefore] = useState(overlay);
  if (overlayBefore !== overlay) { setOverlayBefore(overlay); setDrawerAt(undefined); }
  const drawerOpen = overlay && drawerAt === here;
  const collapsed = overlay ? !drawerOpen : collapsedPreference === "true";
  const toggleCollapsed = () => { if (overlay) setDrawerAt(drawerOpen ? undefined : here); else setCollapsed(String(!collapsed)); };
  const [navOpenAt, setNavOpenAt] = useState<string>();
  const navOpen = navOpenAt === here;
  const [palette, setPalette] = useState(false);
  const openPalette = useCallback(() => { setPalette(true); }, []);
  const closePalette = () => { setPalette(false); };
  usePaletteShortcut(openPalette, !bare);
  useEffect(() => { applyTheme(theme); }, [theme]);
  // Unsaved text is asked about while the person is still signed in and can go back to it (P01-003).
  const signOut = () => {
    const leave = () => void action.run(async () => {
      const stay = leaveSession();
      try {
        check(await api.POST("/auth/logout"));
      } catch (error) { stay(); throw error; }
      client.clear();
      location.replace("/login");
    });
    if (!hasUnsaved()) { leave(); return; }
    const texts = unsentTexts().map((item) => item.label);
    ask({ title: "Sign out without saving?", action: "Sign out",
      detail: texts.length > 0 ? `This text was typed here and not saved, and will be lost: ${texts.join(", ")}.` : "Changes on this page are not saved and will be lost." }, leave);
  };
  const narrow = useMedia("(max-width: 650px)");
  // Turning or unfolding the phone leaves the narrow layout: its menu does not come back by itself on turning back (P15-004).
  if (!narrow && navOpenAt !== undefined) setNavOpenAt(undefined);
  // Choosing a destination hides the panel that had focus: focus goes on to the page's heading (P02-005).
  const panelOpen = navOpen || drawerOpen;
  const panelWas = useRef(false);
  useEffect(() => {
    if (panelWas.current && !panelOpen) focusAfter(pageHeading);
    panelWas.current = panelOpen;
  }, [panelOpen]);
  // Escape closes the open narrow-screen menu, like every other layer, unless a dialog, popover or menu over it takes the
  // key (A15-11); focus goes back to the Menu button.
  const menuToggle = useRef<HTMLButtonElement>(null);
  const toolbar = useRef<HTMLElement>(null);
  useRevealOnScrollUp(toolbar, narrow && !navOpen && !pending);
  // The menu stands at the top of the page: opened from further down (the top bar comes back on scrolling up), the page
  // goes there, and closing the menu without choosing a destination goes back.
  const menuFrom = useRef(0);
  const openMenu = () => { menuFrom.current = scrollY; setNavOpenAt(here); };
  useLayoutEffect(() => { if (navOpen) scrollTo(0, 0); }, [navOpen]);
  const closeMenu = useCallback(() => {
    flushSync(() => { setNavOpenAt(undefined); });
    scrollTo(0, menuFrom.current);
  }, []);
  useEffect(() => {
    if (!navOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], :popover-open:not(.tooltip, .toast), [role='menu']")) return;
      event.preventDefault();
      closeMenu();
      menuToggle.current?.focus({ preventScroll: true });
    };
    // Choosing a link closes the menu, also when it is the page already shown (P02-004).
    const chosen = (event: MouseEvent) => {
      if (event.defaultPrevented && event.target instanceof Element && event.target.closest("#nav-panel a[href]") && !isAhead()) setNavOpenAt(undefined);
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("click", chosen);
    return () => { document.removeEventListener("keydown", escape); document.removeEventListener("click", chosen); };
  }, [navOpen, closeMenu]);
  // The drawer closes like the narrow-screen menu: on Escape, with focus back on the top bar's toggle, and on a tap or click
  // outside the navigator: on the page the catcher beside the drawer takes it (Sidebar), here the top bar's. A tap inside a dialog, popover or menu opened from it (a project's "…"), or on the toggle, does not count as outside.
  // Choosing a link in the panel closes it too, also when the link is the page already shown.
  useEffect(() => {
    if (!drawerOpen) return;
    const nav = document.getElementById("workspace-nav");
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], :popover-open:not(.tooltip, .toast), [role='menu']")) return;
      event.preventDefault();
      setDrawerAt(undefined);
      document.querySelector<HTMLElement>(".toolbar .nav-collapse")?.focus();
    };
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || nav?.contains(event.target) || event.target.closest("dialog, [popover], [role='menu'], .nav-collapse")) return;
      setDrawerAt(undefined);
    };
    const chosen = (event: MouseEvent) => {
      if (event.defaultPrevented && event.target instanceof Element && event.target.closest("#nav-panel a[href]") && !isAhead()) setDrawerAt(undefined);
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("click", chosen);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("click", chosen);
    };
  }, [drawerOpen]);
  // One account button at a time: the navigator's when it shows on a wide screen, the top bar's otherwise. The drawer comes and
  // goes, so the button stays in the top bar there (P28-020).
  const accountInNav = (Boolean(workspace) || pending) && !bare && !narrow && !overlay && !collapsed;
  const account = <AccountMenu user={user} theme={theme} setTheme={setTheme} openPalette={workspace && !bare ? openPalette : undefined} signOut={signOut} busy={action.busy} beside={accountInNav} />;
  useTitle(workspace && !bare ? undefined : workspace?.name ?? (!workspaces ? "" : workspaces.length === 0 ? "Get started" : "Workspace not available"));
  const [createSlot, setCreateSlot] = useState<HTMLDivElement | null>(null);
  if (pending) return <ShellOutline />;
  const notice = <UpgradeNotice notices={notices} workspace={workspace?.id} />;

  const shell = <div className="shell">
    <header className="toolbar" ref={toolbar}>
      {workspace && !bare && <button ref={menuToggle} className="quiet menu-toggle" aria-expanded={navOpen} aria-controls="workspace-nav"
        onClick={() => { if (navOpen) closeMenu(); else openMenu(); }}><NavIcon name="menu" />Menu</button>}
      {/* Wider screens: shows or hides the navigator (a drawer between 651px and 1100px). */}
      {workspace && !bare && <button type="button" className="quiet nav-collapse" aria-controls="workspace-nav" aria-expanded={!collapsed}
        {...tip(collapsed ? "Show sidebar" : "Hide sidebar")} onClick={toggleCollapsed}><MenuIcon /><span className="visually-hidden">Sidebar</span></button>}
      <a className="brand" href={href({ workspace: workspace?.id })} onClick={(event) => { if (workspace) follow(event, { workspace: workspace.id }); }}><span className="mark" aria-hidden="true">S</span>Schoty</a>
      {/* Without a navigator (no workspace open, or access refused or ended) the switcher stays in the top bar. */}
      {(!workspace || bare) && workspaces && workspaces.length > 0 && <WorkspaceSwitcher workspaces={workspaces} current={workspace} />}
      {workspace && !bare && <ScopeContext value={{ user: user.id, workspace: workspace.id, role: workspace.role, projects: [] }}><SearchBox key={workspace.id} onCommands={openPalette} /></ScopeContext>}
      {/* New issue comes here while the navigator is hidden (Shortcuts), at the bar's end beside the account (Fitts's law). */}
      {workspace && !bare && <div ref={setCreateSlot} className="toolbar-create" />}
      <nav aria-label="Account" className="toolbar-actions">
        {workspace && !refused && <StreamIndicator />}
        {!accountInNav && <div className="toolbar-account">{!workspace || bare || arrived ? account : <AccountOutline />}</div>}
      </nav>
    </header>
    <Alert>{action.error}</Alert>
    <div className="workspace-layout" style={{ "--navigator-width": collapsed ? "0px" : `${sidebar}px` } as CSSProperties}>
      {workspace && refused ? <TwoFactorRequired user={user.id} workspace={workspace} recheck={() => workspaceList.refetch()} /> : workspace ? <ShellContents key={`${user.id}:${workspace.id}`} user={user} workspace={workspace}
        layout={{ onFilled, navOpen, collapsed, overlay, palette, closePalette, theme, setTheme, version, dismiss: drawerOpen ? () => { setDrawerAt(undefined); } : undefined, sidebar: Number(sidebar),
          setSidebar: (next) => { setSidebar(String(next)); }, badge: <WorkspaceBadge workspaces={workspaces ?? []} current={workspace} />, account: accountInNav && account, signOut,
          navShown: narrow ? navOpen : !collapsed, createSlot, notice }} /> :
        <main className="workspace-main" id="main-content">
          {notice}
          {!workspaces ? <><h1>Workspaces</h1><LoadFailed what="Your workspaces" error={workspaceList.error} onRetry={() => workspaceList.refetch()} busy={workspaceList.isFetching} /></> :
            workspaces.length === 0 ? <>
              <h1>Get started</h1>
              {/* The way to a first issue in three steps, the first under way (goal-gradient effect), with a name filled in (Tesler's law). */}
              <Steps steps={firstRunSteps} current={0} label="Getting started" />
              <p>You haven’t joined a workspace. Create one below, or <a href="/invite">accept an invitation</a>.</p>
              <CreateWorkspace suggested={`${user.displayName.trim().split(/\s+/u)[0] ?? "My"}’s workspace`} />
            </> :
              <WorkspaceNotAvailable workspaces={workspaces} />}
        </main>}
    </div>
  </div>;
  return <QueryClientProvider client={client}>
    {workspace && !refused ? <RealtimeProvider key={`${user.id}:${workspace.id}`} user={user.id} workspace={workspace.id} onRevoked={() => { setRevokedIn(workspace.id); }}>{shell}</RealtimeProvider> : shell}
  </QueryClientProvider>;
}

/**
 * The tab's session ended (A01-1): a sign-in link that comes back to this address, and every text typed here and not
 * saved, to copy before leaving (A09-3). An unsent New issue is kept on this device and comes back with the dialog.
 */
export function SessionEnded({ title = "Your session ended" }: { title?: string }) {
  const [texts] = useState(unsentTexts);
  const next = safeNext(location.pathname + location.search);
  return <AuthFrame title={title}>
    <p role="alert">You were signed out, for example from another tab or device, or your session expired. Sign in again to go on where you were.</p>
    <p><a className="button" href={"/login?" + new URLSearchParams({ next }).toString()}>Sign in again</a></p>
    <UnsentTexts texts={texts} />
  </AuthFrame>;
}

/**
 * On a phone the top bar scrolls away with the page, so a long list keeps the whole screen; scrolling up brings it back over
 * the page, so Menu and search are never a long scroll away (P02-022). Not while typing: a page that scrolls to keep the
 * caret in view would cover it.
 */
function useRevealOnScrollUp(bar: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const element = bar.current;
    if (!element || !on) return;
    let last = scrollY;
    const scroll = () => {
      const by = scrollY - last;
      if (Math.abs(by) < 8 && scrollY > 0) return;
      last = scrollY;
      const typing = document.activeElement?.matches("input, textarea, select, [contenteditable='true']") && !element.contains(document.activeElement);
      element.toggleAttribute("data-reveal", by < 0 && scrollY > 0 && !typing);
    };
    addEventListener("scroll", scroll, { passive: true });
    return () => { removeEventListener("scroll", scroll); element.removeAttribute("data-reveal"); };
  }, [bar, on]);
}

/**
 * Whether a media query matches, kept current. "(max-width: 650px)" (as in navigator.css) is the phone layout: the Menu
 * button shows the navigator and the top bar keeps the account button.
 */
function useMedia(query: string) {
  return useSyncExternalStore((change) => {
    const list = matchMedia(query);
    list.addEventListener("change", change);
    return () => { list.removeEventListener("change", change); };
  }, () => matchMedia(query).matches);
}
