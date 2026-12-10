import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { api, data } from "./api.ts";
import { useKey, useScope } from "./issues.ts";

export type AgentProfile = components["schemas"]["AgentProfile"];
export type Pipeline = components["schemas"]["Pipeline"];
export type AgentRun = components["schemas"]["AgentRun"];
export type Approval = components["schemas"]["Approval"];

export const runStateLabel: Record<components["schemas"]["AgentRunState"], string> = {
  queued: "Queued", ready: "Ready", leased: "Claimed", running: "Running", waiting_approval: "Waiting for approval",
  cancel_requested: "Cancel requested", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled", unknown: "Unknown (agent lost)",
};

export const approvalKindLabel: Record<Approval["kind"], string> = { start: "Start", stage: "Stage", merge: "Merge", custom: "Other", question: "Question", plan: "Plan", permission: "Tool outside the plan" };

/** Agent profiles of the workspace (every member may read them). */
export function useAgentProfiles() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("agent-profiles"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/agent-profiles", { params: { path: { workspace } }, signal })).items,
  });
}

/** Pipelines of a project; contributors and managers may read them. */
export function usePipelines(project: string | undefined, enabled = true) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("pipelines", project),
    enabled: Boolean(project) && enabled,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/pipelines", { params: { path: { workspace, project: project ?? "" } }, signal })).items,
  });
}

export const stageStateLabel: Record<NonNullable<AgentRun["stages"]>[number]["state"], string> = {
  pending: "Pending", running: "Running", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled",
};

/** Agents report links; only https ones become links (ADR 0046). */
export function isHttps(url: string | undefined): url is string {
  try { return url !== undefined && new URL(url).protocol === "https:"; } catch { return false; }
}

/** Pending approvals in projects where the person contributes; shared by the page and the navigation badge. */
export function usePendingApprovals() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("approvals", "pending"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/approvals", { params: { path: { workspace }, query: { state: "pending" } }, signal })).items,
  });
}
