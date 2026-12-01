import type { KeyboardEvent, PointerEvent } from "react";

/**
 * A focusable splitter between two panes. Drag it, or focus it and use the arrow
 * keys (Shift for larger steps), Home and End. `edge` says which side the
 * resized pane is on, so dragging toward it shrinks the pane.
 */
export function Resizer({ label, value, min, max, edge, onChange }: {
  label: string; value: number; min: number; max: number; edge: "start" | "end"; onChange: (value: number) => void;
}) {
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));
  const sign = edge === "start" ? 1 : -1;
  function drag(event: PointerEvent<HTMLDivElement>) {
    const startX = event.clientX;
    const start = value;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (e: globalThis.PointerEvent) => { onChange(clamp(start + sign * (e.clientX - startX))); };
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 64 : 16;
    const next = { ArrowRight: value + sign * step, ArrowLeft: value - sign * step, Home: min, End: max }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onChange(clamp(next));
  }
  return <div role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0} className="resizer"
    aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} onPointerDown={drag} onKeyDown={keys} />;
}
