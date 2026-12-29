import { describe, expect, it } from "vitest";
import { branchName, gitRef } from "./gitRef.ts";

describe("gitRef (Postel's law: what is pasted is read)", () => {
  it("takes a number or a SHA however it is typed", () => {
    expect(gitRef(" #123 ")).toBe("123");
    expect(gitRef("a1b2 c3d")).toBe("a1b2c3d");
    expect(gitRef("A1B2C3D4")).toBe("A1B2C3D4");
  });
  it("reads a pull request or commit address", () => {
    expect(gitRef("https://github.com/acme/widgets/pull/42")).toBe("42");
    expect(gitRef("https://github.com/acme/widgets/pull/42/files")).toBe("42");
    expect(gitRef("https://gitlab.example.com/a/b/-/merge_requests/7")).toBe("7");
    expect(gitRef("https://github.com/acme/widgets/commit/0123abcd")).toBe("0123abcd");
  });
  it("gives nothing for what is neither", () => {
    expect(gitRef("")).toBe("");
    expect(gitRef("abc")).toBe("");
    expect(gitRef("https://example.com/acme")).toBe("");
  });
});

describe("branchName", () => {
  it("turns spaces into hyphens and drops what a Git host refuses", () => {
    expect(branchName("  feature/ATL-12 fix login ")).toBe("feature/ATL-12-fix-login");
    expect(branchName("fix: crash?")).toBe("fix-crash");
  });
});
