import { describe, expect, it } from "vitest";
import { publicSource, publicTitle } from "./Public.tsx";

describe("publicSource", () => {
  it("maps public pages to the public API only", () => {
    const token = "h8g02zTL2zSoqeddfid8e7orCyf1Cr7Aw_x7r0rVTLs";
    expect(publicSource(`/p/${token}`)).toBe(`/api/v4/public/boards/${token}`);
    expect(publicSource("/p/s/team-roadmap")).toBe("/api/v4/public/boards/s/team-roadmap");
  });
  it("refuses anything that could leave the public routes", () => {
    for (const path of ["/p/", "/p/s/", "/p/s/AB", "/p/s/ab", "/p/a/b", "/p/..%2Fme", "/p/s/../../me", "/p/x?y", `/p/${"a".repeat(101)}`]) {
      expect(publicSource(path), path).toBeUndefined();
    }
  });
});

describe("publicTitle", () => {
  it("names the board, or what came of the link", () => {
    expect(publicTitle({ kind: "ok", board: { name: "Roadmap" } })).toBe("Roadmap · Schoty");
    expect(publicTitle({ kind: "not-found" })).toBe("Board not found · Schoty");
    expect(publicTitle({ kind: "error" })).toBe("Public board · Schoty");
  });
});
