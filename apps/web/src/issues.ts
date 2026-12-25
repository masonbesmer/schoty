import type { components, Issue, RichTextDoc } from "@schoty/sdk";
import { queryOptions, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { api, data, pages } from "./api.ts";
import { filterProjects } from "./filters.ts";
import { today } from "./time.ts";

export type Project = components["schemas"]["Project"];
export type SavedView = components["schemas"]["SavedView"];
export type WorkflowStatus = components["schemas"]["WorkflowStatus"];
export type ProjectIssueType = components["schemas"]["ProjectIssueType"];
export type { Issue };

/** Workspace scope shared by the workspace screens. Query keys start with the user and workspace. */
export type Scope = { user: string; workspace: string; role: WorkspaceRole; projects: Project[]; instanceAdmin?: boolean };
export type WorkspaceRole = components["schemas"]["WorkspaceRole"];
export const ScopeContext = createContext<Scope | undefined>(undefined);

export function useScope(): Scope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("missing workspace scope");
  return scope;
}

export const isWorkspaceAdmin = (role: WorkspaceRole) => role === "owner" || role === "admin";

export function useKey() {
  const { user, workspace } = useScope();
  return (...parts: unknown[]) => ["schoty", user, workspace, ...parts];
}

/** Refetches every query for issues, boards, views and search in this workspace. */
export function useRefresh() {
  const client = useQueryClient();
  const { user, workspace } = useScope();
  return () => client.invalidateQueries({ queryKey: ["schoty", user, workspace] });
}

/** Status categories in the order work goes through them. */
export const categoryRank: Record<WorkflowStatus["category"], number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 4 };

/**
 * Statuses as every picker, popup and select lists them: by category, then in the workflow's own order, so one added later
 * stands with its kind and not after Canceled (P18-001). The Issues page groups them the same way.
 */
export const byCategory = <S extends { category: WorkflowStatus["category"] }>(statuses: S[]): S[] => [...statuses].sort((a, b) => categoryRank[a.category] - categoryRank[b.category]);

/** The statuses of several issue types, each once, in that order. */
export const statusesOf = (types: ProjectIssueType[] | undefined): WorkflowStatus[] =>
  byCategory([...new Map((types ?? []).flatMap((type) => type.statuses ?? []).map((status) => [status.id, status])).values()]);

const typesQuery = (workspace: string, key: ReturnType<typeof useKey>, project: string) => ({
  queryKey: key("project-types", project),
  staleTime: 60_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", {
    params: { path: { workspace, project } }, signal,
  })).items.map((type) => type.statuses ? { ...type, statuses: byCategory(type.statuses) } : type),
});

export function useProjectTypes(project: string | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({ ...typesQuery(workspace, key, project ?? ""), enabled: Boolean(project) });
}

/** A project's epics with their child counts (ADR 0083); off without a project. */
export function useEpics(project: string | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("epics", project),
    enabled: Boolean(project),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { childCounts: true, limit: 100, ...(cursor && { cursor }) } },
      body: { filter: { kind: "and", children: [{ kind: "project", id: project ?? "" }, { kind: "type", value: "epic" }] } }, signal,
    }))),
  });
}

/** The issue types of several projects, sharing useProjectTypes' cache. */
export function useTypesOf(projects: string[]) {
  const { workspace } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => typesQuery(workspace, key, project)) });
}

export function workflowStatus(types: ProjectIssueType[] | undefined, issue: Pick<Issue, "type" | "status">): WorkflowStatus | undefined {
  return types?.find((item) => item.type.key === issue.type)?.statuses?.find((status) => status.id === issue.status);
}

/** Whether an issue is past its due date and still open. */
export const isLate = (issue: Pick<Issue, "dueDate">, status: WorkflowStatus | undefined) =>
  Boolean(issue.dueDate && issue.dueDate < today()) && status !== undefined && status.category !== "done" && status.category !== "canceled";

/** Stands in for a status whose name has not been read; its id says nothing to a reader. */
export const statusUnread = "Status not loaded";

export function statusName(types: ProjectIssueType[] | undefined, issue: Pick<Issue, "type" | "status">): string {
  return workflowStatus(types, issue)?.name ?? (types ? issue.status : statusUnread);
}

export function typeName(types: ProjectIssueType[] | undefined, key: string): string {
  return types?.find((item) => item.type.key === key)?.type.settings.name ?? key;
}

export const priorities = ["none", "urgent", "high", "medium", "low"] as const;
export const priorityLabel: Record<string, string> = { none: "No priority", urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };

