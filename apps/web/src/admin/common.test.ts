import { describe, expect, it } from "vitest";
import { secretGroups, withArticle } from "./common.tsx";

describe("secretGroups", () => {
  it("keeps the kind prefix whole and groups the rest by four, an underscore in the random part included", () => {
    expect(secretGroups("schoty_pat_PKh7Jr5LUnTx_eH0")).toEqual({ prefix: "schoty_pat_", groups: ["PKh7", "Jr5L", "UnTx", "_eH0"] });
    expect(secretGroups("schoty_pat_abcdefgh1234_xyZ").groups.join("")).toBe("abcdefgh1234_xyZ");
  });
  it("groups a secret without a prefix from its start", () => {
    expect(secretGroups("JBSWY3DPEHPK3PXP")).toEqual({ prefix: "", groups: ["JBSW", "Y3DP", "EHPK", "3PXP"] });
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
