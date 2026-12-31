import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { announce } from "../announce.tsx";
import { api, check, data, pages, versionTag } from "../api.ts";
import { focusAfter, focusSoon, nextRow } from "../focus.ts";
import { Alert, Form, FormError, val, type Action } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { TableScroll } from "../Table.tsx";
import { cut } from "../tooltip.ts";
import { currencyClash } from "./budgets.ts";
import { FieldGroup } from "../ux/Layout.tsx";
import { FormActions } from "../Dialog.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { InfoTip } from "../Tip.tsx";
import { parseNumber } from "../ux/forgiving.ts";
import { Notice } from "../ux/Notice.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { MoreMenu } from "../ux/Menu.tsx";

/** The server setting behind private hosts, for the person who asks the operator. */
const privateHosts = "Ask them to add the host to SCHOTY_AI_PRIVATE_HOSTS in the server’s settings.";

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
    {/* Operator configuration stays out of the sentence (cognitive load): it is in the help mark, for the person who asks the operator. */}
    <p className="muted">Members can send the issue fields a provider allows for summaries and suggested sub-issues.
      Plain http works only for hosts your server operator allows. <InfoTip label="What to ask the server operator" text={privateHosts} /> Keys are stored encrypted and never shown again.</p>
    <Alert>{action.error}</Alert>
    {list.isPending && <PageLoading shape="table" rows={2}>Loading AI providers…</PageLoading>}
    {list.error && <LoadFailed inline what="The AI providers" error={list.error} busy={list.isFetching} onRetry={() => list.refetch()} />}
    {list.data && list.data.length > 0 && <TableScroll label="Providers" actions cards="wide"><table className="issues">
      <thead><tr><th scope="col">Name</th><th scope="col">Model</th><th scope="col">Key</th>
        <th scope="col">Price per million tokens</th><th scope="col">Allowed fields</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.data.map((p) => <tr key={p.id}>
        <td><div className="provider-name">{p.name}<div className="hint muted">{kindLabel(p.kind)}</div></div></td>
        <td><div className="provider-model"><code {...cut(p.model)}>{p.model}</code><div className="hint" {...cut(p.baseUrl)}>{p.baseUrl}</div></div></td>
        <td>{p.hasKey ? "Stored" : "None"}</td>
        <td><div className="provider-price">{money(p.inputPriceMinor, p.currency)} in · {money(p.outputPriceMinor, p.currency)} out{p.priceVersion && <div className="hint">{p.priceVersion}</div>}</div></td>
        <td>{p.allowedFields.length ? assistFields.filter((a) => p.allowedFields.includes(a.id)).map((a) => a.label).join(", ") : "None"}</td>
        <td>{p.enabled ? "Enabled" : "Disabled"}</td>
        <td className="actions">
          <button id={`edit-provider-${p.id}`} className="secondary" onClick={() => { setEditing((now) => typeof now === "object" && now.id === p.id ? now : p); focusSoon("provider-form-title"); }}>Edit<span className="visually-hidden"> {p.name}</span></button>
          {/* One action in view, the destructive one behind "…" (Hick's law, serial position). */}
          <MoreMenu label={`More actions for ${p.name}`} items={[{ label: "Delete…", danger: true, disabled: action.busy, run: () => {
            const next = nextRow(document.getElementById(`edit-provider-${p.id}`) ?? undefined);
            ask({ title: `Delete the provider ${p.name}?`, detail: "Its key is deleted; usage records stay.", action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/model-providers/{provider}", { params: { path: { workspace, provider: p.id }, header: { "If-Match": versionTag(p.version) } } }));
                if (editing !== "new" && editing?.id === p.id) setEditing(undefined);
                await refresh();
                focusSoon(next()?.id ?? "add-provider");
              });
            });
          } }]} />
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {list.data?.length === 0 && <EmptyState icon="agents" title="No providers yet.">A provider is the AI model that writes summaries and suggests sub-issues. Add one with Create provider.</EmptyState>}
    {list.data && (editing === undefined
      ? <button id="add-provider" type="button" onClick={() => { setEditing("new"); focusSoon("provider-form-title"); }}>Create provider</button>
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
            announce(`Provider ${body.name ?? ""} ${editing === "new" ? "created" : "saved"}.`);
            // The table grows first: focus then brings the button into view where it stays.
            await refresh();
            setEditing(undefined);
            focusSoon(editing === "new" ? "add-provider" : `edit-provider-${editing.id}`);
          });
        }} />)}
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
    // A key pasted with a space or a line break around it is the same key (Postel's law).
    const apiKey = val(f, "apiKey").trim();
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
    {/* Three groups (chunking): how to reach the model, what it costs, and what it may read. */}
    <FieldGroup legend="Connection">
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
    {kind === "ollama" && <p className="muted">Schoty reaches a private address, this computer included, only when your server operator allows its host. <InfoTip label="What to ask the server operator" text={privateHosts} /></p>}
    <label className="field"><span>Model</span><input name="model" required maxLength={200} defaultValue={provider?.model} placeholder={kind === "ollama" ? "gemma3:12b" : undefined} /></label>
    <label className="field"><span>API key{keyOptional ? " (optional)" : ""}</span>
      <input name="apiKey" type="password" autoComplete="off" maxLength={4000} required={!provider && !keyOptional}
        placeholder={provider?.hasKey ? "Stored — leave blank to keep it" : undefined} />
    </label>
    {provider?.hasKey && keyOptional && <label className="check"><input type="checkbox" name="clearKey" /> Remove the stored key</label>}
    </FieldGroup>
    <FieldGroup legend="Cost" hint="Budgets work out what runs cost from these prices. Left at 0, only token limits apply.">
    <div className="row">
      {/* "1,500" and "1500" are the same price (Postel's law). */}
      <label className="field"><span>Input price</span>
        <input name="inputPrice" aria-describedby="provider-price-hint" type="text" inputMode="numeric" data-normalise="number" min={0} max={1_000_000_000} required autoComplete="off" defaultValue={provider?.inputPriceMinor ?? 0} /></label>
      <label className="field"><span>Output price</span>
        <input name="outputPrice" aria-describedby="provider-price-hint" type="text" inputMode="numeric" data-normalise="number" min={0} max={1_000_000_000} required autoComplete="off" defaultValue={provider?.outputPriceMinor ?? 0} /></label>
      <label className="field"><span>Currency</span><input name="currency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={provider?.currency ?? "USD"} /></label>
      <label className="field"><span>Price version</span><input name="priceVersion" maxLength={100} defaultValue={provider?.priceVersion} /></label>
    </div>
    <p id="provider-price-hint" className="hint">Per million tokens, in the currency’s smallest unit: 300 = $3.00.</p>
    </FieldGroup>
    <fieldset className="checks">
      <legend>Issue fields this provider may receive</legend>
      <div className="check-row">{assistFields.map((a) => <label key={a.id} className="check">
        <input type="checkbox" name="field" value={a.id} defaultChecked={provider ? provider.allowedFields.includes(a.id) : a.id === "title"} /> {a.label}
      </label>)}</div>
    </fieldset>
    <label className="check"><input type="checkbox" name="enabled" defaultChecked={provider?.enabled ?? true} /> Enabled</label>
    <FormError />
    {/* The one primary at the end, Cancel beside it (Jakob's law). */}
    <FormActions onCancel={onCancel}><button type="submit">{provider ? "Save provider" : "Create provider"}</button></FormActions>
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
  const [scopeId, setScopeId] = useState("");
  // The new budget's currency and cost limit as typed, for the clash said in the form.
  const [draft, setDraft] = useState<{ currency: string; limitMinor?: number }>({ currency: "USD" });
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
  // The rows name members, so they wait for them too; without them a row falls back to the member's id.
  const loading = list.isPending || (!!list.data && members.isPending);
  const stopEditing = (id: string) => { setEditing(undefined); focusSoon(`edit-budget-${id}`); };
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
  const chosenScope = scopeId || options[0]?.id || "";
  const clash = list.data ? currencyClash({ scope, scopeId: scope === "workspace" ? undefined : chosenScope, period: "monthly", ...draft }, list.data, providers.data ?? []) : [];

  return <section className="panel" aria-labelledby="budgets-title">
    {action.dialog}
    <h2 id="budgets-title" tabIndex={-1}>Budgets</h2>
    <p className="muted">Every AI request and agent run reserves its estimated cost against every budget that applies before it starts,
      and is refused if any would be exceeded. Spend includes open reservations; unknown costs count their estimate.</p>
    <Alert>{action.error}</Alert>
    {loading && <PageLoading shape="table" rows={3}>Loading budgets…</PageLoading>}
    {list.error && <LoadFailed inline what="The budgets" error={list.error} busy={list.isFetching} onRetry={() => list.refetch()} />}
    {!loading && list.data && list.data.length > 0 && <TableScroll label="Budget list" actions cards><table className="issues">
      <thead><tr><th scope="col">Scope</th><th scope="col">Period</th><th scope="col">Spent</th><th scope="col">Limit</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.data.map((b) => {
        const name = `${scopeLabel[b.scope]}${b.scopeId ? ` ${target(b)}` : ""} ${b.period}`;
        return <Fragment key={b.id}><tr>
          <td>{scopeLabel[b.scope]}{b.scopeId && <> · {target(b)}</>}</td>
          <td>{b.period === "monthly" ? "This month" : "Total"}</td>
          <td>{money(b.spentMinor, b.currency)} · {b.spentTokens.toLocaleString()} tokens
            {/* When it was passed says nothing once the limit was raised above the spend again (P23-011). */}
            {b.breachedAt && overLimit(b) && <><br /><strong>Limit passed {formatDateTime(b.breachedAt)}</strong></>}</td>
          <td>{b.limitMinor !== undefined && money(b.limitMinor, b.currency)}{b.limitMinor !== undefined && b.limitTokens !== undefined && " · "}
            {b.limitTokens !== undefined && `${b.limitTokens.toLocaleString()} tokens`}</td>
          <td className="actions">{editing !== b.id && <>
            <button id={`edit-budget-${b.id}`} className="secondary" onClick={() => { setEditing(b.id); focusSoon(`budget-limit-${b.id}`); }}>Edit<span className="visually-hidden"> {name}</span></button>
            <MoreMenu label={`More actions for the ${name} budget`} items={[{ label: "Delete…", danger: true, disabled: action.busy, run: () => {
              const next = nextRow(document.getElementById(`edit-budget-${b.id}`) ?? undefined);
              ask({ title: `Delete the ${name} budget?`, detail: "Requests are no longer checked against this limit. Usage records stay.", action: "Delete" }, () => {
                action.run(async () => {
                  check(await api.DELETE("/workspaces/{workspace}/budgets/{budget}", { params: { path: { workspace, budget: b.id }, header: { "If-Match": versionTag(b.version) } } }));
                  await refresh();
                  focusSoon(next()?.id ?? "budgets-title");
                });
              });
            } }]} />
          </>}</td>
        </tr>
        {editing === b.id && <tr className="detail-row"><td colSpan={5}>
          <Form className="budget-edit" aria-label={`Limits of ${name}`} action={action} onKeyDown={(event) => { if (event.key === "Escape" && !action.busy) { event.stopPropagation(); stopEditing(b.id); } }} submit={(fields) => {
            const body = limits(fields);
            if (noLimit(body)) { action.fail(noLimitText, "limitMinor"); return; }
            action.run(async () => {
              data(await api.PUT("/workspaces/{workspace}/budgets/{budget}", { params: { path: { workspace, budget: b.id }, header: { "If-Match": versionTag(b.version) } }, body }));
              await refresh();
              stopEditing(b.id);
              announce(`Limits of the ${name} budget saved.`);
            });
          }}>
            <LimitFields budget={b} />
            <FormError />
            <FormActions onCancel={() => { stopEditing(b.id); }}><button type="submit">Save limits</button></FormActions>
          </Form>
        </td></tr>}</Fragment>;
      })}</tbody>
    </table></TableScroll>}
    {!loading && list.data?.length === 0 && <p className="muted">No budgets. AI requests are not limited.</p>}
    {/* Out of view, not gone, while a budget is edited: the page has one form to finish, and what was typed here stays. */}
    {!loading && list.data && <Form hidden={editing !== undefined} action={action} onChange={(event) => {
      // What the new budget would clash with is said in the form while it is filled in, not in a dialog after (Tesler's law, Flow).
      const form = event.currentTarget;
      const minor = parseNumber((form.elements.namedItem("limitMinor") as HTMLInputElement | null)?.value ?? "");
      setDraft({ currency: ((form.elements.namedItem("currency") as HTMLInputElement | null)?.value ?? "").trim().toUpperCase(), ...(minor !== undefined && { limitMinor: minor }) });
    }} submit={(f, form) => {
      const body = { ...limits(f), scope, period: val(f, "period") as "monthly" | "total", ...(scope !== "workspace" && chosenScope && { scopeId: chosenScope }) };
      if (noLimit(body)) { action.fail(noLimitText, "limitMinor"); return; }
      action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/budgets", { params: { path: { workspace } }, body }));
        form.reset();
        setScope("workspace");
        setScopeId("");
        setDraft({ currency: "USD" });
        await refresh();
        focusAfter("budgets-title");
        announce("Budget created.");
      });
    }}>
      <legend>New budget</legend>
      <div className="row">
        <label className="field"><span>Applies to</span>
          <select name="scope" value={scope} onChange={(event) => { setScope(event.target.value as Budget["scope"]); setScopeId(""); }}>
            {Object.entries(scopeLabel).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {/* Projects, members and agents are data: a searchable list (choice overload). */}
        {scope !== "workspace" && <label className="field"><span>{scopeLabel[scope]}</span>
          <SearchSelect name="scopeId" required value={chosenScope} onChange={setScopeId} recentKey={`recent:budget-${scope}:${workspace}`}
            options={options.map((o) => ({ value: o.id, label: o.name }))} />
        </label>}
        <label className="field"><span>Period</span>
          <select name="period" defaultValue="monthly"><option value="monthly">Monthly (UTC)</option><option value="total">Total</option></select>
        </label>
      </div>
      <LimitFields />
      {clash.length > 0 && <Notice tone="warn" title={`A budget in ${draft.currency} would not count other currencies.`}>
        {clash.join(" ")} Where both apply, agent runs and AI requests are refused until they agree. You can still create it.</Notice>}
      <FormError />
      <FormActions><button type="submit">Create budget</button></FormActions>
    </Form>}
  </section>;
}

/** The limits of a new budget or of `budget`, whose first field has an id to focus. */
function LimitFields({ budget }: { budget?: Budget }) {
  const hint = `budget-limit-hint-${budget?.id ?? "new"}`;
  return <>
    <div className="row">
      {/* "1,000,000" and "1000000" are the same limit (Postel's law). */}
      <label className="field"><span>Cost limit</span><input {...budget && { id: `budget-limit-${budget.id}` }} name="limitMinor" type="text" inputMode="numeric" data-normalise="number" min={0} autoComplete="off" defaultValue={budget?.limitMinor} aria-describedby={hint} /></label>
      <label className="field"><span>Token limit</span><input name="limitTokens" type="text" inputMode="numeric" data-normalise="number" min={0} autoComplete="off" defaultValue={budget?.limitTokens} /></label>
      <label className="field"><span>Currency</span><input name="currency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={budget?.currency ?? "USD"} readOnly={budget !== undefined} /></label>
    </div>
    <p id={hint} className="hint">Cost limit in the currency’s smallest unit: 2500 = $25.00.</p>
  </>;
}
