import { expect, test } from "vitest";
import { LOADER_DELAY, waitClock } from "./waitClock.ts";

test("loaders that take over from each other count one delay from the start of the wait", () => {
  const clock = waitClock();
  expect(clock.begin(1000)).toBe(LOADER_DELAY);
  // The next stage replaces the first within one frame, then a third overlaps it.
  clock.end();
  expect(clock.begin(1100)).toBe(LOADER_DELAY - 100);
  clock.frame();
  expect(clock.begin(1400)).toBe(LOADER_DELAY - 400);
  clock.end();
  clock.frame();
  expect(clock.begin(1500)).toBe(LOADER_DELAY - 500);
});

test("a loader after a frame without one starts a new wait", () => {
  const clock = waitClock();
  clock.begin(1000);
  clock.end();
  clock.frame();
  expect(clock.begin(1050)).toBe(LOADER_DELAY);
});

test("the first paint's loader has started the wait", () => {
  const clock = waitClock(200);
  expect(clock.begin(500)).toBe(LOADER_DELAY - 300);
});
