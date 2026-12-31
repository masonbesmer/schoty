import { describe, expect, it } from "vitest";
import { secretGroups, withArticle } from "./common.tsx";

describe("secretGroups", () => {
  it("keeps the kind prefix whole and groups the rest by four, an underscore in the random part included", () => {
    expect(secretGroups("schoty_pat_aaaabbbbcccc_dd1")).toEqual({ prefix: "schoty_pat_", groups: ["aaaa", "bbbb", "cccc", "_dd1"] });
    expect(secretGroups("schoty_pat_abcdefgh1234_xyZ").groups.join("")).toBe("abcdefgh1234_xyZ");
  });
  it("groups a secret without a prefix from its start", () => {
    expect(secretGroups("AAAABBBBCCCCDDDD")).toEqual({ prefix: "", groups: ["AAAA", "BBBB", "CCCC", "DDDD"] });
  });
});

describe("withArticle", () => {
  it("puts a or an before a role (A03-17)", () => {
    expect(withArticle("admin")).toBe("an Admin");
    expect(withArticle("owner")).toBe("an Owner");
    expect(withArticle("member")).toBe("a Member");
    expect(withArticle("guest-commenter")).toBe("a Guest commenter");
    expect(withArticle("viewer")).toBe("a Viewer");
  });
});
