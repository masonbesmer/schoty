import { ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMedia } from "./swipe.ts";

export type GraphStage = { id: string; name: string; needs: string[]; approval: boolean; state?: string | undefined };

/**
 * Read-only stage graph (ADR 0046): columns by distance along `needs`. Pointer
 * and keyboard users get the same content from the list callers render next to it.
 */
export function StageGraph({ stages, caption, stateLabel }: { stages: GraphStage[]; caption: string; stateLabel?: (state: string) => string }) {
  // On a touch screen a swipe scrolls the page; the list beside the graph has all of it (P19-004).
  const touch = useMedia("(pointer: coarse)");
  const ids = new Set(stages.map((s) => s.id));
  const depth: Record<string, number> = {};
  for (let pass = 0; pass <= stages.length; pass++) {
    for (const s of stages) depth[s.id] = Math.max(0, ...s.needs.filter((n) => ids.has(n) && n !== s.id).map((n) => (depth[n] ?? 0) + 1));
  }
  const rows: Record<number, number> = {};
  const nodes: Node[] = stages.map((s) => {
    const col = Math.min(depth[s.id] ?? 0, stages.length);
    const row = rows[col] ?? 0;
    rows[col] = row + 1;
    const state = s.state && stateLabel ? ` · ${stateLabel(s.state)}` : "";
    return { id: s.id, position: { x: col * 220, y: row * 90 }, className: `stage-node stage-${s.state ?? "draft"}`,
      data: { label: `${s.name}${state}${s.approval ? " · approval" : ""}` }, connectable: false };
  });
  const edges: Edge[] = stages.flatMap((s) => s.needs.filter((n) => ids.has(n)).map((n) => ({ id: `${n}->${s.id}`, source: n, target: s.id })));
  return <figure className="stage-graph">
    <div className="stage-canvas">
      <ReactFlow nodes={nodes} edges={edges} fitView nodesDraggable={false} nodesConnectable={false} nodesFocusable={false}
        edgesFocusable={false} elementsSelectable={false} zoomOnScroll={false} preventScrolling={false} panOnDrag={!touch} proOptions={{ hideAttribution: true }} fitViewOptions={{ maxZoom: 1 }} />
    </div>
    <figcaption className="muted">{caption}</figcaption>
  </figure>;
}