/** Converts plain text to paragraphs. The server accepts paragraphs, text and hard breaks on create. */
export function textDoc(text: string): RichTextDoc {
  const paragraphs = text.split(/\n{2,}/u).map((part) => part.trim()).filter(Boolean);
  return {
    type: "doc", schemaVersion: 1,
    content: paragraphs.map((part) => ({ type: "paragraph", content: [{ type: "text", text: part }] })),
  };
}

export const isUUID = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);

type TextNode = { text?: string | undefined; content?: TextNode[] | undefined };

/** Plain text of a document, one line per top-level block. Kept here so list screens do not load the editor. */
export function docText(doc: RichTextDoc): string {
  const walk = (node: TextNode): string => (node.text ?? "") + (node.content ?? []).map(walk).join("");
  return (doc.content as TextNode[]).map(walk).join("\n");
}

/** The one project a view belongs to: its project scope, else the only project its filter names (V21-9). */
export function projectOfView(view: SavedView) {
  if (view.scope === "project") return view.scopeId;
  const named = filterProjects(view.query?.filter);
  return named.length === 1 ? named[0] : undefined;
}

/**
 * A project the caller can read, archived or not: from the workspace's list of active projects, else read by id, so an
 * archived project's pages and issues can still be opened (ADR 0011).
 */
export function useProject(id: string | undefined) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const listed = projects.find((item) => item.id === id);
  const read = useQuery({
    queryKey: key("project", id ?? ""), enabled: id !== undefined && isUUID(id) && !listed,
    // Asked for by the page, its scope and the shell around it, one after another: one that is gone is asked for once (Y3-C11).
    retryOnMount: false,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}", { params: { path: { workspace, project: id ?? "" } }, signal })),
  });
  return { project: listed ?? (id === undefined ? undefined : read.data), pending: read.isLoading, fetching: read.isFetching, error: read.error };
}

/** Saved views the caller can read; the shell loads them beside the projects, so the navigator arrives whole. */
export const viewsQuery = (user: string, workspace: string) => queryOptions({
  queryKey: ["schoty", user, workspace, "views"],
  queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/views", {
    params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
  }))),
  // The navigator, the project page and the palette mount at different moments of one page load and share one read (ADR 0164 §5).
  staleTime: 5_000,
});

/** Saved views the caller can read, shared by the sidebar and the command palette. */
export function useViews() {
  const { user, workspace } = useScope();
  return useQuery(viewsQuery(user, workspace));
}

export type IssueTemplate = components["schemas"]["IssueTemplate"];

const templatesQuery = (workspace: string, key: Key, project: string | undefined) => ({
  queryKey: key("templates", project),
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/templates", {
    params: { path: { workspace, project: project ?? "" }, query: cursor ? { cursor } : {} }, signal,
  }))),
});

/** Templates of a project. Only people who can create issues there may list them. */
export function useTemplates(project: string | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({ ...templatesQuery(workspace, key, project), enabled: Boolean(project) });
}

export { dateAfter } from "./dates.ts";

type Key = (...parts: unknown[]) => unknown[];

const labelsQuery = (workspace: string, key: Key, project: string) => ({
  queryKey: key("labels", project),
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/labels", {
    params: { path: { workspace }, query: { projectId: project, ...(cursor && { cursor }) } }, signal,
  }))),
  staleTime: 60_000,
});

/** Labels usable in a project: its own and the workspace's. */
export function useProjectLabels(project: string) {
  const { workspace } = useScope();
  return useQuery(labelsQuery(workspace, useKey(), project));
}

/** Labels usable in several projects, sharing useProjectLabels' cache. */
export function useLabelsOf(projects: string[]) {
  const { workspace } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => labelsQuery(workspace, key, project)) });
}

const milestonesQuery = (workspace: string, key: Key, project: string) => ({
  queryKey: key("milestones", project),
  queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/milestones", {
    params: { path: { workspace, project } }, signal,
  })).items,
});

/** Milestones of a readable project (V3-4). */
export function useMilestones(project: string) {
  const { workspace } = useScope();
  return useQuery(milestonesQuery(workspace, useKey(), project));
}

/**
 * Reads what decides which chips the New issue dialog has in a project (types with their fields, templates, milestones), for
 * when its button is pointed at or focused: a dialog that opens knowing them does not grow a row a moment later (REV2-18).
 */
export function useNewIssueReads() {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  return (project: string | undefined) => {
    if (!project) return;
    const staleTime = 60_000;
    client.query({ ...typesQuery(workspace, key, project), staleTime }).catch(() => undefined);
    client.query({ ...templatesQuery(workspace, key, project), staleTime }).catch(() => undefined);
    client.query({ ...milestonesQuery(workspace, key, project), staleTime }).catch(() => undefined);
  };
}

