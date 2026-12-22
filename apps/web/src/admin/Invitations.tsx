import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import { api, check, data, message, pages } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { TokenNotice, useAdminAction } from "./common.tsx";

type Invite = components["schemas"]["Invite"];

/** /admin › Invitations: instance invitations make a password account without a workspace (docs/03, A03-7). */
export function Invitations() {
  const action = useAdminAction();
  const [invites, setInvites] = useState<Invite[]>();
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ email: string; token: string }>();
  const [version, setVersion] = useState(0);
  const load = useCallback(() => { setVersion((v) => v + 1); }, []);
  useEffect(() => {
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/admin/invites", { params: { query: cursor ? { cursor } : {} }, signal: request.signal }))).then(setInvites,
      (reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [version]);
  const link = `${location.origin}/invite`;
  return <section className="panel" aria-labelledby="instance-invites-title">
    {action.dialog}
    <h2 id="instance-invites-title">Invitations</h2>
    <p className="muted">An invitation lets one person create a password account on this instance, without joining a workspace.
      To bring someone into a workspace, invite them from that workspace’s Members settings instead. A token works for seven days; expired invitations leave the list, and you can invite the address again.</p>
    <Form className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
      const email = val(fields, "email").trim();
      setCreated(undefined);
      action.run(async () => {
        const result = data(await api.POST("/admin/invites", { body: { email } }));
        setCreated({ email: result.invite.email, token: result.token });
        form.reset();
        load();
      });
    }}>
      <label className="field"><span>Email</span><input id="instance-invite-email" name="email" type="email" required maxLength={320} /></label>
      <FormError />
      <button type="submit" disabled={action.busy}>Invite</button>
    </Form>
    {/* As for workspace invitations: the link carries no token; the token goes separately and is shown once (A03-2). */}
    {created && <TokenNotice key={created.token} link={link} token={created.token} both={`Create your account at ${link}\nInvitation token: ${created.token}`}
      onDone={() => { setCreated(undefined); focusSoon("instance-invite-email"); }}>
      Send {created.email} this link and the one-time invitation token below, privately. The token won’t be shown again.</TokenNotice>}
    <Alert>{error || action.error}</Alert>
    {invites && (invites.length === 0 ? <p className="muted">No open invitations.</p> : <ul className="records">{invites.map((invite) =>
      <li key={invite.id} className="trash-row">
        <span>{invite.email} <span className="muted">· expires <time dateTime={invite.expiresAt}>{formatDateTime(invite.expiresAt, { dateStyle: "medium", timeStyle: "short" })}</time></span></span>
        <button className="quiet danger" disabled={action.busy} onClick={() => {
          ask({ title: `Revoke the invitation for ${invite.email}?`, detail: "Its token stops working at once.", action: "Revoke" }, () => {
            action.run(async () => {
              check(await api.DELETE("/admin/invites/{invite}", { params: { path: { invite: invite.id } } }));
              load();
            });
          });
        }}>Revoke<span className="visually-hidden"> {invite.email}</span></button>
      </li>)}</ul>)}
  </section>;
}
