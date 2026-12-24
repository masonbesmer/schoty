import { message } from "./api.ts";
import { Alert } from "./forms.tsx";

/**
 * Data that did not arrive (P04-013): what is missing, why, and a way to ask again. Nothing else in its place may claim an
 * empty list. `what` is a noun phrase with its article ("The issues", "This board", "These cards", "Activity"). The one
 * recipe for every failed read: no bare `Alert`. `inline` is for a part of a page (a lane, a panel section, a dialog):
 * the message and its button share a line where they fit, and it takes no more room than the part it stands in for.
 */
export function LoadFailed({ what, error, onRetry, busy = false, inline = false }: { what: string; error: unknown; onRetry: () => unknown; busy?: boolean; inline?: boolean }) {
  return <div className={inline ? "load-failed inline" : "load-failed"}>
    <Alert>{`${what} could not be loaded. ${message(error)}`}</Alert>
    <button type="button" className="secondary" aria-disabled={busy || undefined} onClick={() => { if (!busy) onRetry(); }}>Try again</button>
  </div>;
}
