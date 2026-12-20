import { describe, expect, it } from "vitest";
import { personName } from "./issues.ts";

describe("personName (A12-2, ADR 0143)", () => {
  it("marks a disabled account inactive and leaves an active one as it is", () => {
    expect(personName({ displayName: "Gus Lindqvist", active: true })).toBe("Gus Lindqvist");
    expect(personName({ displayName: "Hana Sato", active: false })).toBe("Hana Sato (inactive)");
  });
});
