import { useQuery } from "@tanstack/react-query";
import { announce } from "./announce.tsx";
import { api, data, requestKey, versionTag } from "./api.ts";
import { useKey, useRefresh, useScope, type Issue } from "./issues.ts";

/** The issues in a project's trash. */
export function useTrash(project: string | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("trash", project), enabled: project !== undefined,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues", {
      params: { path: { workspace }, query: { projectId: project ?? "", trashed: true, limit: 100 } }, signal,
    })).items,
  });
}

/** Takes an issue out of the trash; `parent` is its parent when that is in the trash too, and has to be restored first. */
export function useRestore() {
  const { workspace } = useScope();
  const refresh = useRefresh();
  return async (issue: Issue, parent?: Issue) => {
    const result = await api.POST("/workspaces/{workspace}/issues/{issue}/restore", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
    });
    // Somebody else restored it, deleted it for good or changed it first; the list then shows what is in the trash now.
    if (result.response.status === 412 || result.response.status === 404) {
      await refresh();
      throw new Error(`${issue.key} was already restored or changed by someone else. This page has been refreshed.`);
    }
    if (result.error?.code === "issue_hierarchy_conflict") {
      throw new Error(parent ? `Restore ${parent.key} first: ${issue.key} is its sub-issue, and its parent is in the trash too.`
        : `${issue.key}'s parent issue is in the trash. Restore the parent first.`);
    }
    data(result);
    await refresh();
    announce(`Restored ${issue.key}.`);
  };
}
