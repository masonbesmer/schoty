import { useId, useRef, useState, type ReactNode } from "react";
import { api, data, message, versionTag } from "./api.ts";
import { cardFieldLabel, cardFieldsOf, type CardField } from "./display.ts";
import { BoardViewIcon, ListViewIcon, PropertiesIcon, ViewOptionsIcon } from "./icons/board.tsx";
import { Menu, useMenuButton } from "./IssueMenu.tsx";
import { useRefresh, useScope, viewOnly, type Project, type SavedView } from "./issues.ts";
import { counted } from "./naming.ts";
import { may } from "./may.ts";
import { Popover } from "./Popover.tsx";
import { useMedia } from "./swipe.ts";
import { useScrollEdges } from "./Table.tsx";
import { href, navigate, type ProjectTab, type Route, follow } from "./route.ts";
import "./css/board.css";

/**
 * A project's "…" menu (ADR 0084), beside its name in the header and on its navigator row: Trash and Import CSV for those
 * who may change issues, and Project settings for those who administer the project (ADR 0133).
 */
export function ProjectMenu({ project }: { project: Project }) {
  const { workspace } = useScope();
  const menu = useMenuButton();
  const base = { workspace, project: project.id };
  const name = `Actions for project ${project.name}`;
  const { edit, manage } = may(project);
  const items: { label: string; to: Route }[] = [
    // The trash is for those who can restore from it; to others, and for an archived project, the server answers 404 (P07-007).
    ...(edit ? [{ label: "Trash", to: { ...base, trash: true } }, { label: "Import CSV", to: { ...base, csv: true } }] : []),
    ...(manage ? [{ label: "Project settings", to: { workspace, settings: "projects", item: project.id } }] : []),
  ];
  if (items.length === 0) return null;
  return <>
    <button {...menu.props} className="quiet menu-button project-menu" aria-label={name}>…</button>
    {menu.at && <Menu label={name} at={menu.at} trigger={menu.button} onClose={menu.close}>
      {items.map((item) => <a key={item.label} role="menuitem" tabIndex={-1} href={href(item.to)}
        onClick={(event) => { event.preventDefault(); menu.close(true); navigate(item.to); }}>{item.label}</a>)}
    </Menu>}
  </>;
}

/** `viewOnly` for a guest who may comment (R02b-32). */
const viewAndComment = "You can view and comment in this project. Ask a project manager for access to change issues.";

/**
 * Why the reader cannot change a project's issues: the project is archived (ADR 0011), with the way to restore it, or
 * they only have view access (A17-3). Nothing for those who can.
 */
export function ReadOnlyNote({ project }: { project: Project }) {
  const { workspace } = useScope();
  if (!project.archivedAt) return project.capabilities.mutateIssues ? null : <p className="muted view-note">{project.capabilities.comment ? viewAndComment : viewOnly}</p>;
  const to = { workspace, settings: "projects", item: project.id };
  return <p className="notice archived-note">{project.name} is archived: its issues can be read but not changed or commented on. A project manager can restore it in{" "}
    {project.capabilities.administer ? <a href={href(to)} onClick={(event) => { follow(event, to); }}>Settings › Projects</a> : "Settings › Projects"}.</p>;
}

/**
 * The two-row project header (ADR 0091): the first row holds `nav` (the view switcher), the `title` and, on the right, the
 * page's icon `tools` and its `actions`; the second row, when given, holds `children` (the filter bar and the page's switches).
 * The tools come after the title because each page has its own: before it they moved the project's name from tab to tab (R05-11). On a
 * phone, or a small one on its side, the first row is the title and the actions, and the switcher and tools lead the second,
 * which scrolls sideways (P15-002). `place` names the page after the title ("› Epics"); on a phone a page without a second row
 * of its own says it there, after the switcher, so its actions stand beside the title as on every other page (REV2-16).
 */
