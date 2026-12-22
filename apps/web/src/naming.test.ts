import { describe, expect, it } from "vitest";
import { counted, slugify, slugPattern, suggestKey, issueCount } from "./naming.ts";

describe("slugify", () => {
  it("drops accents instead of splitting words at them (A03-11)", () => {
    expect(slugify("Ünïcödé Team")).toBe("unicode-team");
    expect(slugify("Crème Brûlée")).toBe("creme-brulee");
    expect(slugify("Straße Øst Łódź")).toBe("strasse-ost-lodz");
  });

  it("keeps ASCII names as before", () => {
    expect(slugify("Latte Lab")).toBe("latte-lab");
    expect(slugify("  --Home Lab!-- ")).toBe("home-lab");
  });

  it("is empty for names without Latin letters or digits", () => {
    expect(slugify("Проект")).toBe("");
    expect(slugify("日本語")).toBe("");
  });

  it("suggests slugs the slug rule accepts", () => {
    const rule = new RegExp(`^${slugPattern}$`, "u");
    for (const name of ["Latte Lab", "Ünïcödé Team", "x".repeat(100)]) expect(slugify(name)).toMatch(rule);
  });
});

describe("suggestKey", () => {
  it("takes initials of several words, or three letters of one (A17-14)", () => {
    expect(suggestKey("Schoty")).toBe("SCH");
    expect(suggestKey("Open Platform")).toBe("OP");
    expect(suggestKey("Mobile app for field teams")).toBe("MAFF");
    expect(suggestKey("Équipe données")).toBe("ED");
  });

  it("starts with a letter and needs two characters", () => {
    expect(suggestKey("2026 roadmap")).toBe("ROA");
    expect(suggestKey("Q")).toBe("");
    expect(suggestKey("Проект")).toBe("");
  });
});

describe("issue counts (A01-10)", () => {
  it("uses the singular for one issue", () => {
    expect(issueCount(0)).toBe("0 issues");
    expect(issueCount(1)).toBe("1 issue");
    expect(issueCount(125)).toBe("125 issues");
    expect([0, 1, 2].map((count) => counted(count, "person", "people"))).toEqual(["0 people", "1 person", "2 people"]);
  });
});
