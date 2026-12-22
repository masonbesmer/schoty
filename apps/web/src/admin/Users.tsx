import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import { api, check, data, message, pages } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, CopyButton, Form, FormError, val } from "../forms.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { useAdminAction } from "./common.tsx";
import { Loading } from "../loading.tsx";
import { TableScroll } from "../Table.tsx";

type User = components["schemas"]["AdminUser"];

/** Every person's account and security settings, for instance administrators (ADR 0081). */
export function Users({ self }: { self: string }) {
  const action = useAdminAction();
  const [users, setUsers] = useState<User[]>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>();
  // What came of the last change, said next to the control that made it: the panel is under the whole list (P21-001).
  const [notice, setNotice] = useState<{ at: "details" | "password" | "access"; text: string }>();
  const said = (at: "details" | "password" | "access") => notice?.at === at && <p role="status" className="notice">{notice.text}</p>;
  // A reset token is shown once, beside (never inside) the /reset link (A01-9).
  const [reset, setReset] = useState<{ user: string; name: string; token: string; expiresAt: string }>();
  const [version, setVersion] = useState(0);
  const load = useCallback(() => { setVersion((v) => v + 1); return Promise.resolve(); }, []);
  useEffect(() => {
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/admin/users", { params: { query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then(setUsers, (reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [version]);
  const act = (at: "details" | "password" | "access", text: string, task: () => Promise<void>) => {
    setNotice(undefined);
    setReset(undefined);
    action.run(async () => { await task(); await load(); if (text) setNotice({ at, text }); });
  };
  const path = (user: string) => ({ params: { path: { user } } });
  return <section className="panel" aria-labelledby="users-title">
    {action.dialog}
    <h2 id="users-title">People</h2>
    <p className="muted">Every change is recorded in the instance audit log.</p>
    <Alert>{error}</Alert>
    {!users ? !error && <Loading>Loading people…</Loading> : <TableScroll label="Accounts" actions cards><table className="issues">
      <thead><tr><th scope="col">Person</th><th scope="col">Status</th><th scope="col">Sign-in</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{users.map((u) => <tr key={u.id}>
        <td>{u.displayName}{u.isInstanceAdmin && <span className="badge"> admin</span>}<br /><span className="muted">{u.email}</span></td>
        <td>{u.status === "active" ? "Active" : "Disabled"}</td>
        <td className="muted">{[u.hasPassword && "password", u.ssoLinked && "single sign-on", u.totp && "authenticator", u.passkeys > 0 && `${String(u.passkeys)} passkey${u.passkeys === 1 ? "" : "s"}`].filter(Boolean).join(", ") || "none"}</td>
        {/* The panel is after the table: opening it moves focus to its heading, and Close brings it back. */}
        <td><button id={`manage-${u.id}`} className="secondary" aria-expanded={open === u.id} aria-controls={open === u.id ? `person-${u.id}` : undefined}
          onClick={() => {
            setNotice(undefined);
            action.clear();
            if (open === u.id) setOpen(undefined); else { setOpen(u.id); focusSoon(`person-${u.id}-title`); }
          }}>Manage<span className="visually-hidden"> {u.displayName}</span></button></td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {users?.filter((u) => u.id === open).map((u) => <div key={u.id} id={`person-${u.id}`} role="group" className="panel" aria-label={`Manage ${u.displayName}`}>
      <div className="section-head"><h3 id={`person-${u.id}-title`} tabIndex={-1}>{u.displayName}</h3>
        <button type="button" className="secondary" onClick={() => { setOpen(undefined); focusSoon(`manage-${u.id}`); }}>Close<span className="visually-hidden"> {u.displayName}</span></button></div>
      {reset?.user === u.id && <div className="notice" role="status">
        <p>Send {reset.name} this link and the one-time recovery token below, privately. The token works once, until {formatDateTime(reset.expiresAt)}, and won’t be shown again.</p>
        <code className="command">{resetLink()}</code>
        <div className="actions"><CopyButton text={resetLink()}>Copy link</CopyButton></div>
        <code className="one-time">{reset.token}</code>
        <div className="actions">
          <CopyButton text={reset.token}>Copy token</CopyButton>
          <CopyButton text={`Choose a new password at ${resetLink()}\nRecovery token: ${reset.token}`}>Copy link and token</CopyButton>
          <button className="secondary" onClick={() => { setReset(undefined); }}>Done</button>
        </div>
      </div>}
      <Form action={action} submit={(fields, form) => {
        act("details", "Saved.", async () => {
          const result = await api.PATCH("/admin/users/{user}", { ...path(u.id), body: {
            displayName: val(fields, "name"), email: val(fields, "email"),
            status: val(fields, "status") as User["status"], isInstanceAdmin: fields.get("admin") === "on",
          } });
          // A refusal about the account itself (its workspace's last owner, …): the controls say again what is stored.
          if (result.error && !result.error.fieldErrors?.length && result.error.code !== "email_taken" && result.error.code !== "recent_auth_required") {
            for (const item of form.elements) {
              if (item instanceof HTMLSelectElement && item.name === "status") item.value = u.status;
              if (item instanceof HTMLInputElement && item.type === "checkbox" && item.name === "admin") item.checked = u.isInstanceAdmin;
            }
          }
          check(result);
        });
      }}>
        <label className="field"><span>Display name</span><input name="name" defaultValue={u.displayName} required maxLength={200} /></label>
        <label className="field"><span>Email</span><input name="email" type="email" defaultValue={u.email} required maxLength={320} /></label>
        <label className="field"><span>Status</span><select name="status" defaultValue={u.status} disabled={u.id === self}>
          <option value="active">Active</option><option value="disabled">Disabled (signed out everywhere)</option></select></label>
        <label className="check"><input type="checkbox" name="admin" defaultChecked={u.isInstanceAdmin} disabled={u.id === self} /> Instance administrator</label>
        {u.id === self && <><input type="hidden" name="status" value={u.status} /><input type="hidden" name="admin" value={u.isInstanceAdmin ? "on" : ""} /></>}
        <FormError />
        <button type="submit">Save</button>
        {said("details")}
      </Form>
      <Form action={action} submit={(fields, form) => {
        const password = val(fields, "password");
        act("password", "Password set; they were signed out everywhere.", async () => {
          check(await api.PUT("/admin/users/{user}/password", { ...path(u.id), body: { password } }));
          form.reset();
        });
      }}>
        <label className="field"><span>New password</span><input name="password" type="password" required minLength={12} maxLength={256} autoComplete="new-password" aria-describedby={`password-hint-${u.id}`} />
          <span id={`password-hint-${u.id}`} className="hint" aria-hidden="true">At least 12 characters.</span></label>
        <FormError />
        <button type="submit" className="secondary">Set password</button>
        {said("password")}
      </Form>
      <div className="actions">
        <button className="secondary" disabled={action.busy} onClick={() => {
          ask({ title: `Issue a reset link for ${u.displayName}?`, detail: "They choose a new password with a one-time token that works for 24 hours. Setting it signs them out everywhere.", action: "Issue reset link" }, () => {
            act("access", "", async () => {
              const issued = data(await api.POST("/admin/users/{user}/password-reset", path(u.id)));
              setReset({ user: u.id, name: u.displayName, ...issued });
            });
          });
        }}>Issue reset link</button>
        <button className="secondary" disabled={action.busy} onClick={() => {
          ask({ title: `Sign ${u.displayName} out everywhere?`, detail: "Ends every session and API token.", action: "Sign out" }, () => {
            act("access", "Signed out everywhere.", async () => { check(await api.POST("/admin/users/{user}/sign-out", path(u.id))); });
          });
        }}>Sign out everywhere</button>
        {(u.totp || u.passkeys > 0) && <button className="secondary danger" disabled={action.busy} onClick={() => {
          ask({ title: `Reset two-step verification for ${u.displayName}?`, detail: "Removes their authenticator app, recovery codes and passkeys, and signs them out of every session.", action: "Reset" }, () => {
            act("access", "Two-step verification reset.", async () => { check(await api.DELETE("/admin/users/{user}/two-factor", path(u.id))); });
          });
        }}>Reset two-step verification</button>}
        {u.ssoLinked && <button className="secondary" disabled={action.busy} onClick={() => {
          ask({ title: `Unlink single sign-on for ${u.displayName}?`, detail: u.hasPassword ? "They can still sign in with their password." : "They have no password: set one first or they relink at their next sign-on.", action: "Unlink" }, () => {
            act("access", "Single sign-on unlinked.", async () => { check(await api.DELETE("/admin/users/{user}/sso", path(u.id))); });
          });
        }}>Unlink single sign-on</button>}
      </div>
      {said("access")}
      <Alert>{action.error}</Alert>
    </div>)}
  </section>;
}

/** The page where a person enters a recovery token. The token never goes in the URL, not even its fragment (A01-9). */
const resetLink = () => `${location.origin}/reset`;
