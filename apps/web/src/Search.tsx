import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api, data, message } from "./api.ts";
import { StatusLozenge } from "./Badges.tsx";
import { namedIssue } from "./commands.ts";
import { focusNext } from "./focus.ts";
import { Alert } from "./forms.tsx";
import { useKey, useScope } from "./issues.ts";
import { counted } from "./naming.ts";
import { chord } from "./keyboard.ts";
import { EmptyState } from "./EmptyState.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { Loading } from "./loading.tsx";
import { follow, href, navigate, useRoute } from "./route.ts";
import { marked, maxSearch, resultRoute, searchable, searchEscape, type SearchResult } from "./search.ts";
import { tip } from "./tooltip.ts";
import { Button, buttonClass } from "./ux/Button.tsx";
import { useRecent } from "./ux/remember.ts";
import { SkeletonList } from "./ux/Skeleton.tsx";
import { NavIcon } from "@schoty/design-tokens";
import "./css/search.css";

const groups: { kind: SearchResult["kind"]; title: string; one: string }[] = [
  { kind: "issue", title: "Issues", one: "Issue" }, { kind: "project", title: "Projects", one: "Project" },
  { kind: "label", title: "Labels", one: "Label" }, { kind: "user", title: "People", one: "Person" },
];

/** The palette's shortcut as this device writes it. */
export const commandsKey = chord("Ctrl K");

/** Where a label belongs, so labels of the same name can be told apart (P03-003). */
const place = (item: SearchResult) => item.kind === "label" ? item.projectName ?? "Every project" : undefined;

/** One row of the suggestions: an issue named by its key, a recent search, a result, or the row that forgets the recent searches. */
type Row = { id: string; kind: "key"; key: string } | { id: string; kind: "recent"; text: string } | { id: string; kind: "result"; item: SearchResult } | { id: string; kind: "forget" };

/**
 * Toolbar search with live suggestions; `onCommands` adds the ⌘K hint that opens the command palette (ADR 0133, discoverability).
 * The suggestions are a listbox driven from the field: the arrows move, Enter opens the active one, Escape closes the list.
 * Enter with none active opens the full grouped results.
 *
 * Laws of UX: an empty field lists the last searches made here (working memory, recognition over recall); an issue key typed in
 * any form ("atl 12", "#ATL-12", a pasted link) is the first row and the one Enter opens (Postel's law, Hick's law: one
 * recommended choice); the list waits 150ms after a key and keeps the last results meanwhile, so it answers well within 400ms
 * without flickering (Doherty threshold); and a search that finds nothing says what to try next (peak-end rule).
 */
