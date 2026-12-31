import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import { api, check, data, pages, versionTag } from "./api.ts";
import { Alert, Field, Form, FormError, useSuggested, val } from "./forms.tsx";
import { ask } from "./confirm.tsx";
import { roleLabel, useAdminAction } from "./admin/common.tsx";
import { focusAfter, focusSoon } from "./focus.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { PageLoading } from "./loading.tsx";
import { TableScroll } from "./Table.tsx";
import { slugify, slugPattern, slugRule } from "./naming.ts";
import { formatDateTime } from "./time.ts";
import { announce } from "./announce.tsx";
import { FormActions } from "./Dialog.tsx";
import { Button } from "./ux/Button.tsx";
import { carryTo } from "./carried.ts";
import { MoreMenu } from "./ux/Menu.tsx";
import { SuccessState } from "./ux/Result.tsx";

type Row = components["schemas"]["AdminWorkspacePage"]["items"][number];

/**
 * Account › New workspace: a workspace the caller owns (ADR 0081). `suggested` fills the name in for a first workspace, so one
 * press creates it (Tesler's law, Parkinson's law); its address follows the name.
 */
export function CreateWorkspace({ suggested = "" }: { suggested?: string } = {}) {
  const action = useAdminAction();
  const [name, setName] = useState(suggested);
  // The address follows the name until the person edits it (A17-14).
  const slug = useSuggested(slugify(name));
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
  // The designed end of the flow (peak-end rule): what was made, and the one way on, instead of a jump to another page.
  const [created, setCreated] = useState<{ id: string; name: string }>();
  return <section className="panel" aria-labelledby="create-workspace-title">
    {action.dialog}
    <h2 id="create-workspace-title">New workspace</h2>
    {created ? <SuccessState level={3} title={`${created.name} is ready`}
      next={<><a className="button" href={`/?workspace=${created.id}`}>Open {created.name}</a>
        <button type="button" className="quiet" onClick={() => { setCreated(undefined); setName(""); focusSoon("new-workspace"); }}>Create another</button></>}>
      <p>You are its owner. Start a project in it, then invite the people who work with you.</p>
    </SuccessState> : <>
    <p>Create a workspace to hold your projects. You become its owner.</p>
    <Form action={action} submit={(fields) => {
      action.run(async () => {
        const made = data(await api.POST("/workspaces", { body: { name: val(fields, "name").trim(), slug: val(fields, "slug") } }));
        setCreated({ id: made.id, name: made.name });
      });
    }}>
      <Field id="new-workspace" label="Workspace name" name="name" maxLength={200} value={name} autoComplete="off" onChange={(event) => { setName(event.target.value); }} />
      {/* Typed as words, it becomes an address when the field is left (Postel's law): "My Team" → "my-team". */}
      <Field label="Address (slug)" name="slug" aria-describedby="workspace-slug-rule" placeholder="e.g. acme" pattern={slugPattern} maxLength={63} autoComplete="off" spellCheck={false}
        {...slug} onBlur={(event) => { const tidy = slugify(event.target.value); if (tidy && tidy !== event.target.value) slug.onChange({ target: { value: tidy } }); }} />
      <p id="workspace-slug-rule" className="hint">Filled in from the name. Use {slugRule}.</p>
      <FormError />
      <FormActions><Button type="submit" variant="secondary" className="edit-primary" busy={action.busy} busyLabel="Creating workspace…">Create workspace</Button></FormActions>
    </Form></>}
  </section>;
}

type Workspace = components["schemas"]["Workspace"];

/** Asks, then ends the caller's own membership. The version is read fresh: leaving does not depend on what else changed. */
export function askToLeave(workspace: { id: string; name: string }, user: string, run: (task: () => Promise<void>) => void, left: () => Promise<void> | void) {
  ask({ title: `Leave ${workspace.name}?`, detail: "You lose access to its projects and issues at once, and open invitations you sent stop working. Coming back needs a new invitation.", action: "Leave workspace" }, () => {
    run(async () => {
      const path = { workspace: workspace.id };
      const fresh = data(await api.GET("/workspaces/{workspace}", { params: { path } }));
      const result = await api.DELETE("/workspaces/{workspace}/members/{user}", { params: { path: { ...path, user }, header: { "If-Match": versionTag(fresh.version) } } });
      if (result.error?.code === "last_owner") throw new Error(`You are the only active owner of ${workspace.name}. Make somebody else an owner first, or delete the workspace.`);
      check(result);
      await left();
    });
  });
}

