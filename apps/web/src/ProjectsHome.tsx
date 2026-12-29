import { NavIcon } from "@schoty/design-tokens";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api, data, pages } from "./api.ts";
import { DateText } from "./Badges.tsx";
import { isWorkspaceAdmin, useKey, useScope, type Issue } from "./issues.ts";
import { follow, href, type Route } from "./route.ts";
import { useTimeZone } from "./time.ts";
import { cut, tip } from "./tooltip.ts";
import "./css/projects-home.css";
import { LoadFailed } from "./LoadFailed.tsx";
import { fill, recentIds } from "./ux/remember.ts";
import { SkeletonGrid } from "./ux/Skeleton.tsx";

type Project = ReturnType<typeof useScope>["projects"][number];
type Work = { issues: Issue[]; overdue: number };

/** Issues listed under a project before "n more in My work". */
const SHOWN = 3;

const Glyph = ({ children }: { children: ReactNode }) => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none"
  stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
const LockIcon = () => <Glyph><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></Glyph>;
const PeopleIcon = () => <Glyph><circle cx="6" cy="5.5" r="2.25" /><path d="M2.5 13c.4-2.2 1.8-3.5 3.5-3.5s3.1 1.3 3.5 3.5" />
  <path d="M10.5 3.6a2.2 2.2 0 0 1 0 4.1M11.6 9.7c1 .5 1.7 1.6 1.9 3.3" /></Glyph>;
const ClockIcon = () => <Glyph><circle cx="8" cy="8" r="5.75" /><path d="M8 4.75V8l2 1.5" /></Glyph>;
const ArrowIcon = () => <Glyph><path d="M3.5 8h9M9 4.5 12.5 8 9 11.5" /></Glyph>;

const Tile = ({ project, large }: { project: Project; large?: boolean }) =>
  <span className={large ? "projects-tile large" : "projects-tile"} aria-hidden="true">{project.key.slice(0, 1)}</span>;

function Access({ project }: { project: Project }) {
  // A word beside the icon: a padlock alone reads as "no access" to someone who has it.
  const [word, rest] = project.visibility === "private" ? ["Private", ": only people given access"] : ["Open", " to everyone in the workspace"];
  return <span className="projects-access" {...tip(word + rest)}>{project.visibility === "private" ? <LockIcon /> : <PeopleIcon />}
    {word}<span className="visually-hidden">{rest}</span></span>;
}

function Link({ to, className, label, children }: { to: Route; className?: string; label?: string; children: ReactNode }) {
  return <a className={className} href={href(to)} aria-label={label} onClick={(event) => { follow(event, to); }}>{children}</a>;
}

/** Other projects beyond this many get a filter field above them (choice overload). */
const FILTER_AFTER = 7;

/**
 * The workspace's landing page (ADR 0163): projects holding open issues assigned to the user come first, each with its
 * nearest-due issues (Pareto principle: the daily loop is the most prominent path); the other projects follow as one compact
 * row of links, those opened last on this device first, with a filter above a long row (choice overload, Hick's law).
 */
