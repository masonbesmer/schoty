import { useEffect, useState } from "react";
import { api, check, data, pages } from "./api.ts";
import type { Me } from "./Auth.tsx";
import { Alert, Field, Form, useAction, val } from "./forms.tsx";
import { slugify } from "./admin/common.tsx";

type Row = { id: string; slug: string; name: string; isMember: boolean };

const reauth = async (fields: FormData) => {
  check(await api.POST("/auth/reauthenticate", { body: { password: val(fields, "password") } }));
};

/** Creates an organization the caller owns; instance administrators also see, and can join, every organization. */
export function Organizations({ user }: { user: Me }) {
  const action = useAction();
  const [all, setAll] = useState<Row[]>();
  const [name, setName] = useState("");
  const [joining, setJoining] = useState<Row>();
  useEffect(() => {
    if (!user.isInstanceAdmin) return;
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/admin/orgs", { params: { query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then(setAll, () => { /* the list is an extra: creating still works */ });
    return () => { request.abort(); };
  }, [user.isInstanceAdmin]);
  const open = (org: string) => { location.assign(`/?org=${org}`); };
  return <section className="panel" aria-labelledby="orgs-title">
    <h2 id="orgs-title">Organizations</h2>
    <p>Create an organization to hold your teams and projects. You become its owner.</p>
    <Form busy={action.busy} submit={(fields) => void action.run(async () => {
      await reauth(fields);
      const orgName = val(fields, "name").trim();
      open(data(await api.POST("/orgs", { body: { name: orgName, slug: val(fields, "slug") || slugify(orgName) } })).id);
    })}>
      <Field label="Organization name" name="name" maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} />
      <Field label="Address (slug)" name="slug" required={false} placeholder={slugify(name) || "acme"} pattern="[a-z0-9][a-z0-9\-]{1,62}" />
      <Field label="Current password" name="password" type="password" autoComplete="current-password" />
      <button type="submit">{action.busy ? "Creating…" : "Create organization"}</button>
    </Form>
    {user.isInstanceAdmin && all && all.length > 0 && <>
      <h3>All organizations on this instance</h3>
      <p className="muted">As an instance administrator you can join any organization as an owner. Each join is recorded in that organization’s audit log.</p>
      <ul>{all.map((row) => <li key={row.id}>{row.name} <span className="muted">({row.slug})</span>{" "}
        {row.isMember ? <a href={`/?org=${row.id}`}>Open</a> :
          <button type="button" className="secondary" onClick={() => { setJoining(row); }}>Join as owner</button>}
      </li>)}</ul>
      {joining && <Form busy={action.busy} submit={(fields) => void action.run(async () => {
        await reauth(fields);
        check(await api.POST("/admin/orgs/{org}/join", { params: { path: { org: joining.id } } }));
        open(joining.id);
      })}>
        <Field label={`Current password, to join ${joining.name}`} name="password" type="password" autoComplete="current-password" />
        <button type="submit">{action.busy ? "Joining…" : `Join ${joining.name}`}</button>
      </Form>}
    </>}
    <Alert>{action.error}</Alert>
  </section>;
}