const readMine = (signal?: AbortSignal) => pages(async (cursor) => data(await api.GET("/workspaces", { params: { query: cursor ? { cursor } : {} }, ...signal && { signal } })));

/** Account › Your workspaces: every role can leave from here; Settings › Members has the same for owners and admins (P20-012). */
export function YourWorkspaces({ user, initial }: { user: string; /** Already read by the page (Account): drawn at once. */ initial?: Workspace[] | undefined }) {
  const action = useAdminAction();
  const [own, setMine] = useState(initial);
  // The page's own read may arrive later, when its Try again succeeds.
  const mine = own ?? initial;
  const [error, setError] = useState<unknown>();
  // The failure stays, with its button, until the next answer: `busy` says that it is being asked again.
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (initial) return;
    const request = new AbortController();
    void readMine(request.signal).then(setMine, (reason: unknown) => { if (!request.signal.aborted) { setError(reason); setBusy(false); } });
    return () => { request.abort(); };
  }, [initial, attempt]);
  if (mine?.length === 0 && !notice) return null;
  return <section className="panel" aria-labelledby="your-workspaces-title">
    {action.dialog}
    <h2 id="your-workspaces-title" tabIndex={-1}>Your workspaces</h2>
    {notice && <p role="status" className="notice">{notice}</p>}
    <Alert>{action.error}</Alert>
    {!mine ? error === undefined ? <PageLoading shape="list" rows={3}>Loading workspaces…</PageLoading>
      : <LoadFailed inline what="Your workspaces" error={error} busy={busy} onRetry={() => { setBusy(true); setAttempt((n) => n + 1); }} /> : <ul className="records">{mine.map((item) => <li key={item.id} className="trash-row">
      <span><a href={`/?workspace=${item.id}`}>{item.name}</a> <span className="muted">({roleLabel[item.role]})</span></span>
      <button type="button" className="quiet danger" disabled={action.busy} onClick={() => {
        setNotice("");
        askToLeave(item, user, action.run, async () => { setMine(await readMine()); setNotice(`You left ${item.name}.`); focusAfter("your-workspaces-title"); });
      }}>Leave<span className="visually-hidden"> {item.name}</span></button>
    </li>)}</ul>}
  </section>;
}

