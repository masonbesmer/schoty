import { describe, expect, it } from "vitest";
import { toastTime } from "./announce.tsx";

describe("how long a confirmation toast stays", () => {
  it("is five seconds for a short text", () => {
    expect(toastTime("Copied ATL-12.")).toBe(5000);
    expect(toastTime("")).toBe(5000);
  });
  it("grows with the text, 60ms a character, once that is longer", () => {
    expect(toastTime("x".repeat(83))).toBe(5000);
    expect(toastTime("x".repeat(84))).toBe(5040);
    expect(toastTime("x".repeat(200))).toBe(12000);
  });
});
