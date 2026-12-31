import { useState } from "react";
import type { Me } from "./Auth.tsx";
import { api, check, problemCode } from "./api.ts";
import { Field, Form, FormError, fieldError, useAction, val } from "./forms.tsx";
import { FormActions } from "./Dialog.tsx";
import { Button } from "./ux/Button.tsx";
import { Notice } from "./ux/Notice.tsx";

/** Account › Password: change it with the current one, or set one after signing up with single sign-on. */
export function Password({ user, onChanged }: { user: Me; onChanged: () => Promise<void> }) {
  const action = useAction();
  const [has, setHas] = useState(user.hasPassword !== false);
  const [done, setDone] = useState("");
  const [needSSO, setNeedSSO] = useState(false);
  const sso = "/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next: "/account" }).toString();
  return <section className="panel" aria-labelledby="password-title">
    <h3 id="password-title">Password</h3>
    {!has && <p>You signed in with single sign-on and have no password yet. Set one to also sign in with your email.</p>}
    <Form action={action} submit={(fields, form) => void action.run(async () => {
      setDone("");
      setNeedSSO(false);
      const next = val(fields, "newPassword");
      if (next !== val(fields, "confirm")) throw fieldError("The new passwords don’t match.", "confirm");
      try {
        check(await api.PUT("/me/password", { body: { newPassword: next, ...(has && { currentPassword: val(fields, "currentPassword") }) } }));
      } catch (error) {
        if (problemCode(error) === "recent_auth_required") { setNeedSSO(true); return; }
        throw error;
      }
      setDone(has ? "Password changed. Your other sessions were signed out." : "Password set.");
      setHas(true);
      // The passwords do not stay on the page, and the list of sessions shows what is left of them (P01-010).
      form.reset();
      await onChanged();
    })} refuses={{ invalid_credentials: ["currentPassword"] }}>
      {has && <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" />}
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" />
      <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" hint="" />
      <FormError />
      {/* Filled only while this form is being filled in: the account page has several forms and keeps one filled button (Von Restorff effect). */}
      <FormActions><Button type="submit" variant="secondary" className="edit-primary" busy={action.busy} busyLabel={has ? "Changing…" : "Setting…"}>{has ? "Change password" : "Set password"}</Button></FormActions>
    </Form>
    {needSSO && <Notice tone="info">For your security, <a href={sso}>sign in again with single sign-on</a>, then set your password.</Notice>}
    {done && <Notice tone="success">{done}</Notice>}
  </section>;
}
