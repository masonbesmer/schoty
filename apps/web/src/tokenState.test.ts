import { describe, expect, it } from "vitest";
import { inUse, oldTokens } from "./tokenState.ts";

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
