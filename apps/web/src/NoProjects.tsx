import { EmptyState } from "./EmptyState.tsx";
import { isWorkspaceAdmin, useScope } from "./issues.ts";
import { follow, href } from "./route.ts";
import { buttonClass } from "./ux/Button.tsx";
import { Steps } from "./ux/Progress.tsx";

/** The way from nothing to a first issue (goal-gradient effect): the Get started page is at its first step, an empty workspace at its second. */
export const firstRunSteps = ["Create a workspace", "Create a project", "Add your first issue"] as const;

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

/**
 * The landing page of a workspace without projects (A01-7). For who may create one: where the workspace stands on the way to its
 * first issue, the step already done counted (goal-gradient effect), what a project is in one sentence (paradox of the active
 * user), and the one next step as the page's only filled button (Von Restorff effect). The form there fills the key in from
 * the name (Tesler's law). For everyone else: why the page is empty and whom to ask.
 */
export function FirstRun() {
  const { workspace, role } = useScope();
  if (!isWorkspaceAdmin(role)) {
    return <EmptyState icon="projects" title="No projects are available to this account.">Ask a workspace owner or admin to give you access.</EmptyState>;
  }
  const to = { workspace, settings: "projects" };
  return <section className="panel first-run" aria-labelledby="first-run-title">
    <Steps steps={firstRunSteps} current={1} label="Getting started" />
    <h2 id="first-run-title">Create your first project</h2>
    <p>This workspace has no projects yet. A project holds issues and the board they move across; its key, the letters before each issue number, is filled in from its name.</p>
    <p><a className={buttonClass("primary")} href={href(to)} onClick={(event) => { follow(event, to); }}>Create a project</a></p>
  </section>;
}
