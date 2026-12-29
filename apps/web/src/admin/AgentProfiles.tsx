import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAgentProfiles, type AgentProfile } from "../agents.ts";
import { announce } from "../announce.tsx";
import { api, check, data, versionTag } from "../api.ts";
import { focusSoon, nextRow } from "../focus.ts";
import { Alert, Form, FormError, val, type Action } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { href, navigate } from "../route.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { useServiceIdentities } from "./ServiceIdentities.tsx";
import { ask } from "../confirm.tsx";
import { TableScroll } from "../Table.tsx";
import { CompareChoice } from "../ux/Compare.tsx";
import { FieldGroup } from "../ux/Layout.tsx";
import { fill } from "../ux/remember.ts";
import { FormActions } from "../Dialog.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";

type ProfileBody = components["schemas"]["AgentProfileUpdate"] & { serviceIdentityId?: string };

/** Workspace settings › Agent profiles (ADR 0046): the agents that act as service identities. */
export function AgentProfiles() {
  const { workspace, role } = useScope();
  const client = useQueryClient();
  const action = useAdminAction();
  const [editing, setEditing] = useState<AgentProfile | "new">();
  const profiles = useAgentProfiles();
  const identities = useServiceIdentities(isWorkspaceAdmin(role));
  const repositories = useQuery({
    queryKey: useKey()("admin", "git-repositories"),
    enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => {
      const { data: body, response } = await api.GET("/workspaces/{workspace}/git/repositories", { params: { path: { workspace } }, signal });
      return response.ok && body ? body.items : null; // Git may not be configured on this server
    },
  });
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const refresh = () => client.invalidateQueries({ queryKey: ["schoty"] });
  // The form opens under the list and its button goes, so focus moves to it, and back when it closes.
  // Edit on the profile that is open keeps the version the form was opened with, so a save over a newer one is refused.
  const edit = (what: AgentProfile | "new") => { setEditing((now) => typeof now === "object" && typeof what === "object" && now.id === what.id ? now : what); focusSoon("profile-form-title"); };
  const closed = () => { setEditing(undefined); focusSoon(editing === undefined || editing === "new" ? "add-profile" : `edit-profile-${editing.id}`); };
  // Which identities still have no profile decides what can be created, so the page waits for both lists.
  const loading = profiles.isPending || (!!profiles.data && identities.isPending);
  const free = (identities.data ?? []).filter((i) => i.active && !i.plugin && !profiles.data?.some((p) => p.serviceIdentityId === i.id));

  return <section className="panel" aria-labelledby="agent-profiles-title">
    {action.dialog}
    <h2 id="agent-profiles-title">Agent profiles</h2>
    <p className="muted">An agent acts as a service identity through an API token with the agent scope; its project grants decide where it may work.
      Schoty never runs agents: it leases runs to them and records their progress.</p>
    <Alert>{action.error}</Alert>
    {loading && <PageLoading shape="table" rows={2}>Loading agent profiles…</PageLoading>}
    {profiles.error && <LoadFailed inline what="The agent profiles" error={profiles.error} busy={profiles.isFetching} onRetry={() => profiles.refetch()} />}
    {!loading && profiles.data && profiles.data.length > 0 && <TableScroll label="Profiles" actions cards="wide"><table className="issues">
      <thead><tr><th scope="col">Agent</th><th scope="col">Service identity</th><th scope="col">Capabilities</th><th scope="col">Concurrency</th>
        <th scope="col">Start approval</th><th scope="col">Merge</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{profiles.data.map((p) => <tr key={p.id}>
        <td><span className="avatar-dot" style={{ background: p.avatarColor }} aria-hidden="true" />{"\u00a0"}{p.displayName}{p.harness && <> <span className="muted">({p.harness})</span></>}</td>
        <td>{p.serviceIdentityName}{!p.serviceIdentityActive && " (disabled)"}</td>
        <td>{p.capabilities.join(", ") || "None"}</td>
        <td>{p.concurrency}</td>
        <td>{p.startApproval ? "Required" : "Not required"}</td>
        <td>{p.mergePolicy === "auto" ? "Automatic after an approved plan" : "Manual review"}</td>
        <td>{p.enabled ? "Enabled" : "Disabled"}</td>
        <td className="actions">
          <button id={`edit-profile-${p.id}`} className="secondary" onClick={() => { edit(p); }}>Edit<span className="visually-hidden"> {p.displayName}</span></button>
          {/* One action in view, the destructive one behind "…" (Hick's law, serial position). */}
          <MoreMenu label={`More actions for ${p.displayName}`} items={[{ label: "Delete…", danger: true, disabled: action.busy, run: () => {
            const next = nextRow(document.getElementById(`edit-profile-${p.id}`) ?? undefined);
            ask({ title: `Delete the agent profile ${p.displayName}?`, detail: "It can’t be restored. A profile that has runs cannot be deleted: disable it instead.", action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/agent-profiles/{agentProfile}", { params: { path: { workspace, agentProfile: p.id }, header: { "If-Match": versionTag(p.version) } } }));
                await refresh();
                focusSoon(next()?.id ?? "add-profile");
              });
            });
          } }]} />
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {!loading && profiles.data?.length === 0 && <EmptyState icon="agents" title="No agent profiles yet.">A profile gives a coding agent a name, what it works on, and how far it may go alone. It belongs to a service identity.</EmptyState>}
    {!loading && profiles.data && identities.error && <LoadFailed inline what="The service identities" error={identities.error} busy={identities.isFetching} onRetry={() => identities.refetch()} />}
    {!loading && profiles.data && (editing === undefined
      ? identities.data && <button id="add-profile" type="button" className={free.length === 0 ? "secondary" : undefined} onClick={() => { edit("new"); }} disabled={free.length === 0}>Create agent profile</button>
      : <ProfileForm key={editing === "new" ? "new" : editing.id} profile={editing === "new" ? undefined : editing} identities={free}
        repositories={repositories.data} action={action} onCancel={() => { closed(); }}
        onSubmit={(body) => {
          action.run(async () => {
            if (editing === "new") {
              data(await api.POST("/workspaces/{workspace}/agent-profiles", { params: { path: { workspace } }, body: body as components["schemas"]["AgentProfileInput"] }));
            } else {
              data(await api.PATCH("/workspaces/{workspace}/agent-profiles/{agentProfile}", {
                params: { path: { workspace, agentProfile: editing.id }, header: { "If-Match": versionTag(editing.version) } }, body,
              }));
            }
            await refresh();
            closed();
            announce(`Agent profile ${body.displayName ?? ""} ${editing === "new" ? "created" : "saved"}.`);
          });
        }} />)}
    {!loading && profiles.data && identities.data && free.length === 0 && editing === undefined && <p className="muted">
      {identities.data.some((i) => i.active && !i.plugin) ? "Every active service identity has a profile. To add another agent, create one more in " : "An agent profile belongs to a service identity. Create one first in "}
      <a href={href({ workspace, settings: "service-identities" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "service-identities" }); }}>Service identities</a>.</p>}
  </section>;
}

