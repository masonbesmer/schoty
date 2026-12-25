import type { components } from "@schoty/sdk";
import { infiniteQueryOptions, keepPreviousData, queryOptions, type QueryClient } from "@tanstack/react-query";
import { api, data, pages } from "./api.ts";
import { isUUID, warmNames, type Issue } from "./issues.ts";

/** Whose cache: every key starts with the person and the workspace (issues.ts). */
type Place = { user: string; workspace: string };
type CommentPage = components["schemas"]["CommentPage"];
type ActivityPage = components["schemas"]["IssueActivityPage"];
type IssueBacklinkPage = components["schemas"]["IssueBacklinkPage"];

const at = ({ user, workspace }: Place, ...parts: unknown[]) => ["schoty", user, workspace, ...parts];
const path = (workspace: string, issue: string) => ({ path: { workspace, issue } });

/** How long what was read for an issue counts as new: the page that opens right after it was read ahead does not read it twice. A live event makes it old at once. */
export const ISSUE_FRESH_MS = 5_000;
/** The same for what the whole workspace shares and seldom changes (its AI providers and agent profiles). */
const SHARED_FRESH_MS = 60_000;
/** How many threads are read ahead with their issue; the page asks for the rest when it opens. */
const REPLIES_AHEAD = 10;

/** One issue, by its key or its id. */
export const issueRead = (place: Place, reference: string) => queryOptions({
  queryKey: at(place, "issue", reference),
  queryFn: async ({ signal }) => isUUID(reference)
    ? data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: path(place.workspace, reference), signal }))
    : data(await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace: place.workspace, issueKey: reference } }, signal })),
});

/** The issues in what a list, a board column or an issue read holds, whatever its shape: pages of items, items, or one issue. */
function* issuesIn(value: unknown): Generator<Issue> {
  if (Array.isArray(value)) { for (const item of value) yield* issuesIn(item); return; }
  if (typeof value !== "object" || value === null) return;
  if ("pages" in value) yield* issuesIn(value.pages);
  else if ("items" in value) yield* issuesIn(value.items);
  // Only a whole issue: a search result or a related issue has a key and a title, but no text and no version.
  else if ("key" in value && "projectId" in value && "description" in value && "version" in value) yield value as Issue;
}

/** Whole issues are in these; the trash holds some too, but those no longer open. */
const issueLists = new Set(["board", "issues", "backlog", "issue", "epics", "home", "milestones", "schedule"]);

/** The newest version of an issue that anything on the page has read: its page can ask for its parts before the server has answered for the issue itself. */
export function knownIssue(client: QueryClient, place: Place, reference: string): Issue | undefined {
  let known: Issue | undefined;
  for (const query of client.getQueryCache().findAll({ queryKey: at(place) })) {
    if (!issueLists.has(String(query.queryKey[3]))) continue;
    for (const issue of issuesIn(query.state.data)) {
      if ((issue.key === reference || issue.id === reference) && issue.version > (known?.version ?? -1)) known = issue;
    }
  }
  return known;
}

export const childrenRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "children"),
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", { params: path(place.workspace, issue), signal })).items,
});

/** An issue's root comments, or the replies to `parent`, from the newest back. */
export const commentsRead = (place: Place, issue: string, parent?: string) => infiniteQueryOptions({
  queryKey: parent ? at(place, "issue", issue, "comments", parent) : at(place, "issue", issue, "comments"),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: CommentPage) => page.nextCursor,
  queryFn: async ({ pageParam, signal }): Promise<CommentPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/comments", {
    params: { ...path(place.workspace, issue), query: { order: "newest", limit: 50, ...(parent && { parentId: parent }), ...(pageParam && { cursor: pageParam }) } }, signal,
  })),
});

export const activityRead = (place: Place, issue: string) => infiniteQueryOptions({
  queryKey: at(place, "issue", issue, "activity"),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: ActivityPage) => page.nextCursor,
  queryFn: async ({ pageParam, signal }): Promise<ActivityPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/activity", {
    params: { ...path(place.workspace, issue), query: { order: "newest", limit: 100, ...(pageParam && { cursor: pageParam }) } }, signal,
  })),
});

export const backlinksRead = (place: Place, issue: string) => infiniteQueryOptions({
  queryKey: at(place, "issue", issue, "referenced-by"),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: IssueBacklinkPage) => page.nextCursor,
  queryFn: async ({ pageParam, signal }): Promise<IssueBacklinkPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/referenced-by", {
    params: { ...path(place.workspace, issue), query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
  })),
});

