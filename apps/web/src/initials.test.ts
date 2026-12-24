import { describe, expect, it } from "vitest";
import { initials } from "./initials.ts";

describe("initials", () => {
  it("takes the first letter of the first two words", () => {
    expect(initials("Night City")).toBe("NC");
    expect(initials("ava maria chen")).toBe("AM");
    expect(initials("Atlas")).toBe("A");
    expect(initials("élan 9th")).toBe("É9");
  });

  it("skips marks before a letter, and words of marks only (R08b-2)", () => {
    expect(initials("[R08b] Empty")).toBe("RE");
    expect(initials("“Acme” team")).toBe("AT");
    expect(initials("Research & Design")).toBe("RD");
    expect(initials("🚀 Launch")).toBe("L");
  });

  it("keeps the first character of a name without letters, whole", () => {
    expect(initials("🚀🚀")).toBe("🚀");
    expect(initials("  ")).toBe("");
  });
});
