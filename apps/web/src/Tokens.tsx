import "./css/tokens.css";
import type { components } from "@schoty/sdk";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, CopyButton, Form, FormError, val } from "./forms.tsx";
import { Secret, useAdminAction } from "./admin/common.tsx";
import { ask } from "./confirm.tsx";
import { focusSoon, nextRow } from "./focus.ts";
import { formatDate, formatDateTime } from "./time.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { ShownOnce } from "./ShownOnce.tsx";
import { TableScroll } from "./Table.tsx";
import { inUse, oldTokens, presetOf, tokenPresets } from "./tokenState.ts";
import { FormActions } from "./Dialog.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { Button } from "./ux/Button.tsx";
import { CompareChoice } from "./ux/Compare.tsx";
import { FieldGroup } from "./ux/Layout.tsx";
import { SkeletonTable } from "./ux/Skeleton.tsx";
import { fill } from "./ux/remember.ts";

type Token = components["schemas"]["APIToken"];
type Scope = components["schemas"]["APITokenScope"];
// A Claude Code MCP config entry that reads the token from the environment, so it stays
// out of shell history and config files.
function mcpConfig(url: string): string {
  return JSON.stringify({ mcpServers: { schoty: { type: "http", url, headers: { Authorization: "Bearer ${SCHOTY_MCP_TOKEN}" } } } });
}

export type TokenInput = components["schemas"]["APITokenInput"];
export type TokenCreated = components["schemas"]["APITokenCreated"];

const scopes: { id: Scope; label: string }[] = [
  { id: "issues:read", label: "Read issues, projects and comments" },
  { id: "issues:write", label: "Create and edit issues, transitions and comments" },
  { id: "agent", label: "Agent protocol" },
  { id: "mcp", label: "MCP server" },
  { id: "settings", label: "Read and change workspace settings, members and roles included" },
];
const lifetimes = [30, 90, 365];
const mcpURL = `${window.location.origin}/mcp`;
/** Rows over which the list gets a filter (choice overload). */
const FILTER_FROM = 8;

const scopeLabels = (token: Token) => token.scopes.map((id) => scopes.find((scope) => scope.id === id)?.label ?? id).join(", ");
const day = (at: string) => <time dateTime={at}>{formatDate(at)}</time>;

function Expiry({ token }: { token: Token }) {
  if (token.revokedAt) return <>Revoked {day(token.revokedAt)}</>;
  if (!token.expiresAt) return <>Never</>;
  return inUse(token) ? day(token.expiresAt) : <>Expired {day(token.expiresAt)}</>;
}

/**
 * API tokens of one owner: list, create (secret shown once) and revoke. load must keep its
 * identity while the owner stays the same. Tokens that no longer work are out of the way until asked for: they can't be
 * removed, and the audit log has them too. Only a person's own tokens can have the settings scope (ADR 0201).
 *
 * Laws of UX: a token starts from what it is for (choice overload, Hick's law: a few purposes side by side, the safe read-only
 * one recommended and picked), its scopes follow and can still be changed one by one; the MCP set-up is folded away until
 * wanted (Pareto); the secret is shown once in groups of four (chunking).
 */
