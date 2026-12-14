import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeNext } from "./api.ts";

describe("safeNext", () => {
  beforeEach(() => { vi.stubGlobal("location", new URL("https://schoty.example/login")); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps in-app pages a sign-in may return to, /admin and /invite included (A01-5, A03-2)", () => {
    expect(safeNext("/admin")).toBe("/admin");
    expect(safeNext("/invite?workspace=0b6c")).toBe("/invite?workspace=0b6c");
    expect(safeNext("/account?next=%2F")).toBe("/account?next=%2F");
    expect(safeNext("/?workspace=w&page=labels")).toBe("/?workspace=w&page=labels");
  });

  it("refuses other pages and every open-redirect form", () => {
    for (const value of [null, "", "/seed", "/admin/../x", "//evil.example", "/\\evil.example", "https://evil.example/admin",
      "javascript:alert(1)", "/admin#x", "/ admin", "/admin\t"]) {
      expect(safeNext(value)).toBe("/");
    }
  });
});
