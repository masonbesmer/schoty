import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import { api, check, data, message, pages } from "./api.ts";
import type { Me } from "./Auth.tsx";
import { Alert, Field, val } from "./forms.tsx";
import { ask } from "./confirm.tsx";
import { slugify, useAdminAction } from "./admin/common.tsx";

type Row = components["schemas"]["AdminOrganizationPage"]["items"][number];

/** Creates an organization the caller owns; instance administrators also see every organization
 * and can join, delete or restore any (ADR 0081). */
export function Organizations({ user }: { user: Me }) {
  const action = useAdminAction();
  const [all, setAll] = useState<Row[]>();
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [version, setVersion] = useState(0);
  const load = useCallback(() => { setVersion((v) => v + 1); return Promise.resolve(); }, []);
  useEffect(() => {
    const request = new AbortController();
    if (!user.isInstanceAdmin) return;
    void pages(async (cursor) => data(await api.GET("/admin/orgs", { params: { query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then(setAll, (reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [version, user.isInstanceAdmin]);
  const open = (org: string) => { location.assign(`/?org=${org}`); };
  const path = (org: string) => ({ params: { path: { org } } });
  return <section className="panel" aria-labelledby="orgs-title">
    {action.dialog}
    <h2 id="orgs-title">Organizations</h2>
    <p>Create an organization to hold your teams and projects. You become its owner.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      action.run(async () => {
        const orgName = val(fields, "name").trim();
        open(data(await api.POST("/orgs", { body: { name: orgName, slug: val(fields, "slug") || slugify(orgName) } })).id);
      });
    }}>
      <fieldset disabled={action.busy}>
        <Field label="Organization name" name="name" maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} />
        <Field label="Address (slug)" name="slug" required={false} placeholder={slugify(name) || "acme"} pattern="[a-z0-9][a-z0-9\-]{1,62}" />
        <button type="submit">{action.busy ? "Working…" : "Create organization"}</button>
      </fieldset>
    </form>
    {user.isInstanceAdmin && all && all.length > 0 && <>
      <h3>All organizations on this instance</h3>
      <p className="muted">As an instance administrator you can join any organization as an owner, delete it, restore a deleted one, or delete it permanently.
        Each change is recorded in that organization’s audit log.</p>
      <ul>{all.map((row) => <li key={row.id}>{row.name} <span className="muted">({row.slug}{row.deletedAt && ", deleted"})</span>{" "}
        {row.deletedAt ? <><button type="button" className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => { check(await api.POST("/admin/orgs/{org}/restore", path(row.id))); await load(); });
        }}>Restore</button>{" "}<button type="button" className="secondary danger" disabled={action.busy} onClick={() => {
          ask({ title: `Permanently delete ${row.name}?`, detail: "All of its data, files and audit log are erased and cannot be restored.", action: "Delete permanently" }, () => {
            action.run(async () => { check(await api.POST("/admin/orgs/{org}/purge", path(row.id))); await load(); });
          });
        }}>Delete permanently</button></> : <>
          {row.isMember ? <a href={`/?org=${row.id}`}>Open</a> : <button type="button" className="secondary" disabled={action.busy} onClick={() => {
            action.run(async () => { check(await api.POST("/admin/orgs/{org}/join", path(row.id))); open(row.id); });
          }}>Join as owner</button>}{" "}
          <button type="button" className="secondary danger" disabled={action.busy} onClick={() => {
            ask({ title: `Delete ${row.name}?`, detail: "It disappears for every member at once. You can restore it here.", action: "Delete" }, () => {
              action.run(async () => { check(await api.DELETE("/orgs/{org}", path(row.id))); await load(); });
            });
          }}>Delete</button>
        </>}
      </li>)}</ul>
    </>}
    <Alert>{error || action.error}</Alert>
  </section>;
}

/** Organization › Organization: owners delete the organization for everyone. */
export function DeleteOrganization({ org, name }: { org: string; name: string }) {
  const action = useAdminAction();
  return <section className="panel" aria-labelledby="delete-org-title">
    {action.dialog}
    <h2 id="delete-org-title">Delete organization</h2>
    <p>Deleting {name} removes it, its teams and projects for every member at once. An instance administrator can restore it.</p>
    <button className="secondary danger" disabled={action.busy} onClick={() => {
      ask({ title: `Delete ${name}?`, detail: "Everyone loses access at once.", action: "Delete organization" }, () => {
        action.run(async () => { check(await api.DELETE("/orgs/{org}", { params: { path: { org } } })); location.assign("/"); });
      });
    }}>Delete organization</button>
    <Alert>{action.error}</Alert>
  </section>;
}
