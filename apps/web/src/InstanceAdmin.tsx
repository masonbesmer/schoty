import type { Me } from "./Auth.tsx";
import { Organizations } from "./Organizations.tsx";
import { Users } from "./admin/Users.tsx";

/** /admin: instance administrators manage every organization and every person. */
export function InstanceAdmin({ user }: { user: Me }) {
  return <main className="account-page" id="main-content">
    <a href="/" className="back">← Workspace</a>
    <h1>Instance administration</h1>
    {user.isInstanceAdmin ? <>
      <Organizations user={user} />
      <Users self={user.id} />
    </> : <p className="notice">Only instance administrators can open this page.</p>}
  </main>;
}
