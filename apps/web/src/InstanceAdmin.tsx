import type { Me } from "./Auth.tsx";
import { Workspaces } from "./Workspaces.tsx";
import { Users } from "./admin/Users.tsx";
import { Invitations } from "./admin/Invitations.tsx";
import { useTitle } from "./title.ts";

/** /admin: instance administrators manage every workspace and every person. */
export function InstanceAdmin({ user }: { user: Me }) {
  useTitle("Instance administration");
  return <main className="account-page" id="main-content">
    <a href="/" className="back">← Workspace</a>
    <h1>Instance administration</h1>
    {user.isInstanceAdmin ? <>
      <Workspaces user={user} />
      <Users self={user.id} />
      <Invitations />
    </> : <p className="notice">Only instance administrators can open this page.</p>}
  </main>;
}