export const attachmentsRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "attachments"),
  queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/attachments", {
    params: { ...path(place.workspace, issue), query: { limit: 100, ...(cursor && { cursor }) } }, signal }))),
});

export const relationsRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "relations"),
  queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/relations", {
    params: { ...path(place.workspace, issue), query: { limit: 100, ...(cursor && { cursor }) } }, signal }))),
});

export const pluginLinksRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "plugin-links"),
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/plugin-links", { params: path(place.workspace, issue), signal })).items,
});

export const gitLinksRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "git-links"),
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/git-links", { params: path(place.workspace, issue), signal })).items,
});

export const approvalsRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "issue", issue, "approvals"),
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/approvals", { params: path(place.workspace, issue), signal })).items,
});

export const statusHistoryRead = (place: Place, issue: Pick<Issue, "id" | "version">) => queryOptions({
  queryKey: at(place, "issue", issue.id, "status-history", issue.version),
  // A new version asks again; the rows it replaces stay meanwhile, so the section does not blink away on every edit.
  placeholderData: keepPreviousData,
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/status-history", { params: path(place.workspace, issue.id), signal })),
});

export const agentRunsRead = (place: Place, issue: string) => queryOptions({
  queryKey: at(place, "agent-runs", "issue", issue), staleTime: ISSUE_FRESH_MS,
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/agent-runs", { params: path(place.workspace, issue), signal })).items,
});

export const assistProvidersRead = (place: Place) => queryOptions({
  queryKey: at(place, "assist-providers"), staleTime: SHARED_FRESH_MS,
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/assist-providers", { params: { path: { workspace: place.workspace } }, signal })).items,
});

export const agentProfilesRead = (place: Place) => queryOptions({
  queryKey: at(place, "agent-profiles"), staleTime: SHARED_FRESH_MS,
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/agent-profiles", { params: { path: { workspace: place.workspace } }, signal })).items,
});

export const repositoriesRead = (place: Place, project: string) => queryOptions({
  queryKey: at(place, "project", project, "repositories"), staleTime: SHARED_FRESH_MS,
  queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/repositories", { params: { path: { workspace: place.workspace, project } }, signal })).items,
});

/**
 * Asks for what an issue's page is drawn from before it is opened: at the press, or once a pointer or the focus has rested on
 * a link to it. What was read a moment ago is not asked for again. It changes only when the reads start: the page waits for
 * its own reads, whether they are listed here or not (`useSettled`). Failures are the page's to report.
 */
export async function warmIssue(client: QueryClient, place: Place, reference: string): Promise<void> {
  const quiet = () => undefined;
  const stale = { staleTime: ISSUE_FRESH_MS };
  const own = client.query({ ...issueRead(place, reference), ...stale }).catch(quiet);
  const issue = knownIssue(client, place, reference) ?? await own;
  if (!issue) return;
  // The replies hang on the comments: those of the newest few come with them.
  const comments = async () => {
    const newest = (await client.infiniteQuery({ ...commentsRead(place, issue.id), ...stale })).pages[0]?.items.slice(0, REPLIES_AHEAD) ?? [];
    await Promise.all(newest.map((comment) => client.infiniteQuery({ ...commentsRead(place, issue.id, comment.id), ...stale }).catch(quiet)));
  };
  await Promise.all([own,
    comments().catch(quiet),
    warmNames(client, place, issue.projectId),
    client.query(repositoriesRead(place, issue.projectId)).catch(quiet),
    client.infiniteQuery({ ...activityRead(place, issue.id), ...stale }).catch(quiet),
    client.infiniteQuery({ ...backlinksRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...childrenRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...attachmentsRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...relationsRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...pluginLinksRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...gitLinksRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...approvalsRead(place, issue.id), ...stale }).catch(quiet),
    client.query({ ...statusHistoryRead(place, issue), ...stale }).catch(quiet),
    client.query({ ...agentRunsRead(place, issue.id), ...stale }).catch(quiet),
    ...(issue.parentId ? [
      client.query({ ...issueRead(place, issue.parentId), ...stale }).catch(quiet),
      client.query({ ...childrenRead(place, issue.parentId), ...stale }).catch(quiet),
    ] : []),
  ]);
}
