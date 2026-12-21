import type { components } from "@schoty/sdk";
import { useEffect, useId, useState } from "react";
import { message } from "./api.ts";
import { Alert, val } from "./forms.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { ask } from "./confirm.tsx";
import { formatDate, formatDateTime } from "./time.ts";
import { Loading } from "./loading.tsx";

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
];
const lifetimes = [30, 90, 365];
const mcpURL = `${window.location.origin}/mcp`;

function state(token: Token) {
  if (token.revokedAt) return "Revoked";
  if (token.expiresAt && new Date(token.expiresAt) <= new Date()) return "Expired";
  return token.expiresAt ? `Expires ${formatDate(token.expiresAt)}` : "No expiry";
}

/**
 * API tokens of one owner: list, create (secret shown once) and revoke. load must keep its
 * identity while the owner stays the same.
 */
export function Tokens({ owner, load, create, revoke }: {
  owner: string; load: () => Promise<Token[]>; create: (input: TokenInput) => Promise<TokenCreated>; revoke: (id: string) => Promise<void>;
}) {
  const action = useAdminAction();
  const id = useId();
  const [tokens, setTokens] = useState<Token[]>();
  const [loadError, setLoadError] = useState("");
  const [formError, setFormError] = useState("");
  const [secret, setSecret] = useState<TokenCreated>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    load().then((items) => { if (live) setTokens(items); }, (error: unknown) => { if (live) setLoadError(message(error)); });
    return () => { live = false; };
  }, [load]);
  const refresh = async () => { setTokens(await load()); };

  return <div className="tokens">
    {action.dialog}
    <Alert>{action.error || loadError || formError}</Alert>
    {secret && <div className="notice" role="status">
      <p>Copy the token “{secret.token.name}” now. It won’t be shown again.</p>
      <code className="one-time">{secret.secret}</code>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => {
          void navigator.clipboard.writeText(secret.secret).then(() => { setCopied(true); }, () => { setFormError("Could not copy. Select the token and copy it."); });
        }}>{copied ? "Copied" : "Copy token"}</button>
        <button type="button" className="secondary" onClick={() => { setSecret(undefined); setCopied(false); }}>Done</button>
      </div>
    </div>}
    {tokens === undefined && !loadError && <Loading>Loading tokens…</Loading>}
    {tokens?.length === 0 && <p className="muted">No tokens yet.</p>}
    {tokens && tokens.length > 0 && <ul className="records" aria-label={`Tokens of ${owner}`}>{tokens.map((token) => <li key={token.id} className="trash-row">
      <span><strong>{token.name}</strong> <code>{token.prefix}…</code> · {token.scopes.join(", ")} · {state(token)}
        {token.lastUsedAt && <> · last used <time dateTime={token.lastUsedAt}>{formatDateTime(token.lastUsedAt)}</time></>}</span>
      {!token.revokedAt && <button className="quiet danger" disabled={action.busy} onClick={() => {
        ask({ title: `Revoke the token ${token.name}?`, detail: "Anything using it stops working.", action: "Revoke" }, () => {
          action.run(async () => { await revoke(token.id); await refresh(); });
        });
      }}>Revoke<span className="visually-hidden"> {token.name}</span></button>}
    </li>)}</ul>}
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const form = event.currentTarget;
      const chosen = fields.getAll("scope").filter((s): s is Scope => scopes.some((x) => x.id === s));
      if (chosen.length === 0) { setFormError("Choose at least one scope."); return; }
      setFormError("");
      const days = Number(val(fields, "expires"));
      const input: TokenInput = { name: val(fields, "name").trim(), scopes: chosen,
        ...(days > 0 && { expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() }) };
      action.run(async () => {
        setSecret(await create(input));
        setCopied(false);
        form.reset();
        await refresh();
      });
    }}>
      <fieldset disabled={action.busy}>
        <legend>New token</legend>
        <label className="field"><span>Token name</span><input name="name" required maxLength={100} /></label>
        <fieldset aria-describedby={`${id}-scopes`}>
          <legend>Scopes</legend>
          <p id={`${id}-scopes`} className="muted">A token can only use the operations its scopes allow.</p>
          <div className="check-row">{scopes.map((scope) => <label key={scope.id} className="check">
            <input type="checkbox" name="scope" value={scope.id} defaultChecked={scope.id === "issues:read"} /> <span>{scope.label} (<code>{scope.id}</code>)</span>
          </label>)}</div>
          <p className="muted">MCP clients connect to <code>{mcpURL}</code> with a token that has <code>mcp</code> plus the scopes its tools need. The token is a secret wherever it is stored; for Claude Code, keep it in the <code>SCHOTY_MCP_TOKEN</code> environment variable and add this to the project's <code>.mcp.json</code>:</p>
          <code className="command">{mcpConfig(mcpURL)}</code>
        </fieldset>
        <label className="field"><span>Expires</span><select name="expires" defaultValue="90">
          {lifetimes.map((d) => <option key={d} value={d}>In {d} days</option>)}
          <option value="0">Never</option>
        </select></label>
        <button type="submit">Create token</button>
      </fieldset>
    </form>
  </div>;
}
