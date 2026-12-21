import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

/** The longest an issue's parts stay back for a slow read. */
const SETTLE_WAIT_MS = 1500;

/**
 * Whether the first reads of an issue's parts (sub-issues, attachments, links, activity, properties) are in (ADR 0164
 * §8). They are read together; drawn as each one lands, every part pushes those below it down. Reads are matched by
 * what they are about: the issue, its project, or the lists shared by the workspace. Once settled, an issue stays so:
 * later refetches change its parts in place. A slow read holds the rest back for at most SETTLE_WAIT_MS.
 */
export function useSettled(issue: { id: string; projectId: string } | undefined): boolean {
  const client = useQueryClient();
  const [settled, setSettled] = useState<string>();
  const id = issue?.id;
  const project = issue?.projectId;
  // Runs after the parts' own effects, which start their reads.
  useEffect(() => {
    if (!id || !project) return;
    const about = new Set<unknown>([id, project, "assist-providers", "agent-profiles", "people"]);
    const waiting = () => client.isFetching({ predicate: (query) => query.state.status === "pending" && query.queryKey.some((part) => about.has(part)) }) > 0;
    let frame = 0;
    // A read that starts when another lands counts too, so the answer is taken a frame later.
    const check = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { if (!waiting()) setSettled(id); }); };
    const unsubscribe = client.getQueryCache().subscribe(check);
    const limit = setTimeout(() => { setSettled(id); }, SETTLE_WAIT_MS);
    check();
    return () => { unsubscribe(); cancelAnimationFrame(frame); clearTimeout(limit); };
  }, [client, id, project]);
  return id !== undefined && settled === id;
}
