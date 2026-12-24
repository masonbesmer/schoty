import { describe, expect, it } from "vitest";
import { openingView, readable, reveal, room } from "./graphView.ts";

const canvas = { width: 500, height: 392 };
/** A chain of steps, one every 120 pixels. */
const chain = (count: number) => Array.from({ length: count }, (_, i) => ({ x: 0, y: i * 120, width: 150, height: 64 }));
const top = (view: { y: number; zoom: number }, step: { y: number }) => view.y + step.y * view.zoom;

describe("openingView (R07-12)", () => {
  it("shows a short rule whole, at full size and centred beside the zoom buttons", () => {
    const view = openingView(chain(2), canvas);
    expect(view.zoom).toBe(1);
    expect(view.x + 75).toBe((room.left + canvas.width - room.right) / 2);
    expect(view.y + 92).toBe(196);
  });

  it("never draws a long rule smaller than its text can be read, and starts at the trigger", () => {
    const steps = chain(8);
    const view = openingView(steps, canvas, steps[0]);
    expect(view.zoom).toBe(readable);
    expect(view.y).toBe(room.top);
  });

  it("goes on to the selected step of a long rule", () => {
    const steps = chain(8), last = { x: 0, y: 840, width: 150, height: 64 };
    const view = openingView(steps, canvas, last);
    expect(top(view, last) + 64 * readable).toBeCloseTo(canvas.height - room.bottom);
  });

  it("starts a rule wider than the canvas at its start edge", () => {
    const view = openingView([{ x: -220, y: 0, width: 150, height: 64 }, { x: 440, y: 0, width: 150, height: 64 }], canvas);
    expect(view.x + -220 * view.zoom).toBeCloseTo(room.left);
  });
});

describe("reveal", () => {
  const view = { x: 72, y: 16, zoom: 1 };
  it("leaves the view alone while the step shows", () => { expect(reveal(view, canvas, { x: 0, y: 120, width: 150, height: 64 })).toBe(view); });
  it("moves just far enough otherwise, both ways", () => {
    expect(reveal(view, canvas, { x: 0, y: 600, width: 150, height: 64 })).toEqual({ ...view, y: canvas.height - room.bottom - 664 });
    expect(reveal({ ...view, y: -300 }, canvas, { x: 0, y: 120, width: 150, height: 64 })).toEqual({ ...view, y: room.top - 120 });
  });
});
