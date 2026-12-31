import type { ComponentProps } from "react";
import { changedMeanwhile } from "./edits.ts";
import { Alert } from "./forms.tsx";

/**
 * The choice when someone changed what is being edited (docs/04: a conflict keeps the draft and never overwrites silently):
 * save over their version, or drop the edits and load it. `what` starts the sentence ("This view"). Neither choice is
 * the obvious one (each loses someone's work), so neither is drawn as the primary action, and the notice is a warning, not a
 * failure: nothing is lost yet (as the issue view's own conflict notice, ADR 0177).
 */
export function Conflict({ what, busy = false, onOverwrite, onLoad }: { what: string; busy?: boolean; onOverwrite: () => void; onLoad: () => void }) {
  return <div className="notice warning" role="alert">
    <p>{what} changed since you started editing, in another tab or by someone else. Your edits are still here and not saved.</p>
    {/* Discard first, saving over last at the end edge: the order of every dialog footer and of the issue view's notice (Jakob). */}
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onLoad}>Discard my edits and load it</button>
      <button type="button" className="secondary" disabled={busy} onClick={onOverwrite}>Save my edits over the newer version</button>
    </div>
  </div>;
}

/** What a form over `useEdits` says when its thing changed meanwhile: one message, never the notice and an error with the same news. */
export function Behind({ edits, ...choice }: { edits: { behind: boolean; missed: boolean } } & ComponentProps<typeof Conflict>) {
  if (edits.behind) return <Conflict {...choice} />;
  return edits.missed ? <Alert>{changedMeanwhile(choice.what)}</Alert> : null;
}
