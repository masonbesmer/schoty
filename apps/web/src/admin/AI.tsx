import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, message, pages, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val, type Action } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { TableScroll } from "../Table.tsx";
import { currencyClash } from "./budgets.ts";

type Provider = components["schemas"]["ModelProvider"];
type Kind = components["schemas"]["ModelProviderKind"];
type Field = components["schemas"]["AssistField"];
type Budget = components["schemas"]["Budget"];

export const assistFields: { id: Field; label: string }[] = [
  { id: "title", label: "Title" }, { id: "description", label: "Description" }, { id: "labels", label: "Labels" },
  { id: "status", label: "Status" }, { id: "comments", label: "Comments (latest 20)" },
];
/** `base`: the address the provider is always at; `example` where it is the operator's own, so nothing is filled in that cannot work (P23-016). */
const kinds: { id: Kind; label: string; base?: string; example?: string }[] = [
  { id: "openai", label: "OpenAI", base: "https://api.openai.com" },
  { id: "anthropic", label: "Anthropic", base: "https://api.anthropic.com" },
  { id: "gemini", label: "Google Gemini", base: "https://generativelanguage.googleapis.com" },
  { id: "ollama", label: "Ollama", example: "http://ollama.internal:11434" },
  { id: "openai_compatible", label: "OpenAI-compatible", example: "https://models.example.com/v1" },
];
const kindLabel = (kind: Kind) => kinds.find((k) => k.id === kind)?.label ?? kind;

/** Formats minor units of currency, e.g. 1234 USD → $12.34. */
export function money(minor: number, currency: string) {
  try {
    const format = new Intl.NumberFormat(undefined, { style: "currency", currency });
    return format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return `${String(minor)} ${currency}`;
  }
}

/** Workspace settings › AI providers (ADR 0045). Keys are write-only. */
export function AIProviders() {
  const { workspace, role } = useScope();
  const key = useKey()("admin", "model-providers");
  const client = useQueryClient();
  const action = useAdminAction();
  const [editing, setEditing] = useState<Provider | "new">();
  const list = useQuery({
    queryKey: key,
    enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/model-providers", { params: { path: { workspace } }, signal })).items,
  });
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const refresh = () => client.invalidateQueries({ queryKey: ["schoty"] });

  return <section className="panel" aria-labelledby="ai-providers-title">
    {action.dialog}
    <h2 id="ai-providers-title">AI providers</h2>
    <p className="muted">Members can send the issue fields a provider allows for summaries and suggested sub-issues.
      Plain http works only for hosts the server operator lists in SCHOTY_AI_PRIVATE_HOSTS. Keys are stored encrypted and never shown again.</p>
    <Alert>{action.error}</Alert>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.data && list.data.length > 0 && <TableScroll label="Providers" actions cards="wide"><table className="issues">
      <thead><tr><th scope="col">Name</th><th scope="col">Model</th><th scope="col">Key</th>
        <th scope="col">Price per million tokens</th><th scope="col">Allowed fields</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.data.map((p) => <tr key={p.id}>
        <td><div className="provider-name">{p.name}<div className="hint muted">{kindLabel(p.kind)}</div></div></td>
        <td><div className="provider-model"><code>{p.model}</code><div className="hint">{p.baseUrl}</div></div></td>
        <td>{p.hasKey ? "Stored" : "None"}</td>
        <td>{money(p.inputPriceMinor, p.currency)} in · {money(p.outputPriceMinor, p.currency)} out{p.priceVersion && ` (${p.priceVersion})`}</td>
        <td>{p.allowedFields.length ? assistFields.filter((a) => p.allowedFields.includes(a.id)).map((a) => a.label).join(", ") : "None"}</td>
        <td>{p.enabled ? "Enabled" : "Disabled"}</td>
        <td className="actions">
          <button id={`edit-provider-${p.id}`} className="secondary" onClick={() => { setEditing((now) => typeof now === "object" && now.id === p.id ? now : p); focusSoon("provider-form-title"); }}>Edit<span className="visually-hidden"> {p.name}</span></button>
          <button className="quiet danger" disabled={action.busy} onClick={() => {
            ask({ title: `Delete the provider ${p.name}?`, detail: "Its key is deleted; usage records stay.", action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/model-providers/{provider}", { params: { path: { workspace, provider: p.id }, header: { "If-Match": versionTag(p.version) } } }));
                if (editing !== "new" && editing?.id === p.id) setEditing(undefined);
                await refresh();
              });
            });
          }}>Delete<span className="visually-hidden"> {p.name}</span></button>
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {list.data?.length === 0 && <p className="muted">No providers yet.</p>}
    {editing === undefined
      ? <button id="add-provider" type="button" onClick={() => { setEditing("new"); focusSoon("provider-form-title"); }}>Add provider</button>
      : <ProviderForm key={editing === "new" ? "new" : editing.id} provider={editing === "new" ? undefined : editing} action={action}
        onCancel={() => { setEditing(undefined); focusSoon(editing === "new" ? "add-provider" : `edit-provider-${editing.id}`); }}
        onSubmit={(body) => {
          action.run(async () => {
            if (editing === "new") {
              data(await api.POST("/workspaces/{workspace}/model-providers", { params: { path: { workspace } }, body: body as components["schemas"]["ModelProviderInput"] }));
            } else {
              data(await api.PATCH("/workspaces/{workspace}/model-providers/{provider}", {
                params: { path: { workspace, provider: editing.id }, header: { "If-Match": versionTag(editing.version) } }, body,
              }));
            }
            setEditing(undefined);
            focusSoon(editing === "new" ? "add-provider" : `edit-provider-${editing.id}`);
            await refresh();
          });
        }} />}
  </section>;
}

