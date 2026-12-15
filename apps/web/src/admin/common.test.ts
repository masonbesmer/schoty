import { describe, expect, it } from "vitest";
import { withArticle } from "./common.tsx";

describe("withArticle", () => {
  it("puts a or an before a role (A03-17)", () => {
    expect(withArticle("admin")).toBe("an Admin");
    expect(withArticle("owner")).toBe("an Owner");
    expect(withArticle("member")).toBe("a Member");
    expect(withArticle("guest-commenter")).toBe("a Guest commenter");
    expect(withArticle("viewer")).toBe("a Viewer");
  });
});
