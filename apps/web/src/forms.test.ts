import { describe, expect, it } from "vitest";
import { APIError } from "./api.ts";
import { failureOf, fieldError, totpCode } from "./forms.tsx";

describe("totpCode", () => {
  it("drops the spaces authenticator apps show (A02-1)", () => {
    expect(totpCode(" 123 456\t")).toBe("123456");
    expect(totpCode("123456")).toBe("123456");
  });
});

describe("failureOf", () => {
  const refused = new APIError(new Response(null, { status: 422 }), { type: "about:blank", title: "Invalid input.", status: 422, requestId: "r", code: "validation_failed",
    fieldErrors: [{ field: "branchTemplate", code: "invalid", message: "Use {key}." }] });
  it("names the fields the server refused, also through an error that says it in the form's words", () => {
    expect(failureOf(refused, "f")).toEqual({ text: "Branch template: Use {key}.", fields: ["branchTemplate"], code: "validation_failed", form: "f" });
    expect(failureOf(new Error("The template needs {key}.", { cause: refused }))).toMatchObject({ text: "The template needs {key}.", fields: ["branchTemplate"] });
  });
  it("keeps the field of a check made in the browser, and has none for a plain error", () => {
    expect(failureOf(fieldError("The new passwords don’t match.", "confirm"))).toMatchObject({ text: "The new passwords don’t match.", fields: ["confirm"] });
    expect(failureOf(new Error("No."))).toEqual({ text: "No.", fields: [], code: undefined, form: undefined });
  });
});
