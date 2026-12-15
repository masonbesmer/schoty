import { describe, expect, it } from "vitest";
import { APIError } from "./api.ts";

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