/** /admin › Workspaces: instance administrators see every workspace and can join, delete or restore any (ADR 0081). */
export function AllWorkspaces({ onReady }: {
  /** Called once the workspaces are read, or could not be: the page can keep its sections back until all of them are there (R08-6). */
  onReady?: (() => void) | undefined;
}) {
  const action = useAdminAction();
  const [all, setAll] = useState<Row[]>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const load = useCallback(() => { setVersion((v) => v + 1); return Promise.resolve(); }, []);
  useEffect(() => {
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/admin/workspaces", { params: { query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then((rows) => { setError(undefined); setAll(rows); setBusy(false); }, (reason: unknown) => { if (!request.signal.aborted) { setError(reason); setBusy(false); } });
    return () => { request.abort(); };
  }, [version]);
  const ready = all !== undefined || error !== undefined;
  useEffect(() => { if (ready) onReady?.(); }, [ready, onReady]);
  const path = (workspace: string) => ({ params: { path: { workspace } } });
  // Each says what came of it, and the row or button that is gone passes focus to the heading (P21-017).
  const act = (task: () => Promise<void>, done: string) => {
    setNotice("");
    action.run(async () => { await task(); await load(); setNotice(done); focusAfter("workspaces-title"); });
  };
  return <section className="panel" aria-labelledby="workspaces-title">
    {action.dialog}
    <h2 id="workspaces-title" tabIndex={-1}>Workspaces</h2>
    <p className="muted">You can join any workspace as an owner, delete it, restore a deleted one, or delete it permanently. Its own audit log records the
      first three. Deleting permanently erases that log too; the instance audit log keeps the workspace’s name and address, when it was deleted permanently and by whom.
      To start a new one, <a href="/account?next=%2Fadmin#new-workspace">create a workspace</a> on your account page.</p>
    {notice && <p role="status" className="notice">{notice}</p>}
    <Alert>{action.error}</Alert>
    {error !== undefined ? <LoadFailed inline what="The workspaces" error={error} busy={busy} onRetry={() => { setBusy(true); void load(); }} />
    : !all ? <PageLoading shape="table" rows={4}>Loading workspaces…</PageLoading> : all.length === 0 ? <p className="muted">There are no workspaces on this instance. <a href="/account?next=%2Fadmin#new-workspace">Create one</a> on your account page.</p>
    : <TableScroll label="All workspaces" actions cards><table className="issues">
      <thead><tr><th scope="col">Workspace</th><th scope="col">Address</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{all.map((row) => <tr key={row.id} className={row.deletedAt ? "off" : undefined}>
        <td>{row.isMember && !row.deletedAt ? <a href={`/?workspace=${row.id}`}>{row.name}</a> : row.name}</td>
        <td><code>{row.slug}</code></td>
        <td><span>{row.deletedAt ? <><span className="chip-off">Deleted</span> <span className="muted">{formatDateTime(row.deletedAt)}
          {row.deletedByName ? ` by ${row.deletedByName}` : ""}</span></> : row.isMember ? "Active, you are a member" : "Active"}</span></td>
        {/* One action in view; the rest behind "…", the destructive one last (Hick's law, serial position). */}
        <td><div className="row-actions">{(() => {
          // Restorable here, so it happens at once with an Undo instead of a question (Tesler's law, Flow).
          const remove = () => {
            setNotice("");
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}", path(row.id)));
              await load();
              const said = `${row.name} is deleted. Restore it here if that was a mistake.`;
              setNotice(said);
              focusAfter("workspaces-title");
              // The notice in the section says it; the toast adds the Undo (said once, not twice).
              announce(said, { seen: true, undo: () => {
                act(async () => { check(await api.POST("/admin/workspaces/{workspace}/restore", path(row.id))); }, `${row.name} is restored. Its members have access again.`);
              } });
            });
          };
          if (row.deletedAt) return <>
            <button type="button" className="secondary" disabled={action.busy} onClick={() => {
              act(async () => { check(await api.POST("/admin/workspaces/{workspace}/restore", path(row.id))); }, `${row.name} is restored. Its members have access again.`);
            }}>Restore<span className="visually-hidden"> {row.name}</span></button>
            <MoreMenu label={`More actions for ${row.name}`} items={[{ label: "Delete permanently…", danger: true, disabled: action.busy, run: () => {
              // Typing the name guards the one step that cannot be undone (A03-13, ADR 0104).
              ask({ title: "Permanently delete this workspace?", detail: "All of its data, files and audit log are erased and cannot be restored.", action: "Delete permanently", typed: row.name }, () => {
                act(async () => { check(await api.POST("/admin/workspaces/{workspace}/purge", path(row.id))); }, `${row.name} is permanently deleted.`);
              });
            } }]} />
          </>;
          // A member's row has only Delete: that one action is in view.
          if (row.isMember) return <button type="button" className="quiet danger" disabled={action.busy} onClick={remove}>Delete<span className="visually-hidden"> {row.name}</span></button>;
          return <>
            <button type="button" className="secondary" disabled={action.busy} onClick={() => {
              ask({ title: `Join ${row.name} as an owner?`, detail: "You can read and change everything in it. Its members see you in the member list, and its audit log records that you joined.", action: "Join as owner", tone: "primary" }, () => {
                // The page that opens says what came of it (peak-end rule): a toast there, not a bare page load.
                action.run(async () => { check(await api.POST("/admin/workspaces/{workspace}/join", path(row.id))); location.assign(carryTo(`/?workspace=${row.id}`, "workspace-joined", row.name)); });
              });
            }}>Join as owner<span className="visually-hidden"> of {row.name}</span></button>
            <MoreMenu label={`More actions for ${row.name}`} items={[{ label: "Delete", danger: true, disabled: action.busy, run: remove }]} />
          </>;
        })()}</div></td>
      </tr>)}</tbody>
    </table></TableScroll>}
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
      // Not undone from here: only an instance administrator can restore it, so this one asks first, naming it (cognitive bias).
      ask({ title: `Delete ${name}?`, object: name, detail: "Everyone loses access at once, you included. Only an instance administrator can restore it.", action: "Delete workspace" }, () => {
        action.run(async () => { check(await api.DELETE("/workspaces/{workspace}", { params: { path: { workspace } } })); location.assign(carryTo("/", "workspace-deleted", name)); });
      });
    }}>Delete workspace</button>
    <Alert>{action.error}</Alert>
  </section>;
}
