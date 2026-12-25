import { useCallback, useState } from "react";
import type { Me } from "./Auth.tsx";
import { AllWorkspaces } from "./Workspaces.tsx";
import { Users } from "./admin/Users.tsx";
import { Invitations } from "./admin/Invitations.tsx";
import { PageLoading } from "./loading.tsx";
import { useTitle } from "./title.ts";

/** Whether a section has had its first answer, and how it says so. */
function useReady(): [boolean, () => void] {
  const [ready, setReady] = useState(false);
  return [ready, useCallback(() => { setReady(true); }, [])];
}

/** /admin: instance administrators manage every workspace and every person. Its sections stand at once, when all are known (ADR 0185). */
export function InstanceAdmin({ user }: { user: Me }) {
  useTitle("Instance administration");
  const [workspaces, onWorkspaces] = useReady();
  const [people, onPeople] = useReady();
  const [invitations, onInvitations] = useReady();
  const ready = workspaces && people && invitations;
  return <main className="account-page wide" id="main-content">
    <a href="/" className="back">← Workspace</a>
    <h1>Instance administration</h1>
    {user.isInstanceAdmin ? <>
      {!ready && <PageLoading>Loading administration…</PageLoading>}
      <div className="admin-parts" data-waits={!ready || undefined}>
        <AllWorkspaces onReady={onWorkspaces} />
        <Users self={user.id} onReady={onPeople} />
        <Invitations onReady={onInvitations} />
      </div>
    </> : <p className="notice">Only instance administrators can open this page.</p>}
  </main>;
}
