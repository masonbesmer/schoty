import type { components } from "@schoty/sdk";

type Details = components["schemas"]["AuditEvent"]["details"];

/**
 * An event's details as lines of text, "role: member" or "status: active → disabled" for a change. The ids of people who can be
 * named are shown as their names; what is stored stays ids (ADR 0054).
 */
export function detailLines(details: Details, names: Map<string, string>): string {
  const text = (value: unknown): string => {
    if (typeof value === "string") return names.get(value) ?? value;
    if (Array.isArray(value)) return value.map(text).join(", ");
    if (typeof value !== "object" || value === null) return JSON.stringify(value);
    const entries = Object.entries(value);
    const change = value as { from?: unknown; to?: unknown };
    if (entries.length === 2 && "from" in value && "to" in value) return `${text(change.from) || "nothing"} → ${text(change.to) || "nothing"}`;
    return entries.map(([name, item]) => `${name} ${text(item)}`).join(" ");
  };
  return Object.entries(details).map(([name, value]) => `${name}: ${text(value)}`).join("\n");
}

/** Who did it, when the event cannot name them: nobody signed in, somebody who is gone, or the server itself (P21-011). */
export const unnamedActor = (event: { actorId?: string | undefined; clientIp?: string | undefined }, scope: "workspace" | "instance") =>
  event.actorId ? scope === "instance" ? "Deleted account" : "Former member" : event.clientIp ? "Anonymous" : "System";

/** What is shown of a long id: its end, which tells ids made close together apart. Names that serve as ids stay whole. */
export const shortId = (id: string) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id) ? id.slice(-8) : id;
