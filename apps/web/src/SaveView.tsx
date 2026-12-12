import type { components } from "@schoty/sdk";
import { useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction, val } from "./forms.tsx";
import { useRefresh, useScope, type SavedView } from "./issues.ts";
import { navigate } from "./route.ts";

export type ViewTarget = Pick<components["schemas"]["SavedViewInput"], "name" | "scope" | "scopeId">;

/**
 * "Save as view…" in View options (ADR 0084, V21-9): saves what the page shows as a saved view of the project, then
 * opens it. `save` makes the view from the page's own filter, sort and display.
 */
export function SaveAsView({ project, save }: { project: string; save: (target: ViewTarget) => Promise<SavedView> }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [open, setOpen] = useState(false);
  // The dialog replaces the View options popover, so closing it returns focus to the View options button. It renders in
  // the body: inside the hidden popover it would not be drawn.
  const opener = useRef<HTMLElement | null>(null);
  const close = () => { flushSync(() => { setOpen(false); }); opener.current?.focus(); };
  return <>
    <button type="button" className="secondary" onClick={(event) => {
      const popover = event.currentTarget.closest<HTMLElement>("[popover]");
      opener.current = popover ? document.querySelector(`[popovertarget="${CSS.escape(popover.id)}"]`) : event.currentTarget;
      popover?.hidePopover();
      setOpen(true);
    }}>Save as view…</button>
    {open && createPortal(<Dialog title="Save as view" onClose={close}>
      <form onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void action.run(async () => {
          const shared = fields.get("visibility") === "project";
          const view = await save({ name: val(fields, "name").trim(), scope: shared ? "project" : "personal", ...(shared && { scopeId: project }) });
          await refresh();
          navigate({ workspace, view: view.id });
        });
      }}>
        <fieldset disabled={action.busy}>
          <label className="field"><span>Name</span><input name="name" required maxLength={200} data-autofocus /></label>
          <label className="field"><span>Visible to</span><select name="visibility" defaultValue="personal">
            <option value="personal">Only me</option><option value="project">Everyone in the project</option>
          </select></label>
          <Alert>{action.error}</Alert>
          <button type="submit">Save view</button>
        </fieldset>
      </form>
    </Dialog>, document.body)}
  </>;
}
