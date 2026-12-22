import { useEffect, useState } from "react";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, check, problemCode } from "../api.ts";
import { trigger } from "../focus.ts";
import { Form, FormError, useAction, val } from "../forms.tsx";

/** Thrown by an action to have the password asked before it goes on, as the server's `recent_auth_required` does. */
export class ConfirmPassword extends Error {}

/**
 * Runs an admin action. When the server asks for recent authentication,
 * it asks for the password, re-authenticates, and retries the same action.
 */
export function useAdminAction() {
  const action = useAction();
  const confirm = useAction();
  // `from` is what started the action: the retry reports to the same form and focus goes back there.
  const [retry, setRetry] = useState<{ task: () => Promise<void>; from: HTMLElement | undefined }>();
  // The single sign-on way back is offered only when the instance has a provider (A01-3).
  const [provider, setProvider] = useState<string>();
  const asking = Boolean(retry);
  useEffect(() => {
    if (!asking) return;
    const request = new AbortController();
    void api.GET("/instance", { signal: request.signal }).then(({ data: instance }) => { setProvider(instance?.oidcProvider ?? undefined); }, () => undefined);
    return () => { request.abort(); };
  }, [asking]);
  function run(task: () => Promise<void>, from = trigger()) {
    void action.run(async () => {
      try {
        await task();
      } catch (error) {
        if (error instanceof ConfirmPassword || problemCode(error) === "recent_auth_required") { confirm.clear(); setRetry({ task, from }); return; }
        throw error;
      }
    }, from);
  }
  const dialog = retry && <Dialog title="Confirm your password" returnFocus={() => retry.from} onClose={() => { setRetry(undefined); }}>
    <Form action={confirm} submit={(fields) => void confirm.run(async () => {
      check(await api.POST("/auth/reauthenticate", { body: { password: val(fields, "password") } }));
      setRetry(undefined);
      run(retry.task, retry.from);
    })}>
      <p>This change needs a recent sign-in.</p>
      {provider && <p className="muted">No password? <a href={"/api/v2/auth/oidc/start?" + new URLSearchParams({ mode: "login", next: location.pathname + location.search }).toString()}>Sign in again with {provider}</a>.</p>}
      <label className="field"><span>Password</span><input name="password" type="password" required autoComplete="current-password" data-autofocus /></label>
      <FormError />
      <DialogActions><button type="submit">Confirm and continue</button></DialogActions>
    </Form>
  </Dialog>;
  return { ...action, busy: action.busy || confirm.busy, run, dialog };
}

export const workspaceRoles = ["owner", "admin", "member", "guest"] as const;
export const invitedRoles = ["admin", "member", "guest"] as const;
export const grantRoles = ["manager", "contributor", "viewer", "guest-commenter"] as const;
export const roleLabel: Record<string, string> = {
  owner: "Owner", admin: "Admin", member: "Member", guest: "Guest",
  manager: "Manager", contributor: "Contributor", viewer: "Viewer", "guest-commenter": "Guest commenter",
};
/** A role with its indefinite article: "an Admin", "a Member" (A03-17). */
export const withArticle = (role: string) => {
  const label = roleLabel[role] ?? role;
  return `${/^[aeiou]/iu.test(label) ? "an" : "a"} ${label}`;
};

export function Forbidden() {
  return <p className="notice">You don’t have permission to manage this. Ask a workspace admin.</p>;
}

export { slugify } from "../naming.ts";
