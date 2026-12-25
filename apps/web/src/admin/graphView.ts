export type Box = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };
type View = { x: number; y: number; zoom: number };

/** The room left around a rule's steps, in pixels of the canvas: at the start stand the zoom buttons. */
export const room = { top: 16, right: 16, bottom: 16, left: 72 };

/** The smallest zoom a rule opens at: a step's 13px text is then drawn at 11px, the app's smallest (R07-12). */
export const readable = 0.85;

/** Moves a stretch of the canvas (from `at`, `size` long) into view between `lead` and `end`; its start wins when it is longer. */
const into = (at: number, size: number, lead: number, end: number) => Math.max(lead - at, Math.min(0, end - (at + size)));

/** Where one axis of the drawing starts: centred when it fits, else from its start, moved on until the step is in view. */
function along(from: number, size: number, lead: number, end: number, zoom: number, step: { from: number; size: number } | undefined) {
  const spare = end - lead - size * zoom;
  let at = lead + Math.max(0, spare / 2);
  if (spare < 0 && step) at += into(at + (step.from - from) * zoom, step.size * zoom, lead, end);
  return at - from * zoom;
}

/**
 * How a rule is shown when it opens and after a step was added or removed: whole and centred where that leaves its text
 * readable, else at the smallest readable zoom from its trigger, or as far on as the selected step needs. The rest is
 * panned to; the button for the whole graph still zooms out. `top` is the room above the steps where a hint stands there.
 */
export function openingView(steps: Box[], canvas: Size, selected?: Box, top = room.top): View {
  const x = Math.min(...steps.map((s) => s.x)), y = Math.min(...steps.map((s) => s.y));
  const width = Math.max(...steps.map((s) => s.x + s.width)) - x, height = Math.max(...steps.map((s) => s.y + s.height)) - y;
  const end = { x: canvas.width - room.right, y: canvas.height - room.bottom };
  const zoom = Math.min(1, Math.max(readable, Math.min((end.x - room.left) / width, (end.y - top) / height)));
  return {
    x: along(x, width, room.left, end.x, zoom, selected && { from: selected.x, size: selected.width }),
    y: along(y, height, top, end.y, zoom, selected && { from: selected.y, size: selected.height }), zoom,
  };
}

/** The view moved just as far as it takes to show the whole step; the same view when it shows already. */
export function reveal(view: View, canvas: Size, step: Box): View {
  const dx = into(view.x + step.x * view.zoom, step.width * view.zoom, room.left, canvas.width - room.right);
  const dy = into(view.y + step.y * view.zoom, step.height * view.zoom, room.top, canvas.height - room.bottom);
  return dx === 0 && dy === 0 ? view : { ...view, x: view.x + dx, y: view.y + dy };
}