function ProfileForm({ profile, identities, repositories, action, onSubmit, onCancel }: {
  profile: AgentProfile | undefined; identities: components["schemas"]["ServiceIdentity"][]; repositories: components["schemas"]["GitRepository"][] | null | undefined;
  action: Action; onSubmit: (body: ProfileBody) => void; onCancel: () => void;
}) {
  const [merge, setMerge] = useState<string>(profile?.mergePolicy ?? "manual");
  const [identity, setIdentity] = useState("");
  return <Form action={action} submit={(f) => {
    // Commas, semicolons or spaces between them, any case (Postel's law).
    const capabilities = [...new Set(val(f, "capabilities").split(/[\s,;]+/u).map((c) => c.trim().toLowerCase()).filter(Boolean))];
    const wrong = capabilities.find((c) => !/^[a-z0-9][a-z0-9_.-]{0,49}$/u.test(c));
    if (wrong !== undefined) {
      action.fail(`“${wrong}” cannot be a capability. Use one word of up to 50 letters, digits, dots, dashes or underscores, starting with a letter or digit, and commas between them.`, "capabilities");
      return;
    }
    const body: ProfileBody = {
      displayName: val(f, "displayName").trim(), avatarColor: val(f, "avatarColor"), harness: val(f, "harness").trim(),
      capabilities,
      // Sent only when the form showed them: a list that is loading or failed must not clear the choice.
      ...(repositories?.length && { repositoryIds: f.getAll("repository").filter((x): x is string => typeof x === "string") }),
      concurrency: Number(val(f, "concurrency")), startApproval: f.get("startApproval") === "on", enabled: f.get("enabled") === "on",
      mergePolicy: val(f, "mergePolicy") === "auto" ? "auto" : "manual",
    };
    if (!profile) body.serviceIdentityId = val(f, "serviceIdentityId");
    onSubmit(body);
  }}>
    <legend id="profile-form-title">{profile ? `Edit ${profile.displayName}` : "New agent profile"}</legend>
    {/* Three groups of few fields each (chunking, proximity): who the agent is, what it works on, and how far it may go alone. */}
    <FieldGroup legend="Who it is">
      {/* Identities are data: a searchable list, the first free one picked (choice overload, Parkinson's law). */}
      {!profile && <label className="field"><span>Service identity</span><SearchSelect name="serviceIdentityId" required value={identity || identities[0]?.id || ""} onChange={setIdentity}
        options={identities.map((i) => ({ value: i.id, label: i.name }))} /></label>}
      <div className="row">
        <label className="field"><span>Agent name</span><input name="displayName" required maxLength={100} defaultValue={profile?.displayName} {...fill.thingName()} /></label>
        <label className="field"><span>Avatar color</span><input name="avatarColor" type="color" defaultValue={profile?.avatarColor ?? "#336699"} /></label>
      </div>
    </FieldGroup>
    <FieldGroup legend="What it works on">
      <label className="field"><span>Capabilities (comma-separated)</span>
        <input name="capabilities" defaultValue={profile?.capabilities.join(", ")} placeholder="planning, coding, review" aria-describedby="capabilities-help" {...fill.thingName()} /></label>
      <p id="capabilities-help" className="hint field-hint">Pipeline stages pick an agent by these words. Commas or spaces between them.</p>
      <label className="field"><span>Harness</span><input name="harness" maxLength={100} defaultValue={profile?.harness} placeholder="claude-code" {...fill.thingName()} /></label>
      {!repositories && profile && profile.repositoryIds.length > 0 && <p className="muted">The repositories could not be loaded; this agent keeps the {profile.repositoryIds.length} it has.</p>}
      {repositories && repositories.length > 0 && <fieldset>
        <legend>Repositories</legend>
        {repositories.map((r) => <label key={r.id} className="check"><input type="checkbox" name="repository" value={r.id}
          defaultChecked={profile?.repositoryIds.includes(r.id)} /> {r.fullName}</label>)}
      </fieldset>}
    </FieldGroup>
    <FieldGroup legend="How far it may go alone" hint="The safe choices are the defaults: a person starts each run and reads each change.">
      <label className="check"><input type="checkbox" name="startApproval" defaultChecked={profile?.startApproval ?? true} /> Runs need a start approval</label>
      <label className="field"><span>Concurrent runs</span><input name="concurrency" type="text" inputMode="numeric" data-normalise="number" min={1} max={10} required autoComplete="off" defaultValue={profile?.concurrency ?? 1} aria-describedby="concurrency-hint" />
        <span id="concurrency-hint" className="hint">1 to 10 runs at the same time.</span></label>
      <CompareChoice legend="Pull requests" name="mergePolicy" value={merge} onChange={setMerge} recommended="manual"
        facts={["A person reads the change before it merges", "Merges once checks pass", "Needs autoMerge in the adapter’s configuration"]}
        options={[
          { id: "manual", title: "Wait for a person’s review", summary: "The pull request waits for someone to merge it.", has: [true, false, false] },
          { id: "auto", title: "Merge automatically after an approved plan", summary: "Code from an approved plan lands without anyone reading the diff, where branch protection allows.", has: [false, true, true] },
        ]}
        hint="The Git provider merges only when branch protection allows." />
    </FieldGroup>
    <label className="check"><input type="checkbox" name="enabled" defaultChecked={profile?.enabled ?? true} /> Enabled</label>
    <FormError />
    {/* The one primary at the end, Cancel beside it (Jakob's law). */}
    <FormActions onCancel={onCancel}><button type="submit">{profile ? "Save agent profile" : "Create agent profile"}</button></FormActions>
  </Form>;
}
