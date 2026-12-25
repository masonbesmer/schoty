import { EmptyState } from "./EmptyState.tsx";
import { isWorkspaceAdmin, useScope } from "./issues.ts";
import { follow, href } from "./route.ts";

/**
 * For a page that lists issues, in a workspace whose project list is empty for this person: nothing can be there yet, so it
 * says why, with the way to the first project for who may create one (the Projects page says the same).
 */
export function NoProjects() {
  const { workspace, role } = useScope();
  const to = { workspace, settings: "projects" };
  return isWorkspaceAdmin(role)
    ? <EmptyState icon="projects" title="This workspace has no projects yet."
      action={<a className="button secondary" href={href(to)} onClick={(event) => { follow(event, to); }}>Create a project</a>}>
      Create one to start tracking issues.
    </EmptyState>
    : <EmptyState icon="projects" title="No projects are available to this account.">Ask a workspace owner or admin to give you access.</EmptyState>;
}
