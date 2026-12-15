import { describe, expect, it } from "vitest";
import { plainClick } from "./route.ts";

const click = (over: Partial<Parameters<typeof plainClick>[0]> = {}) =>
  ({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...over });

describe("in-app links (A04-2)", () => {
  it("takes over only a plain left click", () => {
    expect(plainClick(click())).toBe(true);
    expect(plainClick(click({ ctrlKey: true }))).toBe(false);
    expect(plainClick(click({ metaKey: true }))).toBe(false);
    expect(plainClick(click({ shiftKey: true }))).toBe(false);
    expect(plainClick(click({ altKey: true }))).toBe(false);
    expect(plainClick(click({ button: 1 }))).toBe(false);
    expect(plainClick(click({ defaultPrevented: true }))).toBe(false);
  });
});
