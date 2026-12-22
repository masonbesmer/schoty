import { message } from "./api.ts";
import { Alert } from "./forms.tsx";

/** A page whose data did not arrive (P04-013): what is missing, why, and a way to ask again. Nothing else on the page may claim an empty list. */
export function LoadFailed({ what, error, onRetry, busy = false }: { what: string; error: unknown; onRetry: () => unknown; busy?: boolean }) {
  return <div className="load-failed">
    <Alert>{`${what} could not be loaded. ${message(error)}`}</Alert>
    <button type="button" className="secondary" aria-disabled={busy || undefined} onClick={() => { if (!busy) onRetry(); }}>Try again</button>
  </div>;
}