export function ViewHead({ nav, tools, title, place, actions, children, top = false }: {
  nav?: ReactNode; tools?: ReactNode; title: ReactNode; place?: ReactNode; actions?: ReactNode; children?: ReactNode;
  /** The header opens the page (a project page), so it spans the content card's top edge too. */
  top?: boolean;
}) {
  const phone = useMedia("(max-width: 650px), (max-width: 750px) and (max-height: 600px)");
  const second = useRef<HTMLDivElement>(null);
  useScrollEdges(second);
  const switches = (shown: ReactNode) => shown && <div className="view-head-tools">{shown}</div>;
  const placed = phone && !children && Boolean(nav && place);
  const below = phone && Boolean(children) || placed;
  // A header that is only a name shares its edges with the page under it (board.css).
  return <header className={`view-head${children || placed ? " two-rows" : ""}${below ? " stacked" : ""}${nav || children ? "" : " name-only"}${top ? " top" : ""}`}>
    <div className="view-head-row">
      {!below && switches(nav)}
      <div className="view-head-title">{title}{place && !placed && <><span className="view-sep" aria-hidden="true">›</span>{place}</>}</div>
      {(actions || (!below && tools)) && <div className="view-head-actions">{!below && switches(tools)}{actions}</div>}
    </div>
    {(children || placed) && <div ref={second} className="view-head-row second">{below && switches((nav ?? tools) && <>{nav}{tools}</>)}{placed && place}{children}</div>}
  </header>;
}

/**
 * What a saved view's page (not a project page) adds to the view's header (ADR 0091: the same header with the view's name and
 * no Issues · Board switcher): the "Show view as" links in the switcher's place and the page's extra actions (Export CSV).
 */
export type ViewChrome = { modes: ReactNode; extra: ReactNode };

const pageLabel: Record<ProjectTab | "trash" | "csv", string> = { board: "Board", issues: "Issues", epics: "Epics", milestones: "Milestones", trash: "Trash", csv: "Import CSV" };

/**
 * A project page's header (ADR 0091): the Issues · Board switcher (a `nav` named "Project pages"), the project name as the
 * page heading with its "…" menu, "›" and the page's name (`tab-<page>`, which names the page's region), then the page's tools.
 */
export function ProjectHeader({ project, current, tools, actions, children }: {
  project: Project; current: ProjectTab | "trash" | "csv"; tools?: ReactNode; actions?: ReactNode; children?: ReactNode;
}) {
  const { workspace } = useScope();
  const base = { workspace, project: project.id };
  const views: { id: ProjectTab; label: string; icon: ReactNode; to: Route }[] = [
    { id: "issues", label: "Issues", icon: <ListViewIcon />, to: { ...base, tab: "issues" } },
    { id: "board", label: "Board", icon: <BoardViewIcon />, to: base },
  ];
  return <ViewHead top tools={tools} actions={actions}
    nav={<nav className="view-switch" aria-label="Project pages">{views.map((view) => <a key={view.id} id={`switch-${view.id}`} href={href(view.to)} data-tooltip={view.label}
      aria-label={view.label} aria-current={view.id === current ? "page" : undefined} onClick={(event) => { follow(event, view.to); }}>{view.icon}</a>)}</nav>}
    title={<>
      <h1 className="view-project">{project.name}</h1>
      <ProjectMenu project={project} />
    </>}
    place={<span className="view-page-name" id={`tab-${current}`}>{pageLabel[current]}</span>}>{children}</ViewHead>;
}

/**
 * A button at the header's right that opens a popover, which ends at the button's end edge. Its icon is not one everybody
 * knows, so where there is room it says its name beside it (Hick's law); narrower, it is a 36px icon with the name as tooltip.
 */
export function HeadButton({ label, icon, children, wide = false }: { label: string; icon: ReactNode; children: ReactNode; wide?: boolean }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" className="head-button" data-tooltip={label} aria-label={label} popoverTarget={`${id}-pop`}>{icon}<span className="head-button-text" aria-hidden="true">{label}</span></button>
    <Popover id={`${id}-pop`} anchor={button} align="end" label={label} className={`head-pop${wide ? " wide" : ""}`}>{children}</Popover>
  </>;
}

/** The "View options" button (ADR 0084's popover: sort, grouping, display, Save as view…), drawn as a header icon button. */
export const ViewOptions = ({ children }: { children: ReactNode }) =>
  <HeadButton label="View options" icon={<ViewOptionsIcon />} wide><div className="view-options">{children}</div></HeadButton>;

/**
 * A view's display and a way to save a change to it with If-Match. A change shows at once and goes back if the server
 * refuses it (P06-011); one made while another is being saved is sent after it, so no click is lost.
 */
