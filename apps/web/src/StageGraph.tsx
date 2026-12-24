import { MarkerType, Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { TableScroll } from "./Table.tsx";

export type GraphStage = { id: string; name: string; needs: string[]; approval: boolean; state?: string | undefined };

// The grid a stage sits on: its own size, the step to the next one, and the space around them all.
const box = { width: 160, height: 56 }, step = { x: 216, y: 76 }, edge = 12;

/**
 * Read-only stage graph (ADR 0046): columns by distance along `needs`. The canvas is as large as its stages at full size and
 * scrolls where the page is narrower, so no stage is cut off and nothing has to be fitted (P23-004). Pointer
 * and keyboard users get the same content from the list callers render next to it.
 */
export function StageGraph({ stages, caption, stateLabel }: { stages: GraphStage[]; caption: string; stateLabel?: (state: string) => string }) {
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
    return { id: s.id, position: { x: edge + col * step.x, y: edge + row * step.y }, ...box, sourcePosition: Position.Right, targetPosition: Position.Left, className: `stage-node stage-${s.state ?? "draft"}`,
      data: { label: `${s.name}${state}${s.approval ? " · approval" : ""}` }, connectable: false };
  });
  const edges: Edge[] = stages.flatMap((s) => s.needs.filter((n) => ids.has(n)).map((n) => ({ id: `${n}->${s.id}`, source: n, target: s.id, markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 } })));
  const columns = Object.keys(rows).length, tallest = Math.max(1, ...Object.values(rows));
  return <figure className="stage-graph">
    <TableScroll label="Stage graph"><div className="stage-canvas" style={{ inlineSize: 2 * edge + box.width + (columns - 1) * step.x, blockSize: 2 * edge + box.height + (tallest - 1) * step.y }}>
      <ReactFlow nodes={nodes} edges={edges} nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
        elementsSelectable={false} panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} preventScrolling={false}
        // No colour of its own on an arrowhead, so it takes the line's (styles.css .react-flow).
        defaultMarkerColor={null} proOptions={{ hideAttribution: true }} />
    </div></TableScroll>
    <figcaption className="muted">{caption}</figcaption>
  </figure>;
}
