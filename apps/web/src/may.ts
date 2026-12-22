import { useScope, type Project } from "./issues.ts";

/** What the reader may do in a project, from their role there and whether it is archived (ADR 0009, ADR 0011). */
export type May = {
  /** Create and change issues. */
  edit: boolean;
  /** Open the project's settings: rename, restore, grant access. Stays while the project is archived. */
  manage: boolean;
  /** Change what the settings hold (types, templates, rules, pipelines, milestones) and share views: a manager's, unless archived. */
  configure: boolean;
};

/**
 * The one place that says which controls a project's page offers, so that nobody is offered a change the server will refuse
 * (docs/06). It only hides controls: the server checks every request by itself. An unknown project allows nothing.
 */
export function may(project: Pick<Project, "capabilities" | "archivedAt"> | undefined): May {
  const live = !project?.archivedAt;
  return {
    edit: live && (project?.capabilities.mutateIssues ?? false),
    manage: project?.capabilities.administer ?? false,
    configure: live && (project?.capabilities.administer ?? false),
  };
}

/** `may` for one of the workspace's projects by id. */
export function useMay(project: string | undefined): May {
  const { projects } = useScope();
  return may(projects.find((item) => item.id === project));
}
