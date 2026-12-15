import type { Problem } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { APIError, message } from "./api.ts";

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
  });
  it("falls back to the detail or title without field errors", () => {
    expect(message(refused(undefined, "Malformed request."))).toBe("Malformed request.");
  });
});
