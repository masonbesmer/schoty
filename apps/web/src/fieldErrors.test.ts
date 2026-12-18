import { describe, expect, it } from "vitest";
import { APIError, message } from "./api.ts";
import { decimalProblem, withFieldErrors } from "./fieldErrors.ts";

const refused = (fieldErrors: { field: string; code: string }[]) =>
  new APIError(new Response(null, { status: 422 }), { type: "about:blank", title: "Unprocessable", status: 422, code: "validation_failed", detail: "Check the issue fields.", requestId: "test", fieldErrors });

describe("withFieldErrors (A08-5)", () => {
  it("names the field in the form's words instead of the generic detail", () => {
    const error = withFieldErrors(refused([{ field: "targetDate", code: "before_start_date" }]), { targetDate: "Target date" }, { before_start_date: "is before the start date" });
    expect(message(error)).toBe("Target date is before the start date.");
  });
  it("keeps other errors as they are", () => {
    const plain = refused([]);
    expect(withFieldErrors(plain, {}, {})).toBe(plain);
    const other = new TypeError("network");
    expect(withFieldErrors(other, {}, {})).toBe(other);
  });
});

describe("decimalProblem (A07-8)", () => {
  it("names the field and the limit", () => {
    expect(decimalProblem("Story points", "500", "0", "100")).toBe("Story points is at most 100.");
    expect(decimalProblem("Story points", "1.1234567890123456789")).toBe("Story points takes a number with at most 12 decimal places.");
    expect(decimalProblem("Story points", "-1", "0")).toBe("Story points is at least 0.");
    expect(decimalProblem("Story points", "2.5", "0", "100")).toBe("");
  });
});