type ProviderBody = components["schemas"]["ModelProviderUpdate"] & { kind?: Kind };

function ProviderForm({ provider, action, onSubmit, onCancel }: {
  provider: Provider | undefined; action: Action; onSubmit: (body: ProviderBody) => void; onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>(provider?.kind ?? "openai");
  const chosen = kinds.find((k) => k.id === kind);
  const keyOptional = kind === "ollama" || kind === "openai_compatible";
  return <Form action={action} submit={(f) => {
    const apiKey = val(f, "apiKey");
    const baseUrl = val(f, "baseUrl").trim();
    const body: ProviderBody = {
      name: val(f, "name").trim(), model: val(f, "model").trim(), currency: val(f, "currency").trim().toUpperCase(),
      inputPriceMinor: Number(val(f, "inputPrice")), outputPriceMinor: Number(val(f, "outputPrice")), priceVersion: val(f, "priceVersion").trim(),
      allowedFields: f.getAll("field").filter((x): x is Field => assistFields.some((a) => a.id === x)), enabled: f.get("enabled") === "on",
      ...(apiKey && { apiKey }), ...(f.get("clearKey") === "on" && { clearApiKey: true }),
    };
    if (!provider) body.kind = kind;
    if (!provider || baseUrl !== provider.baseUrl) body.baseUrl = baseUrl; // changing it needs a recent sign-in
    onSubmit(body);
  }}>
    <legend id="provider-form-title">{provider ? `Edit ${provider.name}` : "New provider"}</legend>
    <div className="row">
      <label className="field"><span>Provider name</span><input name="name" required maxLength={100} defaultValue={provider?.name} /></label>
      <label className="field"><span>Kind</span>
        <select name="kind" value={kind} disabled={!!provider} onChange={(event) => { setKind(event.target.value as Kind); }}>
          {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
      </label>
    </div>
    <label className="field"><span>Base URL</span>
      <input name="baseUrl" type="url" required maxLength={2000} key={kind} defaultValue={provider?.baseUrl ?? chosen?.base} placeholder={chosen?.example} />
    </label>
    {kind === "ollama" && <p className="muted">Schoty reaches a private address, this computer included, only when the server operator lists its host in SCHOTY_AI_PRIVATE_HOSTS.</p>}
    <label className="field"><span>Model</span><input name="model" required maxLength={200} defaultValue={provider?.model} placeholder={kind === "ollama" ? "gemma3:12b" : undefined} /></label>
    <label className="field"><span>API key{keyOptional ? " (optional)" : ""}</span>
      <input name="apiKey" type="password" autoComplete="off" maxLength={4000} required={!provider && !keyOptional}
        placeholder={provider?.hasKey ? "Stored — leave blank to keep it" : undefined} />
    </label>
    {provider?.hasKey && keyOptional && <label className="check"><input type="checkbox" name="clearKey" /> Remove the stored key</label>}
    <div className="row">
      <label className="field"><span>Input price per million tokens (minor units)</span>
        <input name="inputPrice" type="number" min={0} max={1_000_000_000} step={1} required defaultValue={provider?.inputPriceMinor ?? 0} /></label>
      <label className="field"><span>Output price per million tokens (minor units)</span>
        <input name="outputPrice" type="number" min={0} max={1_000_000_000} step={1} required defaultValue={provider?.outputPriceMinor ?? 0} /></label>
      <label className="field"><span>Currency</span><input name="currency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={provider?.currency ?? "USD"} /></label>
      <label className="field"><span>Price version</span><input name="priceVersion" maxLength={100} defaultValue={provider?.priceVersion} /></label>
    </div>
    <fieldset className="checks">
      <legend>Issue fields this provider may receive</legend>
      <div className="check-row">{assistFields.map((a) => <label key={a.id} className="check">
        <input type="checkbox" name="field" value={a.id} defaultChecked={provider ? provider.allowedFields.includes(a.id) : a.id === "title"} /> {a.label}
      </label>)}</div>
    </fieldset>
    <label className="check"><input type="checkbox" name="enabled" defaultChecked={provider?.enabled ?? true} /> Enabled</label>
    <FormError />
    <div className="actions">
      <button type="submit">{provider ? "Save provider" : "Create provider"}</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
    </div>
  </Form>;
}

const overLimit = (b: Budget) => (b.limitMinor !== undefined && b.spentMinor >= b.limitMinor) || (b.limitTokens !== undefined && b.spentTokens >= b.limitTokens);
const scopeLabel = { workspace: "Workspace", project: "Project", user: "Member", agent: "Agent" } as const;

const noLimit = (limits: { limitMinor?: number; limitTokens?: number }) => limits.limitMinor === undefined && limits.limitTokens === undefined;
const noLimitText = "Set a cost limit, a token limit or both.";

/** Workspace settings › Budgets: limits with current spend (ADR 0045). */
export function Budgets() {
  const { workspace, role, projects } = useScope();
  const makeKey = useKey();
  const key = makeKey("admin", "budgets");
  const client = useQueryClient();
  const action = useAdminAction();
  const [scope, setScope] = useState<Budget["scope"]>("workspace");
  const [editing, setEditing] = useState<string>();
  const admin = isWorkspaceAdmin(role);
  const list = useQuery({
    queryKey: key, enabled: admin,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/budgets", { params: { path: { workspace } }, signal })).items,
  });
  const providers = useQuery({
    queryKey: makeKey("admin", "model-providers"), enabled: admin,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/model-providers", { params: { path: { workspace } }, signal })).items,
  });
  const members = useQuery({
    queryKey: makeKey("admin", "members"), enabled: admin,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/members", { params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal }))),
  });
  if (!admin) return <Forbidden what="budgets" />;
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const people = (members.data ?? []).filter((m) => m.kind === "person");
  const agents = (members.data ?? []).filter((m) => m.kind === "service");
  const target = (b: Budget) => {
    if (!b.scopeId) return "";
    return projects.find((p) => p.id === b.scopeId)?.name ?? members.data?.find((m) => m.userId === b.scopeId)?.displayName ?? b.scopeId;
  };
  const limits = (f: FormData) => {
    const minor = val(f, "limitMinor"), tokens = val(f, "limitTokens");
    return { currency: val(f, "currency").trim().toUpperCase(), ...(minor !== "" && { limitMinor: Number(minor) }), ...(tokens !== "" && { limitTokens: Number(tokens) }) };
  };
  const options = scope === "project" ? projects.map((p) => ({ id: p.id, name: p.name }))
    : (scope === "user" ? people : agents).map((m) => ({ id: m.userId, name: m.displayName }));

  return <section className="panel" aria-labelledby="budgets-title">
    {action.dialog}
    <h2 id="budgets-title">Budgets</h2>
    <p className="muted">Every AI request and agent run reserves its estimated cost against every budget that applies before it starts,
      and is refused if any would be exceeded. Spend includes open reservations; unknown costs count their estimate.</p>
    <Alert>{action.error}</Alert>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.data && list.data.length > 0 && <TableScroll label="Budget list" actions cards><table className="issues">
      <thead><tr><th scope="col">Scope</th><th scope="col">Period</th><th scope="col">Spent</th><th scope="col">Limit</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.data.map((b) => {
        const name = `${scopeLabel[b.scope]}${b.scopeId ? ` ${target(b)}` : ""} ${b.period}`;
        return <tr key={b.id}>
          <td>{scopeLabel[b.scope]}{b.scopeId && <> · {target(b)}</>}</td>
          <td>{b.period === "monthly" ? "This month" : "Total"}</td>
          <td>{money(b.spentMinor, b.currency)} · {b.spentTokens.toLocaleString()} tokens
            {/* When it was passed says nothing once the limit was raised above the spend again (P23-011). */}
            {b.breachedAt && overLimit(b) && <><br /><strong>Limit passed {formatDateTime(b.breachedAt)}</strong></>}</td>
          <td>{editing === b.id
            ? <Form className="inline-form" aria-label={`Limits of ${name}`} action={action} fieldset={false} submit={(fields) => {
              const body = limits(fields);
              if (noLimit(body)) { action.fail(noLimitText, "limitMinor"); return; }
              action.run(async () => {
                data(await api.PUT("/workspaces/{workspace}/budgets/{budget}", { params: { path: { workspace, budget: b.id }, header: { "If-Match": versionTag(b.version) } }, body }));
                setEditing(undefined);
                await refresh();
              });
            }}>
              <LimitFields budget={b} />
              <FormError />
              <button type="submit" disabled={action.busy}>Save limits</button>
              <button type="button" className="secondary" onClick={() => { setEditing(undefined); }}>Cancel</button>
            </Form>
            : <>{b.limitMinor !== undefined && money(b.limitMinor, b.currency)}{b.limitMinor !== undefined && b.limitTokens !== undefined && " · "}
              {b.limitTokens !== undefined && `${b.limitTokens.toLocaleString()} tokens`}</>}</td>
          <td className="actions">
            {editing !== b.id && <button className="secondary" onClick={() => { setEditing(b.id); }}>Edit<span className="visually-hidden"> {name}</span></button>}
            <button className="quiet danger" disabled={action.busy} onClick={() => {
              ask({ title: `Delete the ${name} budget?`, action: "Delete" }, () => {
                action.run(async () => {
                  check(await api.DELETE("/workspaces/{workspace}/budgets/{budget}", { params: { path: { workspace, budget: b.id }, header: { "If-Match": versionTag(b.version) } } }));
                  await refresh();
                });
              });
            }}>Delete<span className="visually-hidden"> {name}</span></button>
          </td>
        </tr>;
      })}</tbody>
    </table></TableScroll>}
    {list.data?.length === 0 && <p className="muted">No budgets. AI requests are not limited.</p>}
    <Form action={action} submit={(f, form) => {
      const scopeId = val(f, "scopeId");
      const body = { ...limits(f), scope, period: val(f, "period") as "monthly" | "total", ...(scope !== "workspace" && scopeId && { scopeId }) };
      if (noLimit(body)) { action.fail(noLimitText, "limitMinor"); return; }
      const create = () => {
        action.run(async () => {
          data(await api.POST("/workspaces/{workspace}/budgets", { params: { path: { workspace } }, body }));
          form.reset();
          setScope("workspace");
          await refresh();
        });
      };
      const clash = currencyClash(body, list.data ?? [], providers.data ?? []);
      if (clash.length === 0) { create(); return; }
      ask({ title: `Create a budget in ${body.currency}?`, action: "Create budget", detail: `Spend in one currency cannot count against a budget in another. ${clash.join(" ")} Where both apply, agent runs and AI requests are refused until they agree.` }, create);
    }}>
      <legend>New budget</legend>
      <div className="row">
        <label className="field"><span>Applies to</span>
          <select name="scope" value={scope} onChange={(event) => { setScope(event.target.value as Budget["scope"]); }}>
            {Object.entries(scopeLabel).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {scope !== "workspace" && <label className="field"><span>{scopeLabel[scope]}</span>
          <select name="scopeId" required>{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
        </label>}
        <label className="field"><span>Period</span>
          <select name="period" defaultValue="monthly"><option value="monthly">Monthly (UTC)</option><option value="total">Total</option></select>
        </label>
      </div>
      <div className="row"><LimitFields /></div>
      <FormError />
      <button type="submit">Create budget</button>
    </Form>
  </section>;
}

function LimitFields({ budget }: { budget?: Budget }) {
  return <>
    <label className="field"><span>Cost limit (minor units)</span><input name="limitMinor" type="number" min={0} step={1} defaultValue={budget?.limitMinor} /></label>
    <label className="field"><span>Token limit</span><input name="limitTokens" type="number" min={0} step={1} defaultValue={budget?.limitTokens} /></label>
    <label className="field"><span>Currency</span><input name="currency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={budget?.currency ?? "USD"} readOnly={budget !== undefined} /></label>
  </>;
}
