import type { components } from "@schoty/sdk";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { api, data, versionTag } from "./api.ts";
import { Form, FormError, useAction, val } from "./forms.tsx";
import { useMay } from "./may.ts";
import { useRefresh, useScope, type SavedView } from "./issues.ts";
import { navigate } from "./route.ts";

export type ViewTarget = Pick<components["schemas"]["SavedViewInput"], "name" | "scope" | "scopeId">;

/** Gives a new board `columns` with their status mappings (view create and duplicate do not copy columns). */
export async function copyColumns(workspace: string, columns: components["schemas"]["BoardColumn"][], to: SavedView) {
  if (columns.length === 0) return;
  data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
    params: { path: { workspace, view: to.id }, header: { "If-Match": versionTag(to.version) } },
    body: { columns: columns.map(({ name, mappings, wipLimit }) => ({ name, mappings, ...(wipLimit !== undefined && { wipLimit }) })) },
  }));
}

/** Where the CSV export of a page's issues is (A17-4): in View options, above the foot that holds "Save as view…". */
export function ExportHint() {
  return <p className="hint">To export these issues as CSV, save them as a view: a saved view’s page has Export CSV.</p>;
}

/**
 * "Save as view…" in View options (ADR 0084, V21-9): saves what the page shows as a saved view of the project, then
 * opens it. `save` makes the view from the page's own filter, sort and display.
 */
export function SaveAsView({ project, save }: { project: string; save: (target: ViewTarget) => Promise<SavedView> }) {
  const { workspace } = useScope();
  // Only the project's administrators may share a view with the project (the server refuses others), so only they are offered it.
  const share = useMay(project).configure;
  const refresh = useRefresh();
  const action = useAction();
  const [open, setOpen] = useState(false);
  // The dialog replaces the View options popover, so closing it returns focus to the View options button. It renders in
  // the body: inside the hidden popover it would not be drawn.
  const opener = useRef<HTMLElement | null>(null);
  const close = () => { setOpen(false); };
  return <>
    <button type="button" className="secondary" onClick={(event) => {
      const popover = event.currentTarget.closest<HTMLElement>("[popover]");
      opener.current = popover ? document.querySelector(`[popovertarget="${CSS.escape(popover.id)}"]`) : event.currentTarget;
      popover?.hidePopover();
      setOpen(true);
    }}>Save as view…</button>
    {open && createPortal(<Dialog title="Save as view" returnFocus={() => opener.current} onClose={close}>
      <Form action={action} submit={(fields) => {
        void action.run(async () => {
          const shared = fields.get("visibility") === "project";
          const view = await save({ name: val(fields, "name").trim(), scope: shared ? "project" : "personal", ...(shared && { scopeId: project }) });
          await refresh();
          navigate({ workspace, view: view.id });
        });
      }}>
        <label className="field"><span>View name</span><input name="name" required maxLength={200} data-autofocus /></label>
        {share ? <label className="field"><span>Visible to</span><select name="visibility" defaultValue="personal">
          <option value="personal">Only me</option><option value="project">Everyone in the project</option>
        </select></label>
          // Nothing to choose: said in words, not as a list of one (R02b-33).
          : <p className="muted">Only you will see this view. Only managers of a project can share a view with everyone in it.</p>}
        <p className="muted">The saved view opens next; its page has Export CSV.</p>
        <FormError />
        <DialogActions><button type="submit">Save view</button></DialogActions>
      </Form>
    </Dialog>, document.body)}
  </>;
}
