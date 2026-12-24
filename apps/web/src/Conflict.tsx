/**
 * The choice when someone changed what is being edited (docs/04: a conflict keeps the draft and never overwrites silently):
 * save over their version, or drop the edits and load it. `what` starts the sentence ("This view"). Neither choice is
 * the obvious one (each loses someone's work), so neither is drawn as the primary action, and the notice is a warning, not a
 * failure: nothing is lost yet (as the issue view's own conflict notice, ADR 0177).
 */
export function Conflict({ what, busy = false, onOverwrite, onLoad }: { what: string; busy?: boolean; onOverwrite: () => void; onLoad: () => void }) {
  return <div className="notice warning" role="alert">
    <p>{what} changed since you started editing, in another tab or by someone else. Your edits are still here and not saved.</p>
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onOverwrite}>Save my edits over the newer version</button>
      <button type="button" className="secondary" disabled={busy} onClick={onLoad}>Discard my edits and load it</button>
    </div>
  </div>;
}
