import { describe, expect, it } from "vitest";
import { totpCode } from "./forms.tsx";

describe("totpCode", () => {
  it("drops the spaces authenticator apps show (A02-1)", () => {
    expect(totpCode(" 123 456\t")).toBe("123456");
    expect(totpCode("123456")).toBe("123456");
  });
});
