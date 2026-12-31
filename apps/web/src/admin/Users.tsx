import type { components } from "@schoty/sdk";
import { Fragment, useState } from "react";
import { api, check, data, pages } from "../api.ts";
import { focusAfter, focusSoon } from "../focus.ts";
import { Alert, Field, Form, FormError, val } from "../forms.tsx";
import { ask } from "../confirm.tsx";
import { counted } from "../naming.ts";
import { formatDateTime } from "../time.ts";
import { SaveBar, TokenNotice, useAdminAction } from "./common.tsx";
import { useChanges } from "./changes.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { TableScroll } from "../Table.tsx";
import { useAdminList } from "./adminList.ts";
import { MoreMenu } from "../ux/Menu.tsx";
import { FormActions } from "../Dialog.tsx";

type User = components["schemas"]["AdminUser"];

type Show = "all" | "active" | "disabled" | "admins" | "placeholders";
const showLabel: Record<Show, string> = { all: "Everyone", active: "Active", disabled: "Disabled", admins: "Instance administrators", placeholders: "Import placeholders" };
type Sort = "name" | "newest" | "oldest";
const PAGE = 50;

/** The people a search and a filter leave, in order. The search looks in names and email addresses. */
export function findPeople(users: User[], query: string, show: Show, sort: Sort): User[] {
  const wanted = query.trim().toLowerCase();
  const shown = users.filter((u) => (u.displayName.toLowerCase().includes(wanted) || u.email.toLowerCase().includes(wanted)) && (
    show === "all" || (show === "admins" ? u.isInstanceAdmin : show === "placeholders" ? u.importPlaceholder === true : u.status === show && (show === "active" || !u.importPlaceholder))));
  return shown.sort((a, b) => sort === "name" ? a.displayName.localeCompare(b.displayName) || a.email.localeCompare(b.email)
    : (sort === "newest" ? -1 : 1) * (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
}

const signIns = (u: User) => [u.hasPassword && "password", u.ssoLinked && "single sign-on", u.totp && "authenticator", u.passkeys > 0 && counted(u.passkeys, "passkey")].filter(Boolean).join(", ") || "none";

const readUsers = (signal: AbortSignal) => pages(async (cursor) => data(await api.GET("/admin/users", { params: { query: cursor ? { cursor } : {} }, signal })));

/** Every person's account and security settings, for instance administrators (ADR 0081). The page waits for the first answer (`onReady`). */
export function Users({ self, onReady }: { self: string; onReady: () => void }) {
  const { rows: users, error, busy, load } = useAdminList(readUsers, onReady);
  const [open, setOpen] = useState<string>();
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useState<Sort>("name");
  const [limit, setLimit] = useState(PAGE);
  const found = findPeople(users ?? [], query, show, sort);
  // The one being managed stays, also when a change just made takes them out of the filter.
  const rows = found.slice(0, limit);
  const managed = users?.find((u) => u.id === open);
  if (managed && !rows.includes(managed)) rows.push(managed);
  const more = found.length - Math.min(found.length, limit);
  return <section className="panel" aria-labelledby="users-title">
    <h2 id="users-title">People</h2>
    <p className="muted">Every change is recorded in the instance audit log.</p>
    {error !== undefined && <LoadFailed inline what="The people" error={error} busy={busy} onRetry={load} />}
    {users && <>
      <div className="inline-form people-filters" role="search" aria-label="Find people">
        <label className="field"><span>Name or email</span><input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} /></label>
        <label className="field"><span>Show</span><select value={show} onChange={(event) => { setShow(event.target.value as Show); setLimit(PAGE); }}>
          {(Object.keys(showLabel) as Show[]).filter((item) => item !== "placeholders" || show === item || users.some((u) => u.importPlaceholder)).map((item) => <option key={item} value={item}>{showLabel[item]}</option>)}
        </select></label>
        <label className="field"><span>Sort by</span><select value={sort} onChange={(event) => { setSort(event.target.value as Sort); }}>
          <option value="name">Name</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
      </div>
      <p className="muted" aria-live="polite">{found.length === users.length ? counted(users.length, "person", "people") : `${String(found.length)} of ${String(users.length)} people`}</p>
      {rows.length > 0 && <TableScroll label="Accounts" actions cards><table className="issues people">
        <thead><tr><th scope="col">Person</th><th scope="col">Status</th><th scope="col">Sign-in</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{rows.map((u) => <Fragment key={u.id}>
          <tr className={u.status === "disabled" ? "off" : undefined}>
            <td>{u.displayName}{u.id === self && <span className="muted"> (you)</span>}{u.isInstanceAdmin && <> <span className="chip-note">Instance admin</span></>}<br /><span className="muted">{u.email}</span></td>
            <td>{u.status === "active" ? "Active" : <span className="chip-off">{u.importPlaceholder ? "Import placeholder" : "Disabled"}</span>}</td>
            <td className="muted">{signIns(u)}</td>
            {/* The panel opens under the row and takes focus to its heading; Close brings it back. */}
            <td><button id={`manage-${u.id}`} className="secondary" aria-expanded={open === u.id} aria-controls={open === u.id ? `person-${u.id}` : undefined}
              onClick={() => { if (open === u.id) setOpen(undefined); else { setOpen(u.id); focusSoon(`person-${u.id}-title`); } }}>Manage<span className="visually-hidden"> {u.displayName}</span></button></td>
          </tr>
          {open === u.id && <tr className="detail-row"><td colSpan={4}><Person user={u} self={u.id === self} load={load} onClose={() => { setOpen(undefined); focusSoon(`manage-${u.id}`); }} /></td></tr>}
        </Fragment>)}</tbody>
      </table></TableScroll>}
      {found.length === 0 && <p className="muted">Nobody matches. <button type="button" className="secondary" onClick={() => { setQuery(""); setShow("all"); }}>Show everyone</button></p>}
      {more > 0 && <button type="button" className="secondary" onClick={() => { setLimit(limit + PAGE); }}>Show {Math.min(PAGE, more)} more</button>}
    </>}
  </section>;
}

type Spot = "details" | "password" | "access";

/** Managing one account. It is mounted for as long as it is open, so what it showed (a one-time token, a notice) goes with it. */
function Person({ user: u, self, load, onClose }: { user: User; self: boolean; load: () => void; onClose: () => void }) {
  const action = useAdminAction();
  // What came of the last change, said next to the control that made it (P21-001).
  const [notice, setNotice] = useState<{ at: Spot; text: string }>();
  const said = (at: Spot) => notice?.at === at && <p role="status" className="notice">{notice.text}</p>;
  // A reset token is shown once, beside (never inside) the /reset link (A01-9).
  const [reset, setReset] = useState<{ token: string; expiresAt: string }>();
  const act = (at: Spot, text: string, task: () => Promise<void>) => {
    setNotice(undefined);
    setReset(undefined);
    action.run(async () => { await task(); load(); if (text) setNotice({ at, text }); });
  };
  const path = { params: { path: { user: u.id } } };
  // An account has no version to check, so a save sends only what was changed here: what another administrator did to the
  // rest meanwhile (disabled it, took its administration away) stays.
  const form = useChanges({ displayName: u.displayName, email: u.email, status: u.status, isInstanceAdmin: u.isInstanceAdmin });
  const title = `person-${u.id}-title`;
  const disabled = u.status === "disabled";
  const issueReset = () => {
    const issue = async () => { setReset(data(await api.POST("/admin/users/{user}/password-reset", path))); };
    // Issuing a link changes nothing until it is used, so it is not asked about (Flow); the notice says what it does.
    if (!disabled) { act("access", "", issue); return; }
    // A disabled account could not use the token: enabling comes first, and is said (P21-006).
    ask({ title: `Enable ${u.displayName} and issue a reset link?`, detail: "The account is disabled, so nobody can sign in to it or set its password. Enabling it lets whoever has the one-time token choose a password and sign in, with the access the account still has.", action: "Enable and issue link", tone: "primary" }, () => {
      act("access", "The account is enabled.", async () => {
        check(await api.PATCH("/admin/users/{user}", { ...path, body: { status: "active" } }));
        await issue();
      });
    });
  };
  return <div id={`person-${u.id}`} role="group" className="person-panel" aria-label={`Manage ${u.displayName}`}>
    {action.dialog}
    <div className="section-head"><h3 id={title} tabIndex={-1}>{u.displayName}</h3>
      <button type="button" className="secondary" onClick={onClose}>Close<span className="visually-hidden"> {u.displayName}</span></button></div>
    {u.importPlaceholder && <p className="notice">An import made this account so that the work of somebody who had none here keeps its author. Nobody can sign in to it, and it goes when its workspace is deleted permanently.
      To let the person in, set their email address and the status Active, save, then issue a reset link.</p>}
    <Form action={action} submit={() => {
      const { changes } = form;
      if (Object.keys(changes).length === 0) { setNotice({ at: "details", text: "Nothing to save: you have not changed anything." }); return; }
      const save = () => { act("details", "Saved.", async () => {
        const result = await api.PATCH("/admin/users/{user}", { ...path, body: changes });
        // A refusal about the account itself (its workspace’s last owner, …): the controls say again what is stored.
        if (result.error && !result.error.fieldErrors?.length && result.error.code !== "email_taken" && result.error.code !== "recent_auth_required") form.undo("status", "isInstanceAdmin");
        check(result);
        form.saved(changes);
      }); };
      // What takes access away, or gives power over the whole instance, is asked about first (P21-004).
      const disables = changes.status === "disabled", promotes = changes.isInstanceAdmin === true;
      if (!disables && !promotes) { save(); return; }
      ask(disables
        ? { title: `Disable ${u.displayName}?`, detail: `They are signed out everywhere at once, their API tokens are revoked, and they can’t sign in until you enable the account.${promotes ? " You also make them an instance administrator." : ""}`, action: "Disable" }
        : { title: `Make ${u.displayName} an instance administrator?`, detail: "They can manage every account and every workspace on this instance, reset passwords and make other administrators.", action: "Make administrator", tone: "primary" }, save);
    }}>
      <label className="field"><span>Display name</span><input name="name" value={form.value.displayName} onChange={(event) => { form.set({ displayName: event.target.value }); }} required maxLength={200} /></label>
      <label className="field"><span>Email</span><input name="email" type="email" value={form.value.email} onChange={(event) => { form.set({ email: event.target.value }); }} required maxLength={320} /></label>
      <label className="field"><span>Status</span><select name="status" value={form.value.status} onChange={(event) => { form.set({ status: event.target.value as User["status"] }); }} disabled={self}>
        <option value="active">Active</option><option value="disabled">Disabled (signed out everywhere)</option></select></label>
      <label className="check"><input type="checkbox" name="admin" checked={form.value.isInstanceAdmin} onChange={(event) => { form.set({ isInstanceAdmin: event.target.checked }); }} disabled={self} /> Instance administrator</label>
      <FormError />
      <SaveBar dirty={Object.keys(form.changes).length > 0}><button type="submit">Save</button></SaveBar>
      {said("details")}
    </Form>
    {/* One's own password and sessions are on the account page, which asks for the current password (P21-013). */}
    {self ? <p>This is your own account. Change your password, two-step verification and sessions on <a href="/account?next=%2Fadmin">your account page</a>.</p> : <>
      {reset && <TokenNotice key={reset.token} link={resetLink()} token={reset.token} both={`Choose a new password at ${resetLink()}\nRecovery token: ${reset.token}`}
        onDone={() => { setReset(undefined); focusSoon(title); }}>
        Send {u.displayName} this link and the one-time recovery token below, privately. The token works once, until {formatDateTime(reset.expiresAt)}, and won’t be shown again.</TokenNotice>}
      {!u.importPlaceholder && <Form action={action} submit={(fields, element) => {
        const password = val(fields, "password");
        ask({ title: `Set a new password for ${u.displayName}?`, detail: `Their old password stops working and they are signed out everywhere.${disabled ? " The account stays disabled." : ""}`, action: "Set password" }, () => {
          act("password", "Password set; they were signed out everywhere.", async () => {
            check(await api.PUT("/admin/users/{user}/password", { ...path, body: { password } }));
            element.reset();
          });
        });
      }}>
        <Field label="New password" name="password" type="password" autoComplete="new-password" />
        <FormError />
        <FormActions><button type="submit" className="secondary">Set password</button></FormActions>
        {said("password")}
      </Form>}
      {/* The frequent one in view, the rare and destructive ones behind "…", danger last (Hick's law, Pareto, serial position). */}
      <div className="actions">
        {!u.importPlaceholder && <button className="secondary" disabled={action.busy} onClick={issueReset}>Issue reset link</button>}
        {(!disabled || u.totp || u.passkeys > 0 || u.ssoLinked) && <MoreMenu label={`More actions for ${u.displayName}`} items={[
          ...(!disabled ? [{ label: "Sign out everywhere", disabled: action.busy, run: () => {
            ask({ title: `Sign out ${u.displayName} everywhere?`, object: `${u.displayName} (${u.email})`, detail: "Ends every session and API token of theirs.", action: "Sign out" }, () => {
              act("access", "Signed out everywhere.", async () => { check(await api.POST("/admin/users/{user}/sign-out", path)); });
            });
          } }] : []),
          ...(u.ssoLinked ? [{ label: "Unlink single sign-on", disabled: action.busy, run: () => {
            ask({ title: `Unlink single sign-on for ${u.displayName}?`, detail: u.hasPassword ? "They can still sign in with their password." : "They have no password: set one first or they relink at their next sign-on.", action: "Unlink" }, () => {
              act("access", "Single sign-on unlinked.", async () => { check(await api.DELETE("/admin/users/{user}/sso", path)); focusAfter(title); });
            });
          } }] : []),
          ...(u.totp || u.passkeys > 0 ? [{ label: "Reset two-step verification", danger: true, disabled: action.busy, run: () => {
            ask({ title: `Reset two-step verification for ${u.displayName}?`, object: `${u.displayName} (${u.email})`, detail: "Removes their authenticator app, recovery codes and passkeys, and signs them out of every session.", action: "Reset" }, () => {
              act("access", "Two-step verification reset.", async () => { check(await api.DELETE("/admin/users/{user}/two-factor", path)); focusAfter(title); });
            });
          } }] : []),
        ]} />}
      </div>
      {said("access")}
    </>}
    <Alert>{action.error}</Alert>
  </div>;
}

/** The page where a person enters a recovery token. The token never goes in the URL, not even its fragment (A01-9). */
const resetLink = () => `${location.origin}/reset`;
