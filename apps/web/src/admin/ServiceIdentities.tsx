import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { announce } from "../announce.tsx";
import { api, check, data, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SkeletonTable } from "../ux/Skeleton.tsx";
import { fill } from "../ux/remember.ts";
import { follow, href, navigate, useRoute } from "../route.ts";
import { Tokens, type TokenInput } from "../Tokens.tsx";
import { Forbidden, useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { TableScroll } from "../Table.tsx";
import { EmptyState } from "../EmptyState.tsx";

type Identity = components["schemas"]["ServiceIdentity"];

/** The workspace's service identities, for owners and admins only. `plugin` marks those an installed plugin manages (ADR 0053). */
export function useServiceIdentities(enabled: boolean) {
  const { workspace } = useScope();
  return useQuery({
    queryKey: useKey()("admin", "service-identities"),
    enabled,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/service-identities", { params: { path: { workspace } }, signal })).items,
  });
}

/** Workspace settings › Service identities: create, disable, and manage tokens (ADR 0044). */
export function ServiceIdentities() {
  const { workspace, role } = useScope();
  const route = useRoute();
  const key = useKey()("admin", "service-identities");
  const client = useQueryClient();
  const action = useAdminAction();
  const list = useServiceIdentities(isWorkspaceAdmin(role));
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const selected = list.data?.find((item) => item.id === route.item && !item.plugin);

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="service-identities-title">
      <h2 id="service-identities-title">Service identities</h2>
      <p className="muted">Automations and agents act as service identities. They are workspace members that cannot sign in;
        give them project access with project grants and use them through API tokens.</p>
      <Alert>{action.error}</Alert>
      {list.isPending && <SkeletonTable label="Loading service identities…" columns={4} rows={2} />}
      {list.error && <LoadFailed inline what="The service identities" error={list.error} busy={list.isFetching} onRetry={() => list.refetch()} />}
      {list.data && list.data.length > 0 && <TableScroll label="Identities and their tokens" actions cards><table className="issues">
        <thead><tr><th scope="col">Name</th><th scope="col">Description</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{list.data.map((item) => <tr key={item.id}>
          <td>{item.name}</td>
          <td>{item.description}</td>
          <td>{item.plugin ? "Managed by its plugin" : item.active ? "Active" : "Disabled"}</td>
          {/* A plugin's identity, its state and token belong to the install (ADR 0053): managed under Settings › Plugins. */}
          {item.plugin ? <td><a href={href({ workspace, settings: "plugins" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "plugins" }); }}>Plugins<span className="visually-hidden"> ({item.name})</span></a></td> : <td className="actions">
            {/* Opening its tokens is following a link (Jakob's law): a new tab works, and the open one is the current page. */}
            <a className="button secondary" href={href({ workspace, settings: "service-identities", item: item.id })} aria-current={item.id === route.item ? "page" : undefined}
              onClick={(event) => { if (follow(event, { workspace, settings: "service-identities", item: item.id })) focusSoon("identity-tokens-title"); }}>Tokens<span className="visually-hidden"> of {item.name}</span></a>
            {/* One action in view; turning it off or on behind "…" (Hick's law), Disable drawn as the destructive one it is. */}
            <MoreMenu label={`More actions for ${item.name}`} items={[{ label: item.active ? "Disable…" : "Enable", danger: item.active, disabled: action.busy, run: () => {
              const toggle = () => {
                action.run(async () => {
                  data(await api.PATCH("/workspaces/{workspace}/service-identities/{serviceIdentity}", {
                    params: { path: { workspace, serviceIdentity: item.id }, header: { "If-Match": versionTag(item.version) } }, body: { active: !item.active },
                  }));
                  await refresh();
                  announce(item.active ? `${item.name} is disabled; its tokens are revoked.` : `${item.name} is enabled. Give it a new token under Tokens.`);
                });
              };
              if (item.active) ask({ title: `Disable ${item.name}?`, detail: "All of its tokens are revoked. Enabling it again does not bring them back.", action: "Disable" }, toggle);
              else toggle();
            } }]} />
          </td>}
        </tr>)}</tbody>
      </table></TableScroll>}
      {list.data?.length === 0 && <EmptyState icon="agents" title="No service identities yet."
        action={<button type="button" className="secondary" onClick={() => { focusSoon("new-identity-name"); }}>Make a service identity</button>}>
        One stands for a script, an automation or an agent in the workspace; give it a token once it is made.</EmptyState>}
      {/* One thing to finish at a time (R07b-9): while an identity's tokens are open, its own form is the page's. */}
      {selected && <button type="button" className="secondary" onClick={() => { navigate({ workspace, settings: "service-identities" }); focusSoon("new-identity-name"); }}>New service identity</button>}
      {/* Hidden, not gone: what was typed in it is still there afterwards (REV1-4). */}
      {list.data && <Form hidden={Boolean(selected)} className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
        action.run(async () => {
          const created = data(await api.POST("/workspaces/{workspace}/service-identities", {
            params: { path: { workspace } }, body: { name: val(fields, "name").trim(), description: val(fields, "description").trim() },
          }));
          form.reset();
          await refresh();
          navigate({ workspace, settings: "service-identities", item: created.id });
          focusSoon("identity-tokens-title");
          announce(`Service identity ${created.name} created.`);
        });
      }}>
        <label className="field"><span>Service identity name</span><input id="new-identity-name" name="name" required maxLength={100} {...fill.thingName()} /></label>
        <label className="field"><span>Description</span><input name="description" maxLength={1000} {...fill.thingName()} /></label>
        <FormError />
        <button type="submit" disabled={action.busy}>Create service identity</button>
      </Form>}
    </section>
    {selected && <IdentityTokens key={selected.id} identity={selected} />}
  </>;
}

function IdentityTokens({ identity }: { identity: Identity }) {
  const { workspace } = useScope();
  const path = { workspace, serviceIdentity: identity.id };
  const load = useCallback(async () => data(await api.GET("/workspaces/{workspace}/service-identities/{serviceIdentity}/tokens", { params: { path: { workspace, serviceIdentity: identity.id } } })).items,
    [workspace, identity.id]);
  return <section className="panel" aria-labelledby="identity-tokens-title">
    <h3 id="identity-tokens-title">Tokens of {identity.name}</h3>
    {!identity.active && <p className="notice">This service identity is disabled. Enable it to create tokens.</p>}
    <Tokens owner={identity.name} load={load}
      create={async (body: TokenInput) => data(await api.POST("/workspaces/{workspace}/service-identities/{serviceIdentity}/tokens", { params: { path }, body }))}
      revoke={async (token) => { check(await api.DELETE("/workspaces/{workspace}/service-identities/{serviceIdentity}/tokens/{token}", { params: { path: { ...path, token } } })); }} />
  </section>;
}
