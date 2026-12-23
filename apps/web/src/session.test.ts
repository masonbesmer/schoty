import { describe, expect, it } from "vitest";
import { endsSession } from "./session.ts";

describe("endsSession (A01-1)", () => {
  it("ends the tab's session on a data request refused as unauthenticated", () => {
    expect(endsSession("/api/v4/workspaces/w/issues", 401, "unauthenticated")).toBe(true);
    expect(endsSession("/api/v4/me", 401, "unauthenticated")).toBe(true);
  });
  it("leaves sign-in refusals, a pending second factor and other errors alone", () => {
    expect(endsSession("/api/v4/auth/login", 401, "unauthenticated")).toBe(false);
    expect(endsSession("/api/v4/auth/reauthenticate", 401, "unauthenticated")).toBe(false);
    expect(endsSession("/api/v4/me", 401, "mfa_required")).toBe(false);
    expect(endsSession("/api/v4/workspaces/w", 403, "forbidden")).toBe(false);
  });
});
