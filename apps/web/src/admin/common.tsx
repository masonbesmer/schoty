import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, check, problemCode } from "../api.ts";
import { trigger } from "../focus.ts";
import { CopyButton, Field, Form, FormError, useAction, val } from "../forms.tsx";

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
      <p>This needs a recent sign-in. Type your password to go on.</p>
      {provider && <p className="muted">No password? <a href={"/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next: location.pathname + location.search }).toString()}>Sign in again with {provider}</a>.</p>}
      <Field label="Password" name="password" type="password" autoComplete="current-password" data-autofocus />
      <FormError />
      <DialogActions><button type="submit">Confirm and continue</button></DialogActions>
    </Form>
  </Dialog>;
  return { ...action, busy: action.busy || confirm.busy, run, dialog };
}

/**
 * A link and the one-time token that goes with it, shown once: the token is never in the link (A03-2). It takes focus and
 * the middle of the window when it appears, as `ShownOnce` does; Done puts it away, and the caller moves focus on.
 */
export function TokenNotice({ link, token, both, onDone, children }: { link: string; token: string; both: string; onDone: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "center" });
  }, []);
  return <div ref={ref} className="notice token-notice" role="status" tabIndex={-1}>
    <p>{children}</p>
    <code className="command">{link}</code>
    <div className="actions"><CopyButton text={link}>Copy link</CopyButton></div>
    <code className="one-time">{token}</code>
    <div className="actions">
      <CopyButton text={token}>Copy token</CopyButton>
      <CopyButton text={both}>Copy link and token</CopyButton>
    </div>
    <button type="button" className="secondary" onClick={onDone}>Done</button>
  </div>;
}

/**
 * A select left to the browser that takes in a newer stored value until the person picks another, as inputs with a default
 * value do by themselves. Without this a save against the newest version would write back the older choice.
 */
export function StoredSelect({ defaultValue, ...rest }: Omit<ComponentProps<"select">, "defaultValue" | "ref"> & { defaultValue: string }) {
  const ref = useRef<HTMLSelectElement>(null);
  const shown = useRef(defaultValue);
  useLayoutEffect(() => {
    if (ref.current?.value === shown.current) ref.current.value = defaultValue;
    shown.current = defaultValue;
  }, [defaultValue]);
  return <select {...rest} ref={ref} defaultValue={defaultValue} />;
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

/** Said in a settings page to someone who may not use it: what it is, and who may. */
export function Forbidden({ what = "this", who = "workspace owners and admins" }: { what?: string | undefined; who?: string }) {
  return <p className="notice">Only {who} manage {what}.</p>;
}

export { slugify } from "../naming.ts";