export function Tokens({ owner, personal = false, load, create, revoke }: {
  owner: string; personal?: boolean; load: () => Promise<Token[]>; create: (input: TokenInput) => Promise<TokenCreated>; revoke: (id: string) => Promise<void>;
}) {
  const action = useAdminAction();
  const id = useId();
  const [tokens, setTokens] = useState<Token[]>();
  const [loadError, setLoadError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  // The attempt that failed: a later one is under way, and its error stays until that answers (LoadFailed keeps its place and focus).
  const [failedAt, setFailedAt] = useState(-1);
  const [showOld, setShowOld] = useState(false);
  const [secret, setSecret] = useState<TokenCreated>();
  const [filter, setFilter] = useState("");
  const offered = scopes.filter((scope) => personal || scope.id !== "settings");
  const [chosen, setChosen] = useState<Scope[]>(["issues:read"]);
  // The scope ticks are folded away until someone wants to change them one by one, or the scopes match no purpose.
  const [customise, setCustomise] = useState(false);
  const scopesField = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    let live = true;
    load().then((items) => { if (live) { setTokens(items); setLoadError(undefined); } }, (error: unknown) => { if (live) { setLoadError(error); setFailedAt(attempt); } });
    return () => { live = false; };
  }, [load, attempt]);
  const refresh = async () => { setTokens(await load()); };
  if (loadError !== undefined) return <LoadFailed inline what="The tokens" error={loadError} busy={attempt !== failedAt} onRetry={() => { setAttempt((n) => n + 1); }} />;
  if (!tokens) return <SkeletonTable label="Loading tokens…" columns={5} rows={2} />;
  const old = oldTokens(tokens);
  const current = showOld ? tokens : tokens.filter((token) => inUse(token));
  const wanted = filter.trim().toLowerCase();
  const shown = wanted ? current.filter((token) => `${token.name} ${token.prefix} ${scopeLabels(token)}`.toLowerCase().includes(wanted)) : current;
  const preset = presetOf(chosen);
  const presets = tokenPresets.filter((item) => item.scopes.every((scope) => offered.some((offer) => offer.id === scope)));

  return <div className="tokens">
    {action.dialog}
    <Alert>{action.error}</Alert>
    {/* What belongs here and the one way to start (paradox of the active user): the form below, its first field focused. */}
    {tokens.length === 0 && <EmptyState icon="settings" title="No tokens yet." action={<button type="button" className="secondary" onClick={() => { focusSoon(`${id}-name`); }}>Make a token</button>}>
      A token lets a script, an integration or an AI assistant act for {owner}.</EmptyState>}
    {tokens.length > 0 && current.length === 0 && <p className="muted">No active tokens.</p>}
    {current.length >= FILTER_FROM && <div className="table-filter" role="search" aria-label={`Tokens of ${owner}`}>
      <label className="field"><span>Filter tokens</span><input {...fill.search()} value={filter} onChange={(event) => { setFilter(event.target.value); }} /></label>
      <p className="muted" aria-live="polite">{wanted ? `${String(shown.length)} of ${String(current.length)}` : ""}</p>
    </div>}
    {shown.length > 0 && <TableScroll label="Token list" actions cards><table className="issues">
      <caption className="visually-hidden">Tokens of {owner}</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Token</th><th scope="col">Scopes</th><th scope="col">Expires</th><th scope="col">Last used</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{shown.map((token) => <tr key={token.id} className={inUse(token) ? undefined : "off"}>
        <td>{token.name}</td>
        <td><code>{token.prefix}…</code></td>
        <td>{scopeLabels(token)}</td>
        <td><span><Expiry token={token} /></span></td>
        <td>{token.lastUsedAt ? <time dateTime={token.lastUsedAt}>{formatDateTime(token.lastUsedAt)}</time> : "Never"}</td>
        <td className="actions">{!token.revokedAt && <button id={`revoke-${token.id}`} className="quiet danger" disabled={action.busy} onClick={(event) => {
          const next = nextRow(event.currentTarget);
          ask({ title: `Revoke the token ${token.name}?`, detail: "Anything using it stops working.", action: "Revoke" }, () => {
            action.run(async () => {
              await revoke(token.id);
              await refresh();
              focusSoon(next()?.id ?? `${id}-old`);
            });
          });
        }}>Revoke<span className="visually-hidden"> {token.name}</span></button>}</td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {wanted && shown.length === 0 && current.length > 0 && <p className="muted">No token matches “{filter.trim()}”. <button type="button" className="link" onClick={() => { setFilter(""); }}>Show all tokens</button></p>}
    {old.count > 0 && <button id={`${id}-old`} type="button" className="quiet old-tokens" aria-expanded={showOld} onClick={() => { setShowOld(!showOld); }}>{showOld ? "Hide" : "Show"} {old.what} ({old.count})</button>}
    {secret && <ShownOnce key={secret.token.id} says={<>Copy the token “{secret.token.name}” now. It won’t be shown again.</>}>
      <Secret text={secret.secret} />
      <div className="actions">
        <CopyButton text={secret.secret}>Copy token</CopyButton>
        <button type="button" className="secondary" onClick={() => { setSecret(undefined); focusSoon(`${id}-name`); }}>Done</button>
      </div>
    </ShownOnce>}
    <Form action={action} className="token-form" submit={(fields, form) => {
      const picked = fields.getAll("scope").filter((s): s is Scope => scopes.some((x) => x.id === s));
      if (picked.length === 0) { action.fail("Choose at least one scope, or pick what the token is for.", ...(scopesField.current ? [scopesField.current] : [])); return; }
      const days = Number(val(fields, "expires"));
      const input: TokenInput = { name: val(fields, "name").trim(), scopes: picked,
        ...(days > 0 && { expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() }) };
      action.run(async () => {
        const created = await create(input);
        // The secret and the new row (the newest is first) come together, so the refreshed list moves nothing under the reader.
        setSecret(created);
        setTokens((now) => [created.token, ...(now ?? [])]);
        form.reset();
        setChosen(["issues:read"]);
        setCustomise(false);
        await refresh();
      });
    }}>
      <legend>New token</legend>
      <FieldGroup legend="The token">
        <label className="field"><span>Token name</span><input id={`${id}-name`} name="name" required maxLength={100} {...fill.thingName()} aria-describedby={`${id}-name-hint`} /></label>
        <p id={`${id}-name-hint`} className="hint field-hint">Name it after what uses it, like “Nightly report”, so you know what stops if you revoke it.</p>
        <label className="field"><span>Expires</span><select name="expires" defaultValue="90">
          {lifetimes.map((d) => <option key={d} value={d}>In {d} days{d === 90 ? " (recommended)" : ""}</option>)}
          <option value="0">Never</option>
        </select></label>
      </FieldGroup>
      {/* The purposes side by side are the one place the scopes are compared (choice overload); the ticks are there to change them one by one (Occam's razor). */}
      <CompareChoice legend="What is it for?" name="purpose" value={preset} recommended="read" facts={offered.map((scope) => scope.label)}
        hint="Pick the closest; it sets what the token may do."
        options={[...presets.map((item) => ({ id: item.id, title: item.title, summary: item.summary, has: offered.map((scope) => item.scopes.includes(scope.id)) })),
          { id: "custom", title: "Something else", summary: "Choose what it may do one by one.", has: offered.map((scope) => chosen.includes(scope.id)) }]}
        onChange={(pick) => {
          const found = tokenPresets.find((item) => item.id === pick);
          if (found) { setChosen([...found.scopes]); return; }
          setCustomise(true);
          focusSoon(`${id}-scope-0`);
        }} />
      <details className="folded" open={customise || preset === "custom" || undefined} onToggle={(event) => { setCustomise(event.currentTarget.open); }}>
        <summary>Choose scopes one by one</summary>
        <fieldset ref={scopesField} aria-describedby={`${id}-scopes`}>
          <legend>Scopes</legend>
          <p id={`${id}-scopes`} className="hint">A token can only do what its scopes allow.</p>
          <div className="check-row">{offered.map((scope, at) => <label key={scope.id} className="check">
            <input id={`${id}-scope-${String(at)}`} type="checkbox" name="scope" value={scope.id} checked={chosen.includes(scope.id)}
              aria-describedby={scope.id === "settings" ? `${id}-settings-hint` : undefined}
              onChange={(event) => { setChosen((now) => event.target.checked ? [...now, scope.id] : now.filter((item) => item !== scope.id)); }} /> <span>{scope.label}</span>
          </label>)}</div>
          {/* What the settings scope can and cannot reach is said before it is ticked, and as a warning once it is (cognitive bias). */}
          {personal && <p id={`${id}-settings-hint`} className={chosen.includes("settings") ? "notice warning" : "hint"}>
            {chosen.includes("settings") ? "Whoever has this token" : "With workspace settings, whoever has the token"} can change everything in the workspace’s settings that you can, without your password. Tokens, passwords, secrets, stored credentials and deleting the workspace stay out of its reach.</p>}
        </fieldset>
      </details>
      {/* Most tokens are not for an MCP client: its set-up is here when wanted (Pareto principle), opened by itself when the purpose is picked. */}
      <details className="folded" open={chosen.includes("mcp") || undefined}>
        <summary>Connecting an MCP client</summary>
        <p className="hint">MCP clients connect to <code>{mcpURL}</code> with a token for an AI assistant (MCP), plus the scopes its tools need. The token is a secret wherever it is stored; for Claude Code, keep it in the <code>SCHOTY_MCP_TOKEN</code> environment variable and add this to the project’s <code>.mcp.json</code>:</p>
        <code className="command">{mcpConfig(mcpURL)}</code>
        <CopyButton text={mcpConfig(mcpURL)}>Copy configuration</CopyButton>
      </details>
      <FormError />
      {/* Filled only while this form is being filled in: a page of several forms keeps one filled button (Von Restorff effect). */}
      <FormActions><Button type="submit" variant="secondary" className="edit-primary" busy={action.busy} busyLabel="Creating token…">Create token</Button></FormActions>
    </Form>
  </div>;
}
