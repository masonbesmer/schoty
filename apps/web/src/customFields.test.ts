import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { APIError } from "./api.ts";
import { namedFields, refusedValues } from "./CustomFields.tsx";
import type { ProjectIssueType } from "./issues.ts";

const points = { id: "p", definition: { name: "Story points", kind: "integer", active: true, minimum: "0", maximum: "100" } } as components["schemas"]["FieldDefinition"];
const target = { id: "t", definition: { name: "Target", kind: "date", active: true, minimum: "2027-01-01" } } as components["schemas"]["FieldDefinition"];
const config = { definitions: [points, target] } as unknown as ProjectIssueType;

describe("custom field values a field does not take (P11-009)", () => {
  it("names the field and its limits before anything is sent", () => {
    expect(refusedValues(config, { p: { integer: 150 }, t: { date: "2027-02-01" } })).toEqual([{ id: "p", text: "Story points takes a whole number from 0 to 100." }]);
    expect(refusedValues(config, { t: { date: "2026-12-31" } }).map((item) => item.id)).toEqual(["t"]);
    expect(refusedValues(config, { p: { integer: 0 }, t: null })).toEqual([]);
  });

  it("puts the names in the server's refusal", () => {
    const problem = { type: "about:blank", title: "Check the issue fields.", status: 422, code: "invalid_issue", requestId: "r", fieldErrors: [{ field: "customFields.p", code: "invalid_value" }, { field: "dueDate", code: "before_start_date" }] };
    const named = namedFields(new APIError(new Response(null, { status: 422 }), problem), config.definitions) as Error;
    expect(named.message).toBe("Story points takes a whole number from 0 to 100. Due date is before the start date.");
    const other = new Error("x");
    expect(namedFields(other, config.definitions)).toBe(other);
  });
});