function useDisplay(view: SavedView) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const [draft, setDraft] = useState<SavedView["display"]>();
  const [error, setError] = useState<string>();
  const next = useRef<SavedView["display"]>(undefined);
  const saving = useRef(false);
  const send = async () => {
    let { version } = view;
    while (next.current && view.query) {
      const display = next.current;
      next.current = undefined;
      try {
        version = data(await api.PUT("/workspaces/{workspace}/views/{view}", {
          params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(version) } },
          body: { name: view.name, scope: view.scope, ...(view.scopeId && { scopeId: view.scopeId }), query: view.query, display },
        })).version;
      } catch (failure) {
        next.current = undefined;
        setError(message(failure));
      }
      await refresh();
    }
  };
  const save = (display: SavedView["display"]) => {
    setDraft(display);
    setError(undefined);
    next.current = display;
    if (saving.current) return;
    saving.current = true;
    void send().finally(() => { saving.current = false; setDraft(undefined); });
  };
  return { display: draft ?? view.display, save, error };
}

export const hideClosedChoices = [1, 7, 14, 30, 90] as const;

/** "1 day", "7 days". */
const daysText = (n: number) => counted(n, "day");

/** What a board's hiding options leave out, said under its header (ADR 0112, ADR 0119); undefined when nothing is hidden. */
export function hiddenNote(display: SavedView["display"]): string | undefined {
  const days = display.hideClosedAfterDays;
  const released = display.hideReleased === true;
  if (!days && !released) return undefined;
  const which = days && released ? `closed more than ${daysText(days)} ago or in a released milestone` : days ? `closed more than ${daysText(days)} ago` : "in a released milestone";
  return `Done and Canceled issues ${which} are hidden.`;
}

/**
 * A board's "Hide Done and Canceled" display option (ADR 0112): cards closed more than the chosen number of days ago leave the
 * board for everyone who sees it. In View options, for those who may edit a view whose query they can read.
 */
export function HideClosed({ view }: { view: SavedView }) {
  const { display, save, error } = useDisplay(view);
  const days = display.hideClosedAfterDays;
  const choices = days && !(hideClosedChoices as readonly number[]).includes(days) ? [...hideClosedChoices, days] : hideClosedChoices;
  return <>
    <label className="field"><span>Hide Done and Canceled</span>
      <select aria-label="Hide Done and Canceled" value={days ?? ""} onChange={(event) => {
        const next = { ...display };
        if (event.target.value) next.hideClosedAfterDays = Number(event.target.value); else delete next.hideClosedAfterDays;
        save(next);
      }}>
        <option value="">Never</option>
        {choices.map((n) => <option key={n} value={n}>Closed more than {daysText(n)} ago</option>)}
      </select>
    </label>
    {/* A release empties the Done column at once, whatever the age (ADR 0119, A17-7). */}
    <label className="check"><input type="checkbox" checked={display.hideReleased === true} onChange={(event) => {
      const next = { ...display };
      if (event.target.checked) next.hideReleased = true; else delete next.hideReleased;
      save(next);
    }} /> Also hide those of released milestones</label>
    {error && <p className="notice error" role="alert">{error}</p>}
  </>;
}

/**
 * Card properties (ADR 0091): one switch per card field, saved to the view with If-Match. Only for
 * those who may edit a view whose query they can read.
 */
export function CardProperties({ view }: { view: SavedView }) {
  const { display, save, error } = useDisplay(view);
  const fields = cardFieldsOf(display);
  const set = (cardFields: CardField[] | undefined) => {
    const next = { ...display };
    if (cardFields) next.cardFields = cardFields; else delete next.cardFields;
    save(next);
  };
  return <HeadButton label="Card properties" icon={<PropertiesIcon />}>
    <div className="card-props">
      <button type="button" className="quiet restore" aria-disabled={!display.cardFields}
        onClick={() => { if (display.cardFields) set(undefined); }}>Restore defaults</button>
      {(Object.keys(cardFieldLabel) as CardField[]).map((field) => <label key={field} className="switch-row">
        <span>{cardFieldLabel[field]}</span>
        <input type="checkbox" role="switch" checked={fields.includes(field)}
          onChange={(event) => { set(event.target.checked ? [...fields, field] : fields.filter((item) => item !== field)); }} />
      </label>)}
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
  </HeadButton>;
}
