import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAgentProfiles, type AgentProfile } from "../agents.ts";
import { api, check, data, message, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val, type Action } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { Forbidden, useAdminAction } from "./common.tsx";
import { useServiceIdentities } from "./ServiceIdentities.tsx";
import { ask } from "../confirm.tsx";
import { TableScroll } from "../Table.tsx";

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
  const free = (identities.data ?? []).filter((i) => i.active && !i.plugin && !profiles.data?.some((p) => p.serviceIdentityId === i.id));

  return <section className="panel" aria-labelledby="agent-profiles-title">
    {action.dialog}
    <h2 id="agent-profiles-title">Agent profiles</h2>
    <p className="muted">An agent acts as a service identity through an API token with the agent scope; its project grants decide where it may work.
      Schoty never runs agents: it leases runs to them and records their progress.</p>
    <Alert>{action.error}</Alert>
    {profiles.error && <Alert>{message(profiles.error)}</Alert>}
    {profiles.data && profiles.data.length > 0 && <TableScroll label="Profiles" actions cards="wide"><table className="issues">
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
          <button className="quiet danger" disabled={action.busy} onClick={() => {
            ask({ title: `Delete the agent profile ${p.displayName}?`, detail: "Profiles with runs can only be disabled.", action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/agent-profiles/{agentProfile}", { params: { path: { workspace, agentProfile: p.id }, header: { "If-Match": versionTag(p.version) } } }));
                await refresh();
              });
            });
          }}>Delete<span className="visually-hidden"> {p.displayName}</span></button>
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {profiles.data?.length === 0 && <p className="muted">No agent profiles yet.</p>}
    {editing === undefined
      ? <button id="add-profile" type="button" onClick={() => { edit("new"); }} disabled={free.length === 0}>Add agent profile</button>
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
            closed();
            await refresh();
          });
        }} />}
    {free.length === 0 && editing === undefined && <p className="muted">Every active service identity has a profile. Create a service identity first.</p>}
  </section>;
}

function ProfileForm({ profile, identities, repositories, action, onSubmit, onCancel }: {
  profile: AgentProfile | undefined; identities: components["schemas"]["ServiceIdentity"][]; repositories: components["schemas"]["GitRepository"][] | null | undefined;
  action: Action; onSubmit: (body: ProfileBody) => void; onCancel: () => void;
}) {
  return <Form action={action} submit={(f) => {
    const capabilities = [...new Set(val(f, "capabilities").split(",").map((c) => c.trim().toLowerCase()).filter(Boolean))];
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
    {!profile && <label className="field"><span>Service identity</span><select name="serviceIdentityId" required>
      {identities.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>}
    <div className="row">
      <label className="field"><span>Agent name</span><input name="displayName" required maxLength={100} defaultValue={profile?.displayName} /></label>
      <label className="field"><span>Avatar color</span><input name="avatarColor" type="color" defaultValue={profile?.avatarColor ?? "#336699"} /></label>
    </div>
    <label className="field"><span>Capabilities (comma-separated)</span>
      <input name="capabilities" defaultValue={profile?.capabilities.join(", ")} placeholder="planning, coding, review" /></label>
    <label className="field"><span>Harness</span><input name="harness" maxLength={100} defaultValue={profile?.harness} placeholder="claude-code" /></label>
    <label className="field"><span>Concurrent runs</span><input name="concurrency" type="number" min={1} max={10} required defaultValue={profile?.concurrency ?? 1} /></label>
    {!repositories && profile && profile.repositoryIds.length > 0 && <p className="muted">The repositories could not be loaded; this agent keeps the {profile.repositoryIds.length} it has.</p>}
    {repositories && repositories.length > 0 && <fieldset>
      <legend>Repositories</legend>
      {repositories.map((r) => <label key={r.id} className="check"><input type="checkbox" name="repository" value={r.id}
        defaultChecked={profile?.repositoryIds.includes(r.id)} /> {r.fullName}</label>)}
    </fieldset>}
    <label className="check"><input type="checkbox" name="startApproval" defaultChecked={profile?.startApproval ?? true} /> Runs need a start approval</label>
    <label className="field"><span>Pull requests</span><select name="mergePolicy" defaultValue={profile?.mergePolicy ?? "manual"} aria-describedby="merge-policy-help">
      <option value="manual">Wait for a person’s review</option>
      <option value="auto">Merge automatically after an approved plan</option>
    </select></label>
    <p id="merge-policy-help" className="muted">Automatic merging also needs autoMerge on the repository in the adapter’s configuration. The Git provider merges only when branch protection allows; without a required review, code from an approved plan lands once checks pass, without anyone reading the diff.</p>
    <label className="check"><input type="checkbox" name="enabled" defaultChecked={profile?.enabled ?? true} /> Enabled</label>
    <FormError />
    <div className="actions">
      <button type="submit">{profile ? "Save agent profile" : "Create agent profile"}</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
    </div>
  </Form>;
}
