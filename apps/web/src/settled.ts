import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

/** How long an issue's parts stay back when none of their reads answers any more. */
const STALLED_MS = 5000;

/**
 * Whether the first reads of an issue's parts (sub-issues, attachments, links, activity, properties) are in (ADR 0164
 * §8). They are read together; drawn as each one lands, every part pushes those below it down. Reads are matched by
 * what they are about: the issue, its project, or the lists shared by the workspace. Once settled, an issue stays so:
 * later refetches change its parts in place. While reads keep landing the parts wait, however slow the connection is: a
 * limit counted from the start (1.5 s before) let them in one after the other on just the connections where that shows most
 * (ADR 0185 §1). A read that hangs holds the rest back for STALLED_MS after the last one that landed.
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
    // A read that starts when another lands (the replies of the comments) counts too: the parts must have been drawn with
    // what landed and have asked for the rest, so the answer is taken after two frames without news.
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { if (!waiting()) setSettled(id); }); });
    };
    let limit: ReturnType<typeof setTimeout>;
    const wait = () => { clearTimeout(limit); limit = setTimeout(() => { setSettled(id); }, STALLED_MS); };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && (event.action.type === "success" || event.action.type === "error")) wait();
      check();
    });
    wait();
    check();
    return () => { unsubscribe(); cancelAnimationFrame(frame); clearTimeout(limit); };
  }, [client, id, project]);
  return id !== undefined && settled === id;
}
