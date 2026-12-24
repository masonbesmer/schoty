import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api, data, message } from "./api.ts";
import { StatusLozenge } from "./Badges.tsx";
import { focusNext } from "./focus.ts";
import { Alert } from "./forms.tsx";
import { useKey, useScope } from "./issues.ts";
import { counted } from "./naming.ts";
import { chord } from "./keyboard.ts";
import { EmptyState } from "./EmptyState.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { Loading, PageLoading } from "./loading.tsx";
import { follow, href, navigate, useRoute } from "./route.ts";
import { marked, maxSearch, resultRoute, searchable, type SearchResult } from "./search.ts";
import { tip } from "./tooltip.ts";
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

/**
 * Toolbar search with live suggestions; `onCommands` adds the ⌘K hint that opens the command palette (ADR 0133, discoverability).
 * The suggestions are a listbox driven from the field: the arrows move, Enter opens the active one, Escape closes the list.
 * Enter with none active opens the full grouped results.
 */
export function SearchBox({ onCommands }: { onCommands?: (() => void) | undefined } = {}) {
  const { workspace, user } = useScope();
  const key = useKey();
  const route = useRoute();
  const [text, setText] = useState(route.q ?? "");
  const [debounced, setDebounced] = useState(text);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // The field says what the results page shows, however it was opened: the palette, Back, a link (P03-005).
  const [shown, setShown] = useState(route.q);
  if (shown !== route.q) { setShown(route.q); setText(route.q ?? ""); }
  const id = useId();
  useEffect(() => {
    const timer = setTimeout(() => { setDebounced(text); }, 200);
    return () => { clearTimeout(timer); };
  }, [text]);
  const { q, problem } = searchable(debounced);
  const suggestions = useQuery({
    queryKey: key("search", q, 8),
    enabled: open && !problem,
    staleTime: 10_000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/search", { params: { path: { workspace }, query: { q, limit: 8 } }, signal })).items,
  });
  const listed = open && !searchable(text).problem && !problem;
  const items = listed ? suggestions.data ?? [] : [];
  const current = items[active];
  const close = () => { setOpen(false); setActive(-1); };
  const pick = (item: SearchResult) => { close(); navigate(resultRoute(route, workspace, item, user)); };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    // A key that confirms a candidate of an input method is the input method's.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!open) { setOpen(true); return; }
      if (items.length === 0) return;
      event.preventDefault();
      // From the last one back to the field itself, where Enter opens all results.
      const places = items.length + 1;
      const next = (active + 1 + (event.key === "ArrowDown" ? 1 : -1) + places) % places - 1;
      setActive(next);
      document.getElementById(`${id}-${String(next)}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && current) { event.preventDefault(); pick(current); }
    // Only the list closes; the next Escape clears the field.
    else if (event.key === "Escape" && listed) { event.preventDefault(); close(); }
  };
  return <form role="search" className="search" onSubmit={(event) => {
    event.preventDefault();
    if (!searchable(text).problem) { close(); navigate({ workspace, q: text.trim() }); }
  }}>
    <label className="visually-hidden" htmlFor={`${id}-input`}>Search</label>
    <span className="search-icon" aria-hidden="true"><NavIcon name="search" /></span>
    <input id={`${id}-input`} type="search" placeholder="Search issues, projects, people" value={text} maxLength={maxSearch} autoComplete="off"
      role="combobox" aria-expanded={items.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list"
      aria-activedescendant={current && `${id}-${String(active)}`} onKeyDown={keys}
      onChange={(event) => { setText(event.target.value); setOpen(true); setActive(-1); }} onFocus={() => { setOpen(true); }} onBlur={close} />
    {onCommands && <button type="button" className="search-commands" aria-keyshortcuts="Control+K Meta+K" {...tip("Commands")}
      onClick={onCommands}><span className="visually-hidden">Commands</span><kbd aria-hidden="true">{commandsKey}</kbd></button>}
    {listed && <div className="suggestions">
      {/* A press on the list leaves the focus, and so the list, where it is. */}
      <ul id={`${id}-list`} role="listbox" aria-label="Suggestions" hidden={items.length === 0} onMouseDown={(event) => { event.preventDefault(); }}>
        {items.map((item, at) => <li key={`${item.kind}:${item.id}`} id={`${id}-${String(at)}`} role="option" aria-selected={at === active} onClick={() => { pick(item); }}>
          <span className="suggestion-kind">{groups.find((group) => group.kind === item.kind)?.one}</span>{" "}
          {item.key && <><code>{item.key}</code>{" "}</>}<span className="suggestion-name">{item.name}</span>
          {place(item) && <>{" "}<span className="muted">{place(item)}</span></>}
        </li>)}
      </ul>
      {suggestions.isError ? <p role="status" className="suggestions-note error">Search failed: {message(suggestions.error)}</p>
        : suggestions.isPending ? <Loading className="suggestions-note">Searching…</Loading>
        : items.length === 0 && <p role="status" className="suggestions-note muted">Nothing matches.</p>}
    </div>}
  </form>;
}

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
  if (problem) {
    return <p className="page-column">{problem === "empty" ? "Type what to look for in the search field." : `This search is too long: use at most ${String(maxSearch)} characters.`}</p>;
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
    {results.isPending && <PageLoading>Searching…</PageLoading>}
    {results.data && items.length === 0 && <EmptyState icon="search" title="Nothing matches.">
      Search looks at issue keys and numbers, titles, descriptions and comments, and at project, label and people names.</EmptyState>}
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
    {results.hasNextPage && <button type="button" className="secondary" aria-disabled={results.isFetchingNextPage} aria-busy={results.isFetchingNextPage}
      onClick={() => { if (!results.isFetchingNextPage) void more(); }}>{results.isFetchingNextPage ? "Loading…" : "Load more"}</button>}
  </section>;
}
