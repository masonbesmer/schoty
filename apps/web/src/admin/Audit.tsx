import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState } from "react";
import { api, data, pages } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { useMembers } from "./Access.tsx";
import { Stays, useStill } from "../keep.tsx";
import { useStands } from "../settled.ts";
import { useFirstLoad } from "./firstLoad.ts";
import { detailLines, shortId, unnamedActor } from "./auditText.ts";
import { formatDateTime, fromZonedInput, useTimeZone } from "../time.ts";
import { Loading, PageLoading } from "../loading.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { TableScroll } from "../Table.tsx";
import { LoadMore } from "../LoadMore.tsx";
import { announce } from "../announce.tsx";
import { focusAfter } from "../focus.ts";

type Page = components["schemas"]["AuditEventPage"];
type Filters = { actor?: string; action?: string; targetType?: string; from?: string; to?: string };

const commonTargetTypes = ["issue", "project", "workspace", "workspace_membership", "workspace_invite", "view", "field", "user"];

/** A datetime-local value (in the display time zone, ADR 0095) as an RFC 3339 instant. */
const instant = (local: string) => local ? fromZonedInput(local) : undefined;

/** A stored name ("project.recurrence_deleted") that takes a new line between its words, not inside one. */
const Name = ({ text }: { text: string }) => text.split(/(?<=[._])/u).map((part, at) => <Fragment key={at}>{at > 0 && <wbr />}{part}</Fragment>);

/** The end of a long id; the whole of it on hover. */
const Id = ({ id }: { id: string }) => <code title={id}>{shortId(id)}</code>;

/**
 * Settings › Audit log (ADR 0054): workspace events for owners and admins, instance
 * events for instance administrators. Details are shown as text, never as markup.
 */
