import type { Approval } from "./agents.ts";
import { unreadable, visibleText } from "./agents.ts";
import { WarningIcon } from "./icons/approvals.tsx";

const text = (value: unknown) => value === undefined ? "none" : visibleText(typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** Whether the server hid something that looks like a secret in what the agent sent. */
export const hasRedacted = (sent: object) => JSON.stringify(sent).includes("[redacted]");

function Value({ name, code = true, value }: { name: string; code?: boolean; value: unknown }) {
  return <><dt>{code ? <code>{visibleText(name)}</code> : name}</dt><dd><pre>{text(value)}</pre></dd></>;
}

/**
 * What the agent asked for as the server stored it, whole and as text (ADR 0178): for a tool call the tool and every input
 * field, else every field of the request. Nothing is cut or scrolled away, because a person approves exactly this.
 */
export function AgentCall({ approval: a, label }: { approval: Approval; label: string }) {
  const { tool, input, ...rest } = a.payload as { tool?: unknown; input?: unknown } & Record<string, unknown>;
  const permission = a.kind === "permission";
  const fields = Object.entries(permission ? rest : a.payload);
  // The input is an object by contract; anything else an agent sent is shown as it is.
  const inputs = input !== null && typeof input === "object" && !Array.isArray(input) ? Object.entries(input as Record<string, unknown>) : undefined;
  return <div className="approval-call" role="group" aria-label={`${permission ? "What will run" : "What the agent sent"} for ${label}`}>
    {unreadable(a) && <p className="notice warning" role="note"><WarningIcon /> <strong>Schoty can’t read this request.</strong> It is not in the form a {a.kind === "permission" ? "tool request" : a.kind} has, so everything
      the agent sent is shown as it is. Reject it unless you know what it allows.</p>}
    <p className="approval-label">{permission ? "What will run" : "What the agent sent"}</p>
    {permission || fields.length > 0 ? <dl>
      {permission && <>
        <Value name="Tool" code={false} value={tool} />
        {inputs ? inputs.map(([name, value]) => <Value key={name} name={name} value={value} />) : <Value name="Input" code={false} value={input ?? "none"} />}
      </>}
      {permission && inputs?.length === 0 && <><dt>Input</dt><dd>None</dd></>}
      {fields.map(([name, value]) => <Value key={`+${name}`} name={name} value={value} />)}
    </dl> : <p>Nothing beyond its summary.</p>}
    {hasRedacted(a.payload) && <p className="notice" role="note">Parts that look like secrets are hidden as [redacted]. The agent uses the real text: ask whoever runs it before you approve if you need to know it.</p>}
  </div>;
}
