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

export const approvalKindLabel: Record<Approval["kind"], string> = { start: "Start", stage: "Stage", merge: "Merge", custom: "Other" };

/** Agent profiles of the organization (every member may read them). */
export function useAgentProfiles() {
  const { org } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("agent-profiles"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/agent-profiles", { params: { path: { org } }, signal })).items,
  });
}

/** Pipelines of a project; contributors and managers may read them. */
export function usePipelines(project: string | undefined, enabled = true) {
  const { org } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("pipelines", project),
    enabled: Boolean(project) && enabled,
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/projects/{project}/pipelines", { params: { path: { org, project: project ?? "" } }, signal })).items,
  });
}
