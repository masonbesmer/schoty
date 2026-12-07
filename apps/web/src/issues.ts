import type { components, Issue, RichTextDoc } from "@schoty/sdk";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { api, data, pages } from "./api.ts";

export type Project = components["schemas"]["Project"];
export type SavedView = components["schemas"]["SavedView"];
export type WorkflowStatus = components["schemas"]["WorkflowStatus"];
export type ProjectIssueType = components["schemas"]["ProjectIssueType"];
export type { Issue };

/** Organization scope shared by the workspace screens. Query keys start with the user and organization. */
export type Scope = { user: string; org: string; role: OrgRole; projects: Project[]; instanceAdmin?: boolean };
export type OrgRole = components["schemas"]["OrgRole"];
export const ScopeContext = createContext<Scope | undefined>(undefined);

export function useScope(): Scope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("missing workspace scope");
  return scope;
}

export const isOrgAdmin = (role: OrgRole) => role === "owner" || role === "admin";

export function useKey() {
  const { user, org } = useScope();
  return (...parts: unknown[]) => ["schoty", user, org, ...parts];
}

/** Refetches every query for issues, boards, views and search in this organization. */
export function useRefresh() {
  const client = useQueryClient();
  const { user, org } = useScope();
  return () => client.invalidateQueries({ queryKey: ["schoty", user, org] });
}

const typesQuery = (org: string, key: ReturnType<typeof useKey>, project: string) => ({
  queryKey: key("project-types", project),
  staleTime: 60_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/orgs/{org}/projects/{project}/issue-types", {
    params: { path: { org, project } }, signal,
  })).items,
});

export function useProjectTypes(project: string | undefined) {
  const { org } = useScope();
  const key = useKey();
  return useQuery({ ...typesQuery(org, key, project ?? ""), enabled: Boolean(project) });
}

/** The issue types of several projects, sharing useProjectTypes' cache. */
export function useTypesOf(projects: string[]) {
  const { org } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => typesQuery(org, key, project)) });
}

export function workflowStatus(types: ProjectIssueType[] | undefined, issue: Pick<Issue, "type" | "status">): WorkflowStatus | undefined {
  return types?.find((item) => item.type.key === issue.type)?.statuses?.find((status) => status.id === issue.status);
}

export function statusName(types: ProjectIssueType[] | undefined, issue: Pick<Issue, "type" | "status">): string {
  return workflowStatus(types, issue)?.name ?? issue.status;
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

/** Saved views the caller can read, shared by the sidebar and the command palette. */
export function useViews() {
  const { org } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("views"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/views", {
      params: { path: { org }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

export type IssueTemplate = components["schemas"]["IssueTemplate"];

/** Templates of a project. Only people who can create issues there may list them. */
export function useTemplates(project: string | undefined) {
  const { org } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("templates", project),
    enabled: Boolean(project),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/projects/{project}/templates", {
      params: { path: { org, project: project ?? "" }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

export { dateAfter } from "./dates.ts";

type Key = (...parts: unknown[]) => unknown[];

const labelsQuery = (org: string, key: Key, project: string) => ({
  queryKey: key("labels", project),
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/labels", {
    params: { path: { org }, query: { projectId: project, ...(cursor && { cursor }) } }, signal,
  }))),
  staleTime: 60_000,
});

/** Labels usable in a project: its own and the organization's. */
export function useProjectLabels(project: string) {
  const { org } = useScope();
  return useQuery(labelsQuery(org, useKey(), project));
}

/** Labels usable in several projects, sharing useProjectLabels' cache. */
export function useLabelsOf(projects: string[]) {
  const { org } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => labelsQuery(org, key, project)) });
}

const milestonesQuery = (org: string, key: Key, project: string) => ({
  queryKey: key("milestones", project),
  queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/orgs/{org}/projects/{project}/milestones", {
    params: { path: { org, project } }, signal,
  })).items,
});

/** Milestones of a readable project (V3-4). */
export function useMilestones(project: string) {
  const { org } = useScope();
  return useQuery(milestonesQuery(org, useKey(), project));
}

/** Milestones of several projects, sharing useMilestones' cache. */
export function useMilestonesOf(projects: string[]) {
  const { org } = useScope();
  const key = useKey();
  return useQueries({ queries: projects.map((project) => milestonesQuery(org, key, project)) });
}

const assignableQuery = (org: string, key: Key, project: string) => ({
  queryKey: key("assignable", project),
  staleTime: 60_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => pages(async (cursor) => data(await api.GET("/orgs/{org}/projects/{project}/assignable-users", {
    params: { path: { org, project }, query: cursor ? { cursor } : {} }, signal,
  }))),
});

/** People who may be assigned in a project (ADR 0059); lower project roles see at most themselves. */
export function useAssignable(project: string) {
  const { org } = useScope();
  return useQuery(assignableQuery(org, useKey(), project));
}

/** Display names of the assignable people of several projects, by user id. */
export function usePeople(projects: string[]): Map<string, string> {
  const { org } = useScope();
  const key = useKey();
  const lists = useQueries({ queries: projects.map((project) => assignableQuery(org, key, project)) });
  return new Map(lists.flatMap((list) => list.data ?? []).map((person) => [person.id, person.displayName]));
}
