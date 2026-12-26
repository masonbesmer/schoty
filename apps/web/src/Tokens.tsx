import "./css/tokens.css";
import type { components } from "@schoty/sdk";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, CopyButton, Form, FormError, val } from "./forms.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { ask } from "./confirm.tsx";
import { focusSoon, nextRow } from "./focus.ts";
import { formatDate, formatDateTime } from "./time.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { PageLoading } from "./loading.tsx";
import { ShownOnce } from "./ShownOnce.tsx";
import { TableScroll } from "./Table.tsx";
import { inUse, oldTokens } from "./tokenState.ts";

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
  const scopesField = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    let live = true;
    load().then((items) => { if (live) { setTokens(items); setLoadError(undefined); } }, (error: unknown) => { if (live) { setLoadError(error); setFailedAt(attempt); } });
    return () => { live = false; };
  }, [load, attempt]);
  const refresh = async () => { setTokens(await load()); };
  if (loadError !== undefined) return <LoadFailed inline what="The tokens" error={loadError} busy={attempt !== failedAt} onRetry={() => { setAttempt((n) => n + 1); }} />;
  if (!tokens) return <PageLoading>Loading tokens…</PageLoading>;
  const old = oldTokens(tokens);
  const shown = showOld ? tokens : tokens.filter((token) => inUse(token));

  return <div className="tokens">
    {action.dialog}
    <Alert>{action.error}</Alert>
    {tokens.length === 0 && <p className="muted">No tokens yet.</p>}
    {tokens.length > 0 && shown.length === 0 && <p className="muted">No active tokens.</p>}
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
    {old.count > 0 && <button id={`${id}-old`} type="button" className="quiet old-tokens" aria-expanded={showOld} onClick={() => { setShowOld(!showOld); }}>{showOld ? "Hide" : "Show"} {old.what} ({old.count})</button>}
    {secret && <ShownOnce key={secret.token.id} says={<>Copy the token “{secret.token.name}” now. It won’t be shown again.</>}>
      <code className="one-time">{secret.secret}</code>
      <div className="actions">
        <CopyButton text={secret.secret}>Copy token</CopyButton>
        <button type="button" className="secondary" onClick={() => { setSecret(undefined); focusSoon(`${id}-name`); }}>Done</button>
      </div>
    </ShownOnce>}
    <Form action={action} submit={(fields, form) => {
      const chosen = fields.getAll("scope").filter((s): s is Scope => scopes.some((x) => x.id === s));
      if (chosen.length === 0) { action.fail("Choose at least one scope.", ...(scopesField.current ? [scopesField.current] : [])); return; }
      const days = Number(val(fields, "expires"));
      const input: TokenInput = { name: val(fields, "name").trim(), scopes: chosen,
        ...(days > 0 && { expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() }) };
      action.run(async () => {
        const created = await create(input);
        // The secret and the new row (the newest is first) come together, so the refreshed list moves nothing under the reader.
        setSecret(created);
        setTokens((now) => [created.token, ...(now ?? [])]);
        form.reset();
        await refresh();
      });
    }}>
      <legend>New token</legend>
      <label className="field"><span>Token name</span><input id={`${id}-name`} name="name" required maxLength={100} /></label>
      <fieldset ref={scopesField} aria-describedby={`${id}-scopes`}>
        <legend>Scopes</legend>
        <p id={`${id}-scopes`} className="muted">A token can only use the operations its scopes allow.</p>
        <div className="check-row">{scopes.filter((scope) => personal || scope.id !== "settings").map((scope) => <label key={scope.id} className="check">
          <input type="checkbox" name="scope" value={scope.id} defaultChecked={scope.id === "issues:read"} /> <span>{scope.label} (<code>{scope.id}</code>)</span>
        </label>)}</div>
        {personal && <p className="muted">With <code>settings</code>, whoever has the token can change everything in the workspace’s settings that you can, without your password. Tokens, passwords, secrets, stored credentials and deleting the workspace stay out of its reach.</p>}
        <p className="muted">MCP clients connect to <code>{mcpURL}</code> with a token that has <code>mcp</code> plus the scopes its tools need. The token is a secret wherever it is stored; for Claude Code, keep it in the <code>SCHOTY_MCP_TOKEN</code> environment variable and add this to the project’s <code>.mcp.json</code>:</p>
        <code className="command">{mcpConfig(mcpURL)}</code>
      </fieldset>
      <label className="field"><span>Expires</span><select name="expires" defaultValue="90">
        {lifetimes.map((d) => <option key={d} value={d}>In {d} days</option>)}
        <option value="0">Never</option>
      </select></label>
      <FormError />
      <button type="submit">Create token</button>
    </Form>
  </div>;
}
