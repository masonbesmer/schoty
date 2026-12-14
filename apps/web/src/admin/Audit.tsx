import type { components } from "@schoty/sdk";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, data, message } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { useMembers } from "./Access.tsx";
import { formatDateTime, fromZonedInput, useTimeZone } from "../time.ts";

type Page = components["schemas"]["AuditEventPage"];
type Filters = { actor?: string; action?: string; targetType?: string; from?: string; to?: string };

/** A datetime-local value (in the display time zone, ADR 0095) as an RFC 3339 instant. */
const instant = (local: string) => local ? fromZonedInput(local) : undefined;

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
  const form = useRef<HTMLFormElement>(null);
  const members = useMembers(workspaceAdmin);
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
  if (!workspaceAdmin && !instanceAdmin) return <p className="notice">Only workspace owners and admins and instance administrators can read the audit log.</p>;
  const items = events.data?.pages.flatMap((page) => page.items) ?? [];

  return <section className="panel" aria-labelledby="audit-title">
    <h2 id="audit-title">Audit log</h2>
    <form ref={form} className="inline-form audit-filters" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const pick = (name: string) => val(fields, name).trim() || undefined;
      setFilters(Object.fromEntries(Object.entries({
        actor: pick("actor"), action: pick("action"), targetType: pick("targetType"), from: instant(val(fields, "from")), to: instant(val(fields, "to")),
      }).filter(([, value]) => value !== undefined)));
    }}>
      {workspaceAdmin && instanceAdmin && <label className="field"><span>Events of</span>
        <select value={scope} onChange={(event) => { setScope(event.target.value === "instance" ? "instance" : "workspace"); setFilters({}); form.current?.reset(); }}>
          <option value="workspace">This workspace</option><option value="instance">The instance</option>
        </select></label>}
      {scope === "workspace" ? <label className="field"><span>Actor</span><select name="actor" defaultValue="">
        <option value="">Anyone</option>
        {(members.data ?? []).map((member) => <option key={member.userId} value={member.userId}>{member.displayName}</option>)}
      </select></label> : <label className="field"><span>Actor (user id)</span><input name="actor" pattern="[0-9a-fA-F\-]{36}" title="A user id" /></label>}
      <label className="field"><span>Action starts with</span><input name="action" maxLength={100} placeholder="plugin." /></label>
      <label className="field"><span>Target type</span><input name="targetType" maxLength={100} /></label>
      <label className="field"><span>From</span><input name="from" type="datetime-local" /></label>
      <label className="field"><span>Before</span><input name="to" type="datetime-local" /></label>
      <button type="submit">Apply filters</button>
    </form>
    <p className="muted">Times are in your time zone ({zone}).</p>
    {events.error && <Alert>{message(events.error)}</Alert>}
    {events.isPending && <p role="status">Loading events…</p>}
    {events.data && items.length === 0 && <p className="muted">No events match.</p>}
    {items.length > 0 && <table className="issues audit">
      <caption className="visually-hidden">Audit events, newest first</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Details</th></tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <td><time dateTime={item.occurredAt}>{formatDateTime(item.occurredAt)}</time></td>
        <td>{item.actorDisplayName ?? (item.actorId ? <code>{item.actorId}</code> : "System")}{item.clientIp && <><br /><span className="muted">{item.clientIp}</span></>}</td>
        <td><code>{item.action}</code></td>
        <td>{item.targetType}{item.targetId && <><br /><code>{item.targetId}</code></>}</td>
        <td>{Object.keys(item.details).length > 0 && <pre className="details">{JSON.stringify(item.details, null, 1)}</pre>}</td>
      </tr>)}</tbody>
    </table>}
    {events.hasNextPage && <button className="secondary" disabled={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>
      {events.isFetchingNextPage ? "Loading…" : "Load more"}</button>}
    {events.isFetchingNextPage && <p role="status" className="visually-hidden">Loading more events…</p>}
  </section>;
}