export function ProjectsHome() {
  const { workspace, role, projects } = useScope();
  const key = useKey();
  const zone = useTimeZone();
  const [opened] = useState(() => recentIds(`recent:project:${workspace}`));
  const [filter, setFilter] = useState("");
  // The same query as My work, so either page fills the other's cache.
  const dashboard = useQuery({
    queryKey: key("home", zone),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/me/dashboard", { params: { path: { workspace }, query: { timeZone: zone } }, signal })),
  });
  // Asked for beside it, though it stands last on the page (Y2-10).
  useArchivedProjects();
  const d = dashboard.data;
  const work = new Map<string, Work>();
  if (d) {
    const overdue = new Set(d.overdue.map((issue) => issue.id));
    // Already in due order: overdue, today, the next seven days, then later or undated.
    for (const issue of [...d.overdue, ...d.dueToday, ...d.upcoming, ...d.later]) {
      const entry = work.get(issue.projectId) ?? { issues: [], overdue: 0 };
      entry.issues.push(issue);
      if (overdue.has(issue.id)) entry.overdue++;
      work.set(issue.projectId, entry);
    }
  }
  const overdueIds = new Set(d?.overdue.map((issue) => issue.id));
  const busy = projects.flatMap((project) => { const entry = work.get(project.id); return entry ? [{ project, ...entry }] : []; })
    .sort((a, b) => b.overdue - a.overdue || b.issues.length - a.issues.length || a.project.name.localeCompare(b.project.name));
  // Opened lately first, then by name: the projects a person returns to are where the eye starts.
  const recency = (id: string) => { const at = opened.indexOf(id); return at < 0 ? opened.length : at; };
  const rest = projects.filter((project) => !work.has(project.id))
    .sort((a, b) => recency(a.id) - recency(b.id) || a.name.localeCompare(b.name));
  // Any case, any spacing, the key or the name (Postel's law).
  const typed = filter.trim().toLowerCase().replace(/\s+/gu, " ");
  const shown = typed ? rest.filter((project) => project.name.toLowerCase().includes(typed) || project.key.toLowerCase().startsWith(typed.replace(/[\s-]/gu, ""))) : rest;
  const create = { workspace, settings: "projects" };
  const myWork = { workspace, page: "home" as const };

  return <div className="projects-home page-column">
    <header className="projects-head">
      <div className="projects-title"><h1>Projects</h1><span className="projects-count">{projects.length}</span></div>
      {isWorkspaceAdmin(role) && <Link to={create} className="button secondary"><NavIcon name="plus" />New project</Link>}
    </header>
    {dashboard.error && <LoadFailed what="Your assigned issues" error={dashboard.error} busy={dashboard.isFetching} onRetry={dashboard.refetch} />}
    {/* Shaped like the panels that come (Doherty threshold): nothing moves when they arrive. */}
    {!d && !dashboard.error ? <SkeletonGrid label="Loading your work…" count={2} minWidth="24rem" /> : <>
      {/* Nothing assigned: say so plainly and point to where the day starts, instead of leaving the place empty (Flow). */}
      {d && busy.length === 0 && <p className="projects-idle muted">Nothing open is assigned to you. <Link to={myWork}>My work</Link> shows what is due, what you follow and what agents wait for.</p>}
      {busy.length > 0 && <section aria-labelledby="projects-busy">
        <h2 id="projects-busy" className="projects-group">Where your work is</h2>
        <ul className="projects-busy">{busy.map(({ project, issues, overdue }) => {
          const more = issues.length - SHOWN;
          return <li key={project.id} className="projects-panel">
            <div className="projects-panel-head">
              <Tile project={project} large />
              <div className="projects-panel-name">
                <h3><Link to={{ workspace, project: project.id }} className="projects-panel-link">
                  <span className="visually-hidden">{project.key} </span>{project.name}</Link></h3>
                <p className="projects-load"><span className="count">{issues.length}</span> assigned to you
                  {overdue > 0 && <> · <span className="projects-overdue"><ClockIcon /><span className="count">{overdue}</span> overdue</span></>}</p>
              </div>
              <span className="projects-go"><ArrowIcon /></span>
            </div>
            <ul className="projects-issues" aria-label={`Your issues in ${project.name}`}>{issues.slice(0, SHOWN).map((issue) => {
              const late = overdueIds.has(issue.id);
              return <li key={issue.id}><Link to={{ workspace, issue: issue.key }}>
                <span className="projects-issue-key">{issue.key}</span>{" "}<span className="projects-issue-title" {...cut(issue.title)}>{issue.title}</span>{" "}
                {issue.dueDate && <span className={late ? "projects-due late" : "projects-due"}>{late && <ClockIcon />}
                  <span className="visually-hidden">{late ? "Overdue, due " : "Due "}</span><DateText value={issue.dueDate} /></span>}
              </Link></li>;
            })}</ul>
            {more > 0 && <p className="projects-more"><Link to={myWork}>{more} more in My work</Link></p>}
          </li>;
        })}</ul>
      </section>}
      {rest.length > 0 && <section aria-labelledby="projects-rest">
        <div className="projects-rest-head">
          <h2 id="projects-rest" className="projects-group">{busy.length > 0 ? "Other projects" : dashboard.error ? "Projects" : "All projects"}</h2>
          {rest.length > FILTER_AFTER && <input className="projects-filter" aria-label="Filter projects" placeholder="Filter by name or key" value={filter}
            {...fill.search()} onChange={(event) => { setFilter(event.target.value); }} onKeyDown={(event) => { if (event.key === "Escape" && filter) { event.preventDefault(); setFilter(""); } }} />}
        </div>
        {shown.length === 0 && <p className="muted" role="status">No project matches “{filter.trim()}”. <button type="button" className="link" onClick={() => { setFilter(""); }}>Show all projects</button></p>}
        <ul className="projects-rest">{shown.map((project) => <li key={project.id}>
          <Link to={{ workspace, project: project.id }}>
            <Tile project={project} /><span className="projects-key">{project.key}</span>{" "}<span className="projects-rest-name">{project.name}</span>
          </Link>
          <Access project={project} />
        </li>)}</ul>
      </section>}
      <ArchivedProjects />
    </>}
  </div>;
}

function useArchivedProjects() {
  const { workspace } = useScope();
  return useQuery({
    queryKey: useKey()("projects", "archived"),
    queryFn: async ({ signal }) => (await pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects", {
      params: { path: { workspace }, query: { includeArchived: true, ...(cursor && { cursor }) } }, signal,
    })))).filter((project) => project.archivedAt),
  });
}

/** Archived projects the reader can still open, read-only (ADR 0011): folded, last, and only where there are any (P19-002). */
function ArchivedProjects() {
  const { workspace } = useScope();
  const archived = useArchivedProjects().data ?? [];
  if (archived.length === 0) return null;
  return <details className="projects-archived">
    <summary>Archived projects <span className="projects-count">{archived.length}</span></summary>
    <ul className="projects-rest">{archived.map((project) => <li key={project.id}>
      <Link to={{ workspace, project: project.id }}>
        <Tile project={project} /><span className="projects-key">{project.key}</span>{" "}<span className="projects-rest-name">{project.name}</span>
      </Link>
      <Access project={project} />
    </li>)}</ul>
  </details>;
}
