import type { components } from "@schoty/sdk";
import { useId, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Dialog } from "./Dialog.tsx";
import { api, data, versionTag } from "./api.ts";
import { Alert, useAction, val } from "./forms.tsx";
import { useRefresh, useScope, type SavedView } from "./issues.ts";
import { navigate } from "./route.ts";

export type ViewTarget = Pick<components["schemas"]["SavedViewInput"], "name" | "scope" | "scopeId">;

/** Gives a new board `columns` with their status mappings (view create and duplicate do not copy columns). */
export async function copyColumns(workspace: string, columns: components["schemas"]["BoardColumn"][], to: SavedView) {
  if (columns.length === 0) return;
  data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
    params: { path: { workspace, view: to.id }, header: { "If-Match": versionTag(to.version) } },
    body: { columns: columns.map(({ name, mappings }) => ({ name, mappings })) },
  }));
}

/**
 * "Save as view…" in View options (ADR 0084, V21-9): saves what the page shows as a saved view of the project, then
 * opens it. `save` makes the view from the page's own filter, sort and display.
 */
export function SaveAsView({ project, save }: { project: string; save: (target: ViewTarget) => Promise<SavedView> }) {
  const { workspace, projects } = useScope();
  // Only the project's administrators may share a view with the project (the server refuses others), so only they are offered it.
  const target = projects.find((item) => item.id === project);
  const share = Boolean(target?.capabilities.administer && !target.archivedAt);
  const refresh = useRefresh();
  const action = useAction();
  const id = useId();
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
    <p className="hint">To export these issues as CSV, save them as a view: a saved view’s page has Export CSV.</p>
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
          <label className="field"><span>Visible to</span><select name="visibility" defaultValue="personal" aria-describedby={share ? undefined : `${id}-share`}>
            <option value="personal">Only me</option>{share && <option value="project">Everyone in the project</option>}
          </select></label>
          {!share && <p className="muted" id={`${id}-share`}>Only project administrators can share a view with everyone in the project.</p>}
          <p className="muted">The saved view opens next; its page has Export CSV.</p>
          <Alert>{action.error}</Alert>
          <button type="submit">Save view</button>
        </fieldset>
      </form>
    </Dialog>, document.body)}
  </>;
}