/** Reads the names an issue of this project is drawn with, for a page that is about to open (issueReads.ts `warmIssue`). */
export function warmNames(client: QueryClient, { user, workspace }: Pick<Scope, "user" | "workspace">, project: string) {
  const key: Key = (...parts) => ["schoty", user, workspace, ...parts];
  const staleTime = 60_000;
  return Promise.allSettled([
    client.query({ ...typesQuery(workspace, key, project), staleTime }), client.query({ ...labelsQuery(workspace, key, project), staleTime }),
    client.query({ ...milestonesQuery(workspace, key, project), staleTime }), client.query({ ...assignableQuery(workspace, key, project), staleTime }),
    client.query({ ...peopleQuery(workspace, key), staleTime }),
  ]);
}

/** Milestones of several projects, sharing useMilestones' cache. */
export function useMilestonesOf(projects: string[]) {
  const { workspace } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => milestonesQuery(workspace, key, project)) });
}

const assignableQuery = (workspace: string, key: Key, project: string) => ({
  queryKey: key("assignable", project),
  staleTime: 60_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/assignable-users", {
    params: { path: { workspace, project }, query: cursor ? { cursor } : {} }, signal,
  }))),
});

/** People who may be assigned in a project (ADR 0059); lower project roles see at most themselves. */
export function useAssignable(project: string) {
  const { workspace } = useScope();
  return useQuery(assignableQuery(workspace, useKey(), project));
}

/** The assignable people of several projects, sharing useAssignable's cache. */
export function useAssignableOf(projects: string[]) {
  const { workspace } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => assignableQuery(workspace, key, project)) });
}

/**
 * What to call a person whose name is not in the project's people list (A03-5): `meant` ("Former member", "Person
 * without access") for contributors and managers, who get the whole list (ADR 0059), so such a person has left or
 * lost access. Viewers and guests get at most themselves, so for them it only means the name is not shown to them. While the
 * people have not been read, or could not be, a missing name says nothing about who the person is.
 */
export function useUnnamed(project: string): (meant: string) => string {
  const { projects, role } = useScope();
  // Members, admins and owners read every workspace member's name (ADR 0143), so a person still unnamed has left.
  const everyone = role !== "guest" || (projects.find((item) => item.id === project)?.capabilities.mutateIssues ?? false);
  const read = useDirectory().data !== undefined;
  return (meant) => !read ? "Name not loaded" : everyone ? meant : "Name not shown";
}

/** Shown after the name of a disabled account, whose assignments and field values stay (A12-2). */
export const inactiveSuffix = " (inactive)";

/** Display name of a workspace person; a disabled account's is marked inactive. */
export const personName = (person: { displayName: string; active: boolean }) => person.active ? person.displayName : person.displayName + inactiveSuffix;

/**
 * Names of the workspace's people (ADR 0143): every member, admin and owner gets them all; a guest gets only
 * themselves. No emails or roles.
 */
export function useDirectory() {
  const { workspace } = useScope();
  return useQuery(peopleQuery(workspace, useKey()));
}

const peopleQuery = (workspace: string, key: Key) => ({
  queryKey: key("people"),
  staleTime: 60_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/people", {
    params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
  }))),
});

/** Display names of the workspace's people and the assignable people of several projects, by user id. */
export function usePeople(projects: string[]): Map<string, string> {
  const directory = useDirectory().data ?? [];
  const lists = useAssignableOf(projects);
  return new Map([
    ...lists.flatMap((list) => list.data ?? []).map((person): [string, string] => [person.id, person.displayName]),
    ...directory.map((person): [string, string] => [person.id, personName(person)]),
  ]);
}

/**
 * People to offer for a mention: persons, not bots, plugins or disabled accounts, which read nothing (P13-012). The server
 * takes only people who can read the project; those are who may be assigned in it, a list that contributors get whole. Someone
 * who may only comment gets themselves there, so for them it is the workspace's people.
 */
export function useMentionable(project: string): { id: string; label: string }[] {
  const { projects } = useScope();
  const directory = useDirectory().data ?? [];
  const assignable = useAssignable(project).data ?? [];
  const whole = projects.find((item) => item.id === project)?.capabilities.mutateIssues ?? false;
  const bots = new Set(directory.filter((person) => person.kind === "service").map((person) => person.id));
  return (whole ? assignable.filter((person) => !bots.has(person.id)) : directory.filter((person) => person.active && !bots.has(person.id)))
    .map((person) => ({ id: person.id, label: person.displayName }));
}

/** Said where a project viewer sees issues read-only (A17-3), in the words of the server's 403 for a viewer's change. */
export const viewOnly = "You can view this project. Ask a project manager for access to change issues.";