export function AuditLog() {
  const { workspace, role, instanceAdmin } = useScope();
  const key = useKey();
  const workspaceAdmin = isWorkspaceAdmin(role);
  const [scope, setScope] = useState<"workspace" | "instance">(workspaceAdmin ? "workspace" : "instance");
  const [filters, setFilters] = useState<Filters>({});
  const [filterError, setFilterError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const members = useMembers(workspaceAdmin);
  // The actor filter picks a person by name (A03-9): workspace members, or for instance events everyone on the instance.
  const users = useQuery({
    queryKey: key("admin", "instance-users"),
    enabled: scope === "instance" && Boolean(instanceAdmin),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/admin/users", { params: { query: cursor ? { cursor } : {} }, signal }))),
  });
  const people = scope === "instance"
    ? (users.data ?? []).map((person) => ({ id: person.id, name: `${person.displayName} (${person.email})` }))
    : (members.data ?? []).map((member) => ({ id: member.userId, name: member.displayName }));
  const [actor, setActor] = useState("");
  const names = new Map(people.map((person) => [person.id, person.name]));
  // Collapsed on a phone, where five fields fill the first screen (P20-018).
  const [showFilters, setShowFilters] = useState(false);
  const applied = Object.keys(filters).length;
  const clear = () => {
    form.current?.reset();
    setActor("");
    setFilterError("");
    setFilters({});
    announce("Filters cleared.");
    focusAfter(() => { const toggle = document.getElementById("audit-filter-toggle"); return toggle?.offsetParent ? toggle : form.current?.querySelector("select"); });
  };
  const listed = (id: string) => people.some((person) => person.id === id);
  const zone = useTimeZone();
  const events = useInfiniteQuery({
    queryKey: key("admin", "audit", scope, filters),
    enabled: workspaceAdmin || Boolean(instanceAdmin),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page) => last.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const query = { ...filters, limit: 50, ...(pageParam && { cursor: pageParam }) };
      return scope === "instance"
        ? data(await api.GET("/admin/audit-events", { params: { query }, signal }))
        : data(await api.GET("/workspaces/{workspace}/audit-events", { params: { path: { workspace }, query }, signal }));
    },
  });
  // The rows name people from the lists above: they wait for those names instead of changing under the reader.
  const waits = useFirstLoad(events, members, users) || events.isPending;
  // The events that are there stay while those of another filter are read (ADR 0188 §11).
  const stands = useStands(!waits, events.error !== null);
  const still = useStill(waits && stands);
  const items = events.data?.pages.flatMap((page) => page.items) ?? [];
  // People who are not in the list to choose from (they left) can be picked from the first event that shows them.
  const firstOf = new Map<string, string>();
  for (const item of items) if (item.actorId && !listed(item.actorId) && !firstOf.has(item.actorId)) firstOf.set(item.actorId, item.id);
  const formerName = (id: string) => items.find((item) => item.actorId === id)?.actorDisplayName ?? `${scope === "instance" ? "Deleted account" : "Former member"} ${id.slice(-8)}`;
  // Target types seen so far, plus the common ones, offered as suggestions (A03-7).
  const targetTypes = [...new Set([...commonTargetTypes, ...items.map((item) => item.targetType).filter((type): type is string => Boolean(type))])].sort();
  if (!workspaceAdmin && !instanceAdmin) return <p className="notice">Only workspace owners and admins and instance administrators can read the audit log.</p>;

  return <section className="panel" aria-labelledby="audit-title" {...still}>
    <h2 id="audit-title">Audit log</h2>
    {workspaceAdmin && instanceAdmin && <label className="field audit-scope"><span>Events of</span>
      <select value={scope} onChange={(event) => { setScope(event.target.value === "instance" ? "instance" : "workspace"); setFilters({}); setActor(""); form.current?.reset(); }}>
        <option value="workspace">This workspace</option><option value="instance">The instance</option>
      </select></label>}
    <button type="button" id="audit-filter-toggle" className="secondary audit-filter-toggle" aria-expanded={showFilters} aria-controls="audit-filters"
      onClick={() => { setShowFilters(!showFilters); }}>Filters{applied > 0 && ` (${String(applied)})`}</button>
    <form ref={form} id="audit-filters" className="inline-form audit-filters" data-open={showFilters || undefined} onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const pick = (name: string) => val(fields, name).trim() || undefined;
      const from = instant(val(fields, "from")), to = instant(val(fields, "to"));
      // An empty range would only say "No events match." (A03-7).
      if (from && to && from >= to) { setFilterError("From must be earlier than Before."); return; }
      setFilterError("");
      setFilters(Object.fromEntries(Object.entries({
        // Actions are lower case (ADR 0054); the prefix is matched as typed, so it is lowered here.
        actor: pick("actor"), action: pick("action")?.toLowerCase(), targetType: pick("targetType"), from, to,
      }).filter(([, value]) => value !== undefined)));
    }}>
      <label className="field"><span>Actor</span><select name="actor" value={actor} onChange={(event) => { setActor(event.target.value); }}>
        <option value="">Anyone</option>
        {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        {/* Someone no longer listed (a removed member), as the events below show them. */}
        {[...new Set([...firstOf.keys(), ...actor && !listed(actor) ? [actor] : []])].map((id) => <option key={id} value={id}>{formerName(id)}</option>)}
      </select></label>
      <label className="field"><span>Action starts with</span><input name="action" maxLength={100} placeholder="plugin." /></label>
      <label className="field"><span>Target type (exact)</span><input name="targetType" maxLength={100} list="audit-target-types" placeholder="project" /></label>
      <datalist id="audit-target-types">{targetTypes.map((type) => <option key={type} value={type} />)}</datalist>
      <label className="field"><span>From</span><input name="from" type="datetime-local" /></label>
      <label className="field"><span>Before</span><input name="to" type="datetime-local" /></label>
      <div className="actions">
        <button type="submit">Apply filters</button>
        {applied > 0 && <button type="button" className="secondary" onClick={clear}>Clear filters</button>}
      </div>
    </form>
    <p className="muted">Times are in your time zone ({zone}). The action matches its start (<code>project.</code> finds every project event);
      the target type matches exactly, as listed.</p>
    <Alert>{filterError}</Alert>
    {events.error && <LoadFailed what={items.length > 0 ? "More audit events" : "The audit events"} error={events.error} busy={events.isFetching}
      onRetry={() => events.isFetchNextPageError ? events.fetchNextPage() : events.refetch()} />}
    {waits && !events.error && (stands ? <Loading className="visually-hidden">Loading events…</Loading> : <PageLoading>Loading events…</PageLoading>)}
    <Stays ready={!waits || !stands}>
    {!waits && events.data && items.length === 0 && <p className="muted">{Object.keys(filters).length > 0 ? "No events match these filters. A target type must match exactly." : "No events yet."}</p>}
    {!waits && items.length > 0 && <TableScroll label="Audit events" cards><table className="issues audit">
      <caption className="visually-hidden">Audit events, newest first</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Details</th></tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <td><time dateTime={item.occurredAt}>{formatDateTime(item.occurredAt, { dateStyle: "medium", timeStyle: "medium" })}</time></td>
        <td><div>{item.actorDisplayName ?? (item.actorId ? <>{unnamedActor(item, scope)} <Id id={item.actorId} /></> : unnamedActor(item, scope))}
          {item.actorInstanceAdmin && <><br /><span className="muted">Instance administrator</span></>}
          {item.actorId && firstOf.get(item.actorId) === item.id && filters.actor !== item.actorId && <><br /><button type="button" className="quiet" onClick={() => {
            const id = item.actorId ?? "";
            setActor(id);
            setFilters({ ...filters, actor: id });
          }}>Only this actor<span className="visually-hidden">: {item.actorDisplayName ?? item.actorId}</span></button></>}
          {item.clientIp && <><br /><span className="muted">{item.clientIp}</span></>}</div></td>
        <td><code><Name text={item.action} /></code></td>
        {/* One line for most events: the name, then its type. An id without a name is cut as an actor's is. */}
        <td><div>{item.targetName ?? (item.targetId && (item.targetType === "workspace_membership" || item.targetType === "user"
          ? <>{unnamedActor({ actorId: item.targetId }, scope)} <Id id={item.targetId} /></> : <Id id={item.targetId} />))}{item.targetType
          && <span className="muted">{(item.targetName ?? item.targetId) && " ·\u00a0"}<Name text={item.targetType} /></span>}</div></td>
        <td>{Object.keys(item.details).length > 0 && <pre className="details">{detailLines(item.details, names)}</pre>}</td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {!waits && <LoadMore query={events} rows=".audit tbody tr">{events.isFetchingNextPage ? "Loading…" : "Load more"}</LoadMore>}
    </Stays>
    {events.isFetchingNextPage && <Loading className="visually-hidden">Loading more events…</Loading>}
  </section>;
}
