import { describe, expect, it } from "vitest";
import { inUse, oldTokens, presetOf, tokenPresets } from "./tokenState.ts";

describe("what a token is for (Laws of UX: Hick's law, choice overload)", () => {
  it("names the purpose a set of scopes is exactly, in any order", () => {
    expect(presetOf(["issues:read"])).toBe("read");
    expect(presetOf(["issues:write", "issues:read"])).toBe("write");
    expect(presetOf(["issues:read", "issues:write", "mcp"])).toBe("mcp");
    expect(presetOf(["agent"])).toBe("agent");
  });
  it("calls anything else custom", () => {
    expect(presetOf([])).toBe("custom");
    expect(presetOf(["issues:read", "agent"])).toBe("custom");
    expect(presetOf(["issues:read", "issues:write", "settings"])).toBe("custom");
  });
  it("starts from the safe read-only purpose", () => {
    expect(tokenPresets[0]?.scopes).toEqual(["issues:read"]);
  });
});

const now = new Date("2026-12-24T12:00:00Z");
const live = { expiresAt: "2027-01-01T00:00:00Z" };
const expired = { expiresAt: "2026-12-24T12:00:00Z" };
const revoked = { ...live, revokedAt: "2026-12-20T00:00:00Z" };

describe("API tokens that no longer work (R08-13)", () => {
  it("counts a token as in use until it is revoked or its time is up", () => {
    expect([live, {}, expired, revoked].map((token) => inUse(token, now))).toEqual([true, true, false, false]);
  });
  it("says how the old ones ended", () => {
    expect(oldTokens([live, {}], now).count).toBe(0);
    expect(oldTokens([live, revoked, revoked], now)).toEqual({ count: 2, what: "revoked" });
    expect(oldTokens([expired], now)).toEqual({ count: 1, what: "expired" });
    expect(oldTokens([expired, revoked], now)).toEqual({ count: 2, what: "revoked and expired" });
  });
});
