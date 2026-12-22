import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import { api, check, data, message, pages } from "./api.ts";
import type { Me } from "./Auth.tsx";
import { Alert, Field, useSuggested, val } from "./forms.tsx";
import { ask } from "./confirm.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { slugify, slugPattern, slugRule } from "./naming.ts";
import { formatDateTime } from "./time.ts";

type Row = components["schemas"]["AdminWorkspacePage"]["items"][number];

/** Creates a workspace the caller owns; instance administrators also see every workspace
 * and can join, delete or restore any (ADR 0081). */
export function Workspaces({ user }: { user: Me }) {
  const action = useAdminAction();
  const [all, setAll] = useState<Row[]>();
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  // The address follows the name until the person edits it (A17-14).
  const slug = useSuggested(slugify(name));
  const [version, setVersion] = useState(0);
  const load = useCallback(() => { setVersion((v) => v + 1); return Promise.resolve(); }, []);
  useEffect(() => {
    const request = new AbortController();
    if (!user.isInstanceAdmin) return;
    void pages(async (cursor) => data(await api.GET("/admin/workspaces", { params: { query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then(setAll, (reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [version, user.isInstanceAdmin]);
  // The workspace menu's "Create workspace…" lands here (A03-6).
  useEffect(() => {
    if (location.hash !== "#new-workspace") return;
    const field = document.getElementById("new-workspace");
    const page = field?.closest("main");
    if (!field || !page) return;
    const show = () => { field.scrollIntoView({ block: "center" }); };
    field.focus({ preventScroll: true });
    show();
    // The sections above the form load after it and push it down: the page stays with the field until the person acts (P20-001).
    const moved = new ResizeObserver(show);
    moved.observe(page);
    const acts = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => { moved.disconnect(); acts.forEach((act) => { removeEventListener(act, stop); }); };
    acts.forEach((act) => { addEventListener(act, stop, { passive: true }); });
    return stop;
  }, []);
  const open = (workspace: string) => { location.assign(`/?workspace=${workspace}`); };
  const path = (workspace: string) => ({ params: { path: { workspace } } });
  return <section className="panel" aria-labelledby="workspaces-title">
    {action.dialog}
    <h2 id="workspaces-title">Workspaces</h2>
    <p>Create a workspace to hold your projects. You become its owner.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      action.run(async () => {
        const workspaceName = val(fields, "name").trim();
        open(data(await api.POST("/workspaces", { body: { name: workspaceName, slug: val(fields, "slug") } })).id);
      });
    }}>
      <fieldset disabled={action.busy}>
        <Field id="new-workspace" label="Workspace name" name="name" maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} />
        <Field label="Address (slug)" name="slug" aria-describedby="workspace-slug-rule" placeholder="e.g. acme" pattern={slugPattern} title={`Use ${slugRule}.`} maxLength={63} {...slug} />
        <p id="workspace-slug-rule" className="muted">Use {slugRule}.</p>
        <button type="submit">{action.busy ? "Working…" : "Create workspace"}</button>
      </fieldset>
    </form>
    {user.isInstanceAdmin && all && all.length > 0 && <>
      <h3>All workspaces on this instance</h3>
      <p className="muted">As an instance administrator you can join any workspace as an owner, delete it, restore a deleted one, or delete it permanently.
        Each change is recorded in that workspace’s audit log.</p>
      <ul className="workspace-rows">{all.map((row) => <li key={row.id}>{row.name} <span className="muted">({row.slug}{row.deletedAt && <>, deleted {formatDateTime(row.deletedAt)}
        {row.deletedByName ? ` by ${row.deletedByName}` : ""}</>})</span>{" "}
        {row.deletedAt ? <><button type="button" className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => { check(await api.POST("/admin/workspaces/{workspace}/restore", path(row.id))); await load(); });
        }}>Restore<span className="visually-hidden"> {row.name}</span></button>{" "}<button type="button" className="secondary danger" disabled={action.busy} onClick={() => {
          // Typing the name guards the one step that cannot be undone (A03-13, ADR 0104).
          ask({ title: `Permanently delete ${row.name}?`, detail: "All of its data, files and audit log are erased and cannot be restored.", action: "Delete permanently", typed: row.name }, () => {
            action.run(async () => { check(await api.POST("/admin/workspaces/{workspace}/purge", path(row.id))); await load(); });
          });
        }}>Delete permanently<span className="visually-hidden"> {row.name}</span></button></> : <>
          {row.isMember ? <a href={`/?workspace=${row.id}`}>Open<span className="visually-hidden"> {row.name}</span></a> : <button type="button" className="secondary" disabled={action.busy} onClick={() => {
            action.run(async () => { check(await api.POST("/admin/workspaces/{workspace}/join", path(row.id))); open(row.id); });
          }}>Join as owner<span className="visually-hidden"> of {row.name}</span></button>}{" "}
          <button type="button" className="secondary danger" disabled={action.busy} onClick={() => {
            ask({ title: `Delete ${row.name}?`, detail: "It disappears for every member at once. You can restore it here.", action: "Delete" }, () => {
              action.run(async () => { check(await api.DELETE("/workspaces/{workspace}", path(row.id))); await load(); });
            });
          }}>Delete<span className="visually-hidden"> {row.name}</span></button>
        </>}
      </li>)}</ul>
    </>}
    <Alert>{error || action.error}</Alert>
  </section>;
}

/** Workspace › Workspace: owners delete the workspace for everyone. */
export function DeleteWorkspace({ workspace, name }: { workspace: string; name: string }) {
  const action = useAdminAction();
  return <section className="panel" aria-labelledby="delete-workspace-title">
    {action.dialog}
    <h2 id="delete-workspace-title">Delete workspace</h2>
    <p>Deleting {name} removes it and its projects for every member at once. An instance administrator can restore it.</p>
    <button className="secondary danger" disabled={action.busy} onClick={() => {
      ask({ title: `Delete ${name}?`, detail: "Everyone loses access at once.", action: "Delete workspace" }, () => {
        action.run(async () => { check(await api.DELETE("/workspaces/{workspace}", { params: { path: { workspace } } })); location.assign("/"); });
      });
    }}>Delete workspace</button>
    <Alert>{action.error}</Alert>
  </section>;
}
