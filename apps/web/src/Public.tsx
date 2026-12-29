import type { components } from "@schoty/sdk";
import { useEffect, useState, type ReactNode } from "react";
import { shortDate } from "./dates.ts";
import { priorityLabel } from "./issues.ts";
import { StatusLozenge } from "./Badges.tsx";
import { issueCount } from "./naming.ts";
import { focusAfter, pageHeading } from "./focus.ts";
import { ErrorState } from "./ux/Result.tsx";
import { SkeletonBoard } from "./loading.tsx";
import { tip } from "./tooltip.ts";
import { TableScroll } from "./Table.tsx";
import "./css/feeds.css";

type Board = components["schemas"]["PublicBoard"];
type PublicIssue = components["schemas"]["PublicIssue"];
type State = { kind: "loading" } | { kind: "ok"; board: Board } | { kind: "not-found" } | { kind: "rate-limited" } | { kind: "error" };

/** API path of a public page (`/p/{token}`, `/p/s/{slug}`), or undefined for anything else. */
export function publicSource(path: string): string | undefined {
  const slug = /^\/p\/s\/([a-z0-9-]{3,40})$/u.exec(path)?.[1];
  if (slug) return `/api/v4/public/boards/s/${slug}`;
  const token = /^\/p\/([A-Za-z0-9_-]{1,100})$/u.exec(path)?.[1];
  return token ? `/api/v4/public/boards/${token}` : undefined;
}

/** The browser tab of a public page: the board, or what came of the link (R08b-4). */
export const publicTitle = (state: { kind: "ok"; board: Pick<Board, "name"> } | { kind: Exclude<State["kind"], "ok"> }) =>
  `${state.kind === "ok" ? state.board.name : state.kind === "not-found" ? "Board not found" : "Public board"} · Schoty`;

/**
 * Anonymous public board (ADR 0052). No app shell, session, realtime or cookies:
 * the only request is the public projection, sent without credentials.
 *
 * Laws of UX: a visitor arrives without context (paradox of the active user, Jakob's law), so the page says at once what it
 * is and who published it, and that it can only be read (mental model): the brand stands top left as on any site, the board's
 * name leads, a "Read only" tag and "Published by" sit under it. Loading draws the shape of the list; a failure says what
 * happened and offers Try again (peak-end rule).
 */
export function PublicBoardPage({ source }: { source: string | undefined }) {
  const [state, setState] = useState<State>(source ? { kind: "loading" } : { kind: "not-found" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!source) return;
    const request = new AbortController();
    fetch(source, { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: request.signal }).then(async (response) => {
      // Read every body: an unread one keeps the request open in the browser.
      if (!response.ok) await response.text();
      if (response.status === 404) setState({ kind: "not-found" });
      else if (response.status === 429) setState({ kind: "rate-limited" });
      else if (!response.ok) setState({ kind: "error" });
      else setState({ kind: "ok", board: await response.json() as Board });
    }).catch(() => { if (!request.signal.aborted) setState({ kind: "error" }); });
    return () => { request.abort(); };
  }, [source, retry]);
  const title = publicTitle(state);
  useEffect(() => { document.title = title; }, [title]);

  const again = () => {
    setState({ kind: "loading" });
    setRetry(retry + 1);
    // The button goes while the board loads; focus moves to the heading, which says what came of it (P27-005).
    focusAfter(pageHeading);
  };
  let content;
  switch (state.kind) {
    // Most shared pages are boards: their columns are drawn while it loads, so a board lands without a jump (Doherty threshold).
    case "loading": content = <><h1>Public board</h1><div className="public-skeleton"><SkeletonBoard label="Loading the board…" /></div></>; break;
    case "not-found": content = <><h1>Board not found</h1><p>This public board does not exist or is no longer shared. Ask whoever sent you the link for a new one.</p>
      <p className="muted">Public boards are read-only pages that a team shares from Schoty, its issue tracker.</p></>; break;
    // A failure says what happened, that nothing is lost, and the one way on, as everywhere in the app (similarity, peak-end rule).
    case "rate-limited": content = <><h1>Slow down</h1><ErrorState level={2} focus={false} title="Too many requests from your network" onRetry={again}>
      <p>Wait a minute, then try again. The board itself is fine.</p></ErrorState></>; break;
    case "error": content = <><h1>Public board</h1><ErrorState level={2} focus={false} title="The board could not be loaded" onRetry={again}>
      <p>Check your connection and try again.</p></ErrorState></>; break;
    case "ok": content = <>
      <div className="public-title">
        <h1>{state.board.name}</h1>
        <p className="public-meta"><span className="chip-off public-readonly">Read only</span><span className="muted">Published by {state.board.workspaceName}</span>
          <span className="muted">{issueCount(state.board.issues.length)}</span></p>
      </div>
      {state.board.issues.length === 0 ? <p>No issues are shared on this board.</p> :
        state.board.layout === "board" ? <Columns board={state.board} /> : <List board={state.board} />}
    </>;
  }
  // The brand top left, as on any site (Jakob's law); it is not a link, since a visitor has nowhere in the app to go.
  return <><header className="public-head"><span className="brand"><span className="mark" aria-hidden="true">S</span>Schoty</span></header>
    <main className="public-page" id="main-content">{content}{state.kind === "ok" && <p className="muted public-foot">Shared read-only with Schoty.</p>}</main></>;
}

