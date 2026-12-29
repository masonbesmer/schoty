import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, check, problemCode } from "../api.ts";
import { trigger } from "../focus.ts";
import { CopyButton, Field, Form, FormError, useAction, val } from "../forms.tsx";
import type { CompareOption } from "../ux/Compare.tsx";
import { Marker } from "../ux/Marker.tsx";
import { Notice } from "../ux/Notice.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";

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
 * the middle of the window when it appears, as `ShownOnce` does; Done puts it away, and the caller moves focus on. The two
 * things to send are numbered, and the token is shown in groups (chunking).
 */
export function TokenNotice({ link, token, both, onDone, children }: { link: string; token: string; both: string; onDone: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "center" });
  }, []);
  return <div ref={ref} className="notice token-notice" role="status" tabIndex={-1}>
    <p>{children}</p>
    <p className="token-notice-step"><span className="token-notice-number" aria-hidden="true">1</span>The link</p>
    <code className="command">{link}</code>
    <div className="actions"><CopyButton text={link}>Copy link</CopyButton></div>
    <p className="token-notice-step"><span className="token-notice-number" aria-hidden="true">2</span>The one-time token</p>
    <Secret text={token} />
    <div className="actions">
      <CopyButton text={token}>Copy token</CopyButton>
      <CopyButton text={both}>Copy link and token</CopyButton>
    </div>
    <button type="button" className="secondary" onClick={onDone}>Done</button>
  </div>;
}

/**
 * A secret, token or key shown once, in groups of four that are easier to read over and type (Miller's law, chunking). The
 * gaps are drawn, not typed: copying or selecting it gives the secret exactly, without spaces. A prefix such as `schoty_pat_`
 * stays whole.
 */
export function Secret({ text, className = "one-time" }: { text: string; className?: string }) {
  const { prefix, groups } = secretGroups(text);
  // The text of the element is the secret exactly (the groups are spans without spaces): what assistive technology reads,
  // what a selection copies and what a test reads back.
  return <code className={`${className} grouped`} translate="no">{prefix && <span>{prefix}</span>}{groups.map((group, at) => <span key={at}>{group}</span>)}</code>;
}

/**
 * A secret's kind prefix ("schoty_pat_": one or two lower-case words, each ending in "_") and the rest in groups of four. The
 * random part may itself hold "_" (base64url), so the prefix is read from the start, never from the last "_".
 */
export function secretGroups(text: string): { prefix: string; groups: string[] } {
  const prefix = /^[a-z][a-z0-9]*_(?:[a-z][a-z0-9]*_)?/u.exec(text)?.[0] ?? "";
  return { prefix, groups: text.slice(prefix.length).match(/.{1,4}/gu) ?? [] };
}

/**
 * The end of a settings form: its one primary button first, by the last field (Fitts's law), then "Not saved" while it holds
 * changes (Zeigarnik effect), or "Saved." once a save went through (Doherty threshold). While it has changes the bar stays at
 * the bottom of the window, so the way to save is in reach however long the form is.
 */
export function SaveBar({ dirty, saved = false, children }: { dirty: boolean; saved?: boolean; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  // Once it sticks to the bottom of the window it must not cover the field being typed in (WCAG 2.4.11, Fitts's law): that
  // field moves up out from under it (the page's scroll padding keeps the bar's height clear, settings.css).
  useLayoutEffect(() => {
    const element = bar.current;
    if (!dirty || !element) return;
    const field = document.activeElement;
    if (!(field instanceof HTMLElement) || field === document.body || element.contains(field)) return;
    const box = field.getBoundingClientRect(), top = element.getBoundingClientRect().top;
    if (box.bottom > top && box.top < window.innerHeight) field.scrollIntoView({ block: "nearest" });
  }, [dirty]);
  return <div ref={bar} className="actions save-bar" data-dirty={dirty || undefined}>
    {children}
    {dirty ? <Marker tone="unsaved">Not saved</Marker> : saved && <span role="status" className="muted">Saved.</span>}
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

/**
 * The searchable select (`SearchSelect`) for choices that come from data, left to the form like `StoredSelect`: its value goes in
 * a hidden input under `name` for the form to read, and it takes in a newer stored value until the person picks another.
 */
export function StoredSearchSelect({ defaultValue, ...rest }: Omit<ComponentProps<typeof SearchSelect>, "value" | "onChange"> & { defaultValue: string }) {
  const [value, setValue] = useState(defaultValue);
  const [stored, setStored] = useState(defaultValue);
  if (defaultValue !== stored) {
    setStored(defaultValue);
    if (value === stored) setValue(defaultValue);
  }
  return <SearchSelect {...rest} value={value} onChange={setValue} />;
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

/*
 * Roles side by side (choice overload, cognitive bias): each role with one sentence and the same list of what it may do, so the
 * differences are seen, not remembered between screens. The safe everyday role is recommended and is the default.
 */
export const workspaceRoleFacts = [
  "Read the projects they are granted",
  "Read projects shared with the whole workspace",
  "Create, edit and move issues where granted",
  // Not "email": the Members page's own Email field is found by that word.
  "See the full member list and contact details",
  "Create projects, invite people, change settings",
  "Manage owners and admins, require two-step verification, delete the workspace",
] as const;
const workspaceRoleCards: Record<string, Pick<CompareOption, "summary" | "has">> = {
  owner: { summary: "Runs the workspace.", has: [true, true, true, true, true, true] },
  admin: { summary: "Manages projects, people and settings.", has: [true, true, true, true, true, false] },
  member: { summary: "Does the daily work in their projects.", has: [true, true, true, false, false, false] },
  guest: { summary: "Sees only the projects shared with them.", has: [true, false, false, false, false, false] },
};
/** The cards of these workspace roles, least power first. */
export const workspaceRoleOptions = (roles: readonly string[]): CompareOption[] =>
  [...roles].reverse().map((role) => ({ id: role, title: roleLabel[role] ?? role, ...(workspaceRoleCards[role] ?? { has: [] }) }));

export const grantRoleFacts = ["Read issues", "Comment", "Create, edit and move issues", "Approve plans and status changes", "Change the project’s settings and access"] as const;
const grantRoleCards: Record<string, Pick<CompareOption, "summary" | "has">> = {
  viewer: { summary: "Reads, changes nothing.", has: [true, false, false, false, false] },
  "guest-commenter": { summary: "Reads and comments.", has: [true, true, false, false, false] },
  contributor: { summary: "Does the work.", has: [true, true, true, true, false] },
  manager: { summary: "Runs the project.", has: [true, true, true, true, true] },
};
/** The cards of the project roles, least power first; one not in `allowed` is shown but off, with `why`. */
export const grantRoleOptions = (allowed: readonly string[], why: string): CompareOption[] =>
  ["viewer", "guest-commenter", "contributor", "manager"].map((role) => ({
    id: role, title: roleLabel[role] ?? role, ...(grantRoleCards[role] ?? { has: [] }),
    ...(!allowed.includes(role) && { disabled: true, note: why }),
  }));

/** Said in a settings page to someone who may not use it: what it is, who may, and the way on (Flow: no dead ends). */
export function Forbidden({ what = "this", who = "workspace owners and admins" }: { what?: string | undefined; who?: string }) {
  return <Notice tone="info" live={false} title={`Only ${who} manage ${what}.`}>Ask one of them if something here needs to change.</Notice>;
}

export { slugify } from "../naming.ts";
