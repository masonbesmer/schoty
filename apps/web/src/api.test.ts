import type { Problem } from "@schoty/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError, isRefusal, message, safeNext, keepaliveFits } from "./api.ts";

const refused = (fieldErrors: Problem["fieldErrors"], title = "Check the issue fields.") =>
  new APIError(new Response(null, { status: 422 }), { type: "about:blank", title, status: 422, code: "validation_failed", requestId: "r", ...(fieldErrors && { fieldErrors }) });

describe("APIError", () => {
  it("shows the server's problem title, such as the 503 for an unreachable database", () => {
    const title = "Schoty is temporarily unavailable. Try again in a moment.";
    const error = new APIError(new Response(null, { status: 503 }), { type: "about:blank", title, status: 503, code: "service_unavailable", requestId: "r" });
    expect(error.message).toBe(title);
    expect(error.code).toBe("service_unavailable");
  });
  it("calls a 503 without a problem body temporary, not a failed request", () => {
    expect(new APIError(new Response(null, { status: 503 })).message).toBe("Schoty is temporarily unavailable. Try again in a moment.");
    expect(new APIError(new Response(null, { status: 502 })).message).toBe("The server could not complete the request.");
  });
});

describe("refusals name the field (A04-4)", () => {
  it("says which field and why, by code", () => {
    expect(message(refused([{ field: "dueDate", code: "before_start_date" }]))).toBe("Due date is before the start date.");
    expect(message(refused([{ field: "parentId", code: "parent_project_mismatch" }]))).toBe("Parent must be an issue in the same project.");
    expect(message(refused([{ field: "issueId", code: "self_relation" }]))).toBe("Issue cannot be the issue itself.");
    expect(message(refused([{ field: "targetDate", code: "before_start_date" }, { field: "timeZone", code: "invalid_time_zone" }])))
      .toBe("Target date is before the start date. Time zone is not a known time zone (use a name such as Europe/Berlin).");
  });
  it("uses the server's own words, and names unknown codes", () => {
    expect(message(refused([{ field: "agentProfileId", code: "x", message: "Pick a profile" }]))).toBe("Agent profile: Pick a profile.");
    expect(message(refused([{ field: "expiresAt", code: "brand_new" }]))).toBe("Expiry date was refused (brand_new).");
    expect(message(refused([{ field: "customFields.01a27b68-e71c-7503-af40-709bca66c75b", code: "not_applicable" }])))
      .toBe("A custom field is not used on this issue’s type or is inactive.");
  });
  it("falls back to the detail or title without field errors", () => {
    expect(message(refused(undefined, "Malformed request."))).toBe("Malformed request.");
  });
});

describe("isRefusal (R03c-9)", () => {
  it("is true only for what the server refuses as invalid", () => {
    expect(isRefusal(new APIError(new Response(null, { status: 422 })))).toBe(true);
    expect(isRefusal(new APIError(new Response(null, { status: 503 })))).toBe(false);
    expect(isRefusal(new APIError(new Response(null, { status: 412 })))).toBe(false);
    expect(isRefusal(new TypeError("Failed to fetch"))).toBe(false);
  });
});

describe("safeNext", () => {
  beforeEach(() => { vi.stubGlobal("location", new URL("https://schoty.example/login")); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps in-app pages a sign-in may return to, /admin and /invite included (A01-5, A03-2)", () => {
    expect(safeNext("/admin")).toBe("/admin");
    expect(safeNext("/seed")).toBe("/seed");
    expect(safeNext("/invite?workspace=0b6c")).toBe("/invite?workspace=0b6c");
    expect(safeNext("/account?next=%2F")).toBe("/account?next=%2F");
    expect(safeNext("/?workspace=w&page=labels")).toBe("/?workspace=w&page=labels");
  });

  it("refuses other pages and every open-redirect form", () => {
    for (const value of [null, "", "/p/token", "/admin/../x", "//evil.example", "/\\evil.example", "https://evil.example/admin",
      "javascript:alert(1)", "/admin#x", "/ admin", "/admin\t"]) {
      expect(safeNext(value)).toBe("/");
    }
  });
});

describe("keepaliveFits", () => {
  it("counts bytes, as the browser's limit does", () => {
    expect(keepaliveFits({ text: "x".repeat(50_000) })).toBe(true);
    expect(keepaliveFits({ text: "x".repeat(66_000) })).toBe(false);
    expect(keepaliveFits({ text: "漢".repeat(30_000) })).toBe(false);
  });
});