const label: Record<string, string> = { key: "Key", status: "Status", priority: "Priority", labels: "Labels", startDate: "Start", dueDate: "Due", assignees: "Assignees" };

/** A date as the app writes it, with the full date in its tooltip. */
function day(value: string | undefined) {
  if (!value) return "";
  const { short, full } = shortDate(value);
  return <time dateTime={value} {...tip(full)}>{short}</time>;
}

/** What an issue shows for a field; nothing for one that is not set. */
function value(issue: PublicIssue, field: components["schemas"]["PublicationField"]): ReactNode {
  switch (field) {
    case "key": return issue.key ?? "";
    case "status": return issue.status?.name ?? "";
    case "priority": return issue.priority && issue.priority !== "none" ? priorityLabel[issue.priority] ?? issue.priority : "";
    case "labels": return (issue.labels ?? []).join(", ");
    case "startDate": return day(issue.startDate);
    case "dueDate": return day(issue.dueDate);
    case "assignees": return (issue.assignees ?? []).join(", ");
  }
}

function List({ board }: { board: Board }) {
  const fields = board.fields;
  return <TableScroll label="Issues" cards><table className="issues">
    <caption className="visually-hidden">{board.name}</caption>
    <thead><tr><th scope="col">Title</th>{fields.map((field) => <th key={field} scope="col">{label[field]}</th>)}</tr></thead>
    <tbody>{board.issues.map((issue, index) => <tr key={index}>
      <td>{issue.title}</td>{fields.map((field) => <td key={field} className={field === "key" ? "key" : field === "startDate" || field === "dueDate" ? "date" : undefined}>{field === "status" && issue.status
        ? <StatusLozenge status={issue.status}>{issue.status.name}</StatusLozenge> : value(issue, field)}</td>)}
    </tr>)}</tbody>
  </table></TableScroll>;
}

const categoryOrder = ["backlog", "todo", "active", "done", "canceled"];
const categoryRank = (status: PublicIssue["status"]) => status ? categoryOrder.indexOf(status.category) : categoryOrder.length;

function Columns({ board }: { board: Board }) {
  const columns = new Map<string, { name: string; status: PublicIssue["status"]; issues: PublicIssue[] }>();
  for (const issue of board.issues) {
    const name = issue.status?.name ?? "No status";
    // Two workflows may name different statuses alike: a column is a status, not a name (P27-006).
    const key = issue.status ? [issue.status.id, issue.status.category, name].join("\n") : "";
    const column = columns.get(key) ?? { name, status: issue.status, issues: [] };
    column.issues.push(issue);
    columns.set(key, column);
  }
  const fields = board.fields.filter((field) => field !== "status");
  // Columns follow the workflow's category order (Backlog, To do, In progress, Done, Canceled), keeping the order statuses
  // first appear in within a category, not the order issues were published in (A10-11).
  const ordered = [...columns].sort(([, a], [, b]) => categoryRank(a.status) - categoryRank(b.status));
  // The columns scroll sideways in their own area, which takes focus so the keyboard can scroll it (WCAG 2.1.1, A10-10).
  return <div className="board" role="region" aria-label="Board columns" tabIndex={0}>{ordered.map(([key, column]) =>
    <section key={key} className="column" aria-label={`${column.name} ${issueCount(column.issues.length)}`}>
      <h2 className="column-title">{column.status ? <StatusLozenge status={column.status}>{column.name}</StatusLozenge> : column.name} <span className="muted">{column.issues.length}</span></h2>
      <ul className="cards">{column.issues.map((issue, index) => <li key={index} className="card public-card">
        <span className="card-title">{issue.title}</span>
        {fields.length > 0 && <dl className="card-meta">{fields.map((field) => value(issue, field) &&
          <div key={field}><dt className={field === "startDate" || field === "dueDate" ? undefined : "visually-hidden"}>{label[field]}</dt><dd>{value(issue, field)}</dd></div>)}</dl>}
      </li>)}</ul>
    </section>)}</div>;
}