export function SearchBox({ onCommands }: { onCommands?: (() => void) | undefined } = {}) {
  const { workspace, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const route = useRoute();
  const [text, setText] = useState(route.q ?? "");
  const [debounced, setDebounced] = useState(text);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [recent, remember, forget] = useRecentSearches(workspace);
  // The field says what the results page shows, however it was opened: the palette, Back, a link (P03-005).
  const [shown, setShown] = useState(route.q);
  if (shown !== route.q) { setShown(route.q); setText(route.q ?? ""); }
  // Every search that reached the results page, however it got there, is offered again.
  useEffect(() => { if (route.q && !searchable(route.q).problem) remember(route.q.trim()); }, [route.q, remember]);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => { setDebounced(text); }, 150);
    return () => { clearTimeout(timer); };
  }, [text]);
  const { q, problem } = searchable(debounced);
  const suggestions = useQuery({
    queryKey: key("search", q, 8),
    enabled: open && !problem,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/search", { params: { path: { workspace }, query: { q, limit: 8 } }, signal })).items,
  });
  const typed = searchable(text);
  const listed = open && !typed.problem && !problem;
  const remembering = open && !text.trim() && recent.length > 0;
  // The navigator's list of projects, already read: the key of an issue is known to be one without asking the server.
  const projects = client.getQueryData<{ id: string; key: string }[]>(key("projects")) ?? [];
  const named = open && !typed.problem ? namedIssue(text, projects, route.project) : undefined;
  const items = listed ? suggestions.data ?? [] : [];
  const rows: Row[] = remembering
    ? [...recent.map((search): Row => ({ id: `recent:${search}`, kind: "recent", text: search })), { id: "forget", kind: "forget" }]
    : [...(named?.exact ? [{ id: `key:${named.key}`, kind: "key" as const, key: named.key }] : []), ...items.map((item): Row => ({ id: `${item.kind}:${item.id}`, kind: "result", item }))];
  // An issue named by its key is chosen until the arrows choose another row.
  const at = active >= 0 ? active : rows[0]?.kind === "key" ? 0 : -1;
  const current = rows[at];
  const close = () => { setOpen(false); setActive(-1); };
  const pick = (row: Row) => {
    if (row.kind === "forget") { forget(); setActive(-1); return; }
    close();
    if (row.kind === "recent") { setText(row.text); navigate({ workspace, q: row.text }); return; }
    // What was typed to find a result is offered again; a key is no search to repeat.
    if (typed.q && row.kind === "result") remember(typed.q);
    navigate(row.kind === "key" ? { ...route, workspace, issue: row.key } : resultRoute(route, workspace, row.item, user));
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    // A key that confirms a candidate of an input method is the input method's.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!open) { setOpen(true); return; }
      if (rows.length === 0) return;
      event.preventDefault();
      // From the last one back to the field itself, where Enter opens all results.
      const places = rows.length + 1;
      const next = (at + 1 + (event.key === "ArrowDown" ? 1 : -1) + places) % places - 1;
      setActive(next);
      document.getElementById(`${id}-${String(next)}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && current) { event.preventDefault(); pick(current); }
    // Only the list closes; the next Escape clears the field. Both are this handler's in every browser: the default is
    // prevented, as Chrome and Safari would otherwise empty a search field on the first Escape themselves.
    else if (event.key === "Escape") {
      const step = searchEscape({ open, rows: rows.length, text });
      if (step) event.preventDefault();
      if (step === "close") close();
      else if (step === "clear") { setText(""); setActive(-1); }
    }
  };
  // The clear button (Fitts's law: a whole target, not the browser's own small cross): empties the field and leaves focus in it.
  const clear = () => { setText(""); setActive(-1); field.current?.focus(); setOpen(true); };
  const waiting = suggestions.isPending || (suggestions.isPlaceholderData && suggestions.isFetching);
  return <form role="search" className="search" onSubmit={(event) => {
    event.preventDefault();
    if (!typed.problem) { close(); navigate({ workspace, q: typed.q }); }
  }}>
    <label className="visually-hidden" htmlFor={`${id}-input`}>Search</label>
    <span className="search-icon" aria-hidden="true"><NavIcon name="search" /></span>
    <input ref={field} id={`${id}-input`} type="search" placeholder="Search issues, projects, people" value={text} maxLength={maxSearch} autoComplete="off"
      role="combobox" aria-expanded={rows.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" aria-keyshortcuts="/"
      aria-activedescendant={current && `${id}-${String(at)}`} onKeyDown={keys}
      onChange={(event) => { setText(event.target.value); setOpen(true); setActive(-1); }} onFocus={() => { setOpen(true); }} onBlur={close} />
    <span className="search-end">
      {text && <button type="button" className="quiet icon-only search-clear" aria-keyshortcuts="Escape" {...tip("Clear search", "Esc")} onClick={clear}>
        <span className="visually-hidden">Clear search</span>
        <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"
          focusable="false"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>
      </button>}
      {onCommands && <button type="button" className="search-commands" aria-keyshortcuts="Control+K Meta+K" {...tip("Commands")}
        onClick={onCommands}><span className="visually-hidden">Commands</span><kbd aria-hidden="true">{commandsKey}</kbd></button>}
    </span>
    {(listed || remembering || (open && rows.length > 0)) && <div className="suggestions">
      {/* A press on the list leaves the focus, and so the list, where it is. */}
      <div id={`${id}-list`} role="listbox" aria-label="Suggestions" hidden={rows.length === 0} onMouseDown={(event) => { event.preventDefault(); }}>
        {remembering ? <div role="group" aria-label="Recent searches">
          <div className="menu-heading" aria-hidden="true">Recent searches</div>
          {rows.map((row, index) => <SuggestionRow key={row.id} row={row} id={`${id}-${String(index)}`} selected={index === at} onPick={pick} />)}
        </div> : rows.map((row, index) => <SuggestionRow key={row.id} row={row} id={`${id}-${String(index)}`} selected={index === at} onPick={pick} />)}
      </div>
      {listed && !remembering && (suggestions.isError ? <p role="status" className="suggestions-note error">Search failed: {message(suggestions.error)}</p>
        : waiting && items.length === 0 ? <Loading className="suggestions-note">Searching…</Loading>
        : rows.length === 0 && <p role="status" className="suggestions-note muted">Nothing matches “{q}”. Try fewer or other words, or an issue key such as ABC-12.</p>)}
    </div>}
  </form>;
}

function SuggestionRow({ row, id, selected, onPick }: { row: Row; id: string; selected: boolean; onPick: (row: Row) => void }) {
  const props = { id, role: "option", "aria-selected": selected, onClick: () => { onPick(row); } } as const;
  if (row.kind === "key") return <div {...props} className="suggestion-key"><span className="suggestion-kind">Open</span> <code>{row.key}</code> <span className="suggestion-name">Go straight to this issue</span></div>;
  if (row.kind === "recent") return <div {...props} className="suggestion-recent"><span className="suggestion-kind" aria-hidden="true"><NavIcon name="search" /></span><span className="suggestion-name">{row.text}</span></div>;
  if (row.kind === "forget") return <div {...props} className="suggestion-forget"><span className="suggestion-name">Clear recent searches</span></div>;
  const { item } = row;
  return <div {...props}>
    <span className="suggestion-kind">{groups.find((group) => group.kind === item.kind)?.one}</span>{" "}
    {item.key && <><code>{item.key}</code>{" "}</>}<span className="suggestion-name">{item.name}</span>
    {place(item) && <>{" "}<span className="muted">{place(item)}</span></>}
  </div>;
}

/** The last searches made in this workspace on this device, newest first, and the ways to add one and to forget them all. */
const useRecentSearches = (workspace: string) => useRecent(`recent:search:${workspace}`, 5);

const Marked = ({ text, q }: { text: string; q: string }) => marked(text, q).map((part, at) => part.match ? <mark key={at}>{part.text}</mark> : part.text);

/** The results page: everything found, grouped by kind, 50 at a time in the server's order. */
export function SearchResults({ q: asked }: { q: string }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const route = useRoute();
  const { q, problem } = searchable(asked);
  const list = useRef<HTMLDivElement>(null);
  const results = useInfiniteQuery({
    queryKey: key("search", q, "all"),
    enabled: !problem,
    staleTime: 10_000,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: { nextCursor?: string | undefined }) => page.nextCursor,
    queryFn: async ({ pageParam, signal }) => data(await api.GET("/workspaces/{workspace}/search", {
      params: { path: { workspace }, query: { q, limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal })),
  });
  // No dead end (Flow, Postel's law): an empty search leads to the field, a long one offers to search its first characters.
  if (problem) {
    const shorter = Array.from(q).slice(0, maxSearch).join("").trim();
    return <div className="page-column">{problem === "empty"
      ? <EmptyState icon="search" title="Type what to look for in the search field."
        action={<button type="button" className="secondary" onClick={focusSearchField}>Go to the search field</button>} />
      : <EmptyState icon="search" title={`This search is too long: use at most ${String(maxSearch)} characters.`}
        action={<a className={buttonClass("secondary")} href={href({ workspace, q: shorter })} onClick={(event) => { follow(event, { workspace, q: shorter }); }}>
          Search the first {maxSearch} characters</a>} />}</div>;
  }
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const total = results.data?.pages[0]?.total ?? 0;
  const more = async () => {
    const before = new Set(items.map((item) => item.id));
    // Like the issue lists: focus goes to the first result that was not there before.
    const moveOn = focusNext(() => [...list.current?.querySelectorAll<HTMLElement>("[data-result]") ?? []].find((link) => !before.has(link.dataset.result ?? "")));
    await results.fetchNextPage();
    moveOn();
  };
  // One kind found: its heading says nothing the page's own does not, so it is only read out (R01-6).
  const kinds = groups.filter(({ kind }) => items.some((item) => item.kind === kind)).length;
  return <section aria-labelledby="search-title" className="search-results page-column">
    {/* The count shares the heading's line: one line of chrome before the results, not two. */}
    <div className="search-head">
      <h2 id="search-title">Results for “{q}”</h2>
      {results.data && items.length > 0 && <p className="muted" role="status">
        {items.length < total ? `Showing ${String(items.length)} of ${String(total)} results` : counted(total, "result")}</p>}
    </div>
    {results.error && !results.data && <LoadFailed what="The search results" error={results.error} onRetry={() => void results.refetch()} busy={results.isFetching} />}
    {results.error && results.data && <Alert>{message(results.error)}</Alert>}
    {/* Shaped like the rows that come (Doherty threshold): nothing moves when they do. */}
    {results.isPending && <SkeletonList label="Searching…" rows={6} tall />}
    {/* What search looks at, what to try, and one way on (peak-end rule, paradox of the active user). */}
    {results.data && items.length === 0 && <EmptyState icon="search" title="Nothing matches."
      action={<a className={buttonClass("secondary")} href={href({ workspace, page: "issues" })} onClick={(event) => { follow(event, { workspace, page: "issues" }); }}>Browse all issues</a>}>
      Search looks at issue keys and numbers, titles, descriptions and comments, and at project, label and people names. Check the spelling, try fewer words, or filter All issues instead.</EmptyState>}
    <div ref={list}>
      {groups.map(({ kind, title }) => {
        const found = items.filter((item) => item.kind === kind);
        return found.length > 0 && <section key={kind} aria-label={title} className="result-group">
          <h3 className={kinds === 1 ? "visually-hidden" : undefined}>{title}</h3>
          <ul className="records">{found.map((item) => {
            const to = resultRoute(route, workspace, item, user);
            const project = kind === "issue" ? item.projectName : place(item);
            return <li key={item.id} data-issue={kind === "issue" ? item.id : undefined}>
              <a className="link" data-result={item.id} href={href(to)} onClick={(event) => { follow(event, to); }}>
                {item.key && <code>{item.key}</code>}<span><Marked text={item.name} q={q} /></span></a>
              {(item.status || project) && <span className="result-facts">
                {item.status && <StatusLozenge status={item.status}>{item.status.name}</StatusLozenge>}
                {project && <span className="muted">{project}</span>}</span>}
              {item.snippet && <p className="muted"><Marked text={item.snippet} q={q} /></p>}
            </li>;
          })}</ul>
        </section>;
      })}
    </div>
    {/* The list goes on, and says by how much (Zeigarnik effect). */}
    {results.hasNextPage && <Button variant="secondary" busy={results.isFetchingNextPage} busyLabel="Loading…" onClick={() => { void more(); }}>
      Show {Math.max(1, Math.min(50, total - items.length))} more</Button>}
  </section>;
}

/** Puts the caret in the top bar's search field (the "/" key, and the way on from an empty search). */
export function focusSearchField() {
  const field = document.querySelector<HTMLInputElement>(".toolbar .search input[type='search']");
  field?.focus();
  field?.select();
}
