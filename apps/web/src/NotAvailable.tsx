import type { components } from "@schoty/sdk";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "./api.ts";
import { isUUID, useKey, useScope } from "./issues.ts";
import { follow, href, type Route } from "./route.ts";

type Workspace = components["schemas"]["Workspace"];

/** A page whose address names something the reader cannot open: what it is, why that can be, and where to go on (P02-002). */
export function NotAvailable({ title, children }: { title: string; children: ReactNode }) {
  const { workspace } = useScope();
  return <div className="not-available">
    <h1>{title}</h1>
    {children}
    <p><a className="button" href={href({ workspace })} onClick={(event) => { follow(event, { workspace }); }}>All projects</a></p>
  </div>;
}

/**
 * A link that names the wrong workspace (P20-013): when the project or issue it points at is in another of the reader's
 * workspaces, a link that opens it there. An issue key can exist in several.
 */
export function Elsewhere({ project, issue }: { project?: string; issue?: string }) {
  const { user, workspace } = useScope();
  const key = useKey();
  // The shell loaded the reader's workspaces under this key.
  const others = (useQueryClient().getQueryData<Workspace[]>(["schoty", user, "workspaces"]) ?? []).filter((item) => item.id !== workspace);
  const found = useQueries({ queries: others.map((other) => ({
    queryKey: key("elsewhere", other.id, project ?? issue),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const at = other.id;
      const response = project !== undefined ? (await api.GET("/workspaces/{workspace}/projects/{project}", { params: { path: { workspace: at, project } }, signal })).response
        : isUUID(issue ?? "") ? (await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace: at, issue: issue ?? "" } }, signal })).response
          : (await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace: at, issueKey: issue ?? "" } }, signal })).response;
      return response.ok;
    },
  })) });
  const there = others.filter((_, at) => found[at]?.data);
  if (there.length === 0) return null;
  return <p role="status">{project !== undefined ? "It is in another of your workspaces: " : there.length > 1 ? `Other workspaces of yours have an issue ${issue ?? ""}: ` : "It is in another of your workspaces: "}
    {there.map((item, at) => {
      const to: Route = { workspace: item.id, project, issue };
      return <span key={item.id}>{at > 0 && ", "}<a href={href(to)} onClick={(event) => { follow(event, to); }}>open it in {item.name}</a></span>;
    })}.</p>;
}
