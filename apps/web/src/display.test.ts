import { describe, expect, it } from "vitest";
import { cardFieldsOf, columnsParam, defaultColumns, groupParam, parseColumns, parseGroup, parseSort } from "./display.ts";

describe("list display in the URL", () => {
  it("round-trips groupings, including a custom field", () => {
    for (const grouping of ["status", "assignee", "priority", "label"] as const) expect(parseGroup(groupParam(grouping))).toEqual({ grouping });
    expect(parseGroup(groupParam("field", "f1"))).toEqual({ grouping: "field", fieldId: "f1" });
    expect(groupParam("none")).toBeUndefined();
    expect(groupParam("field", "")).toBeFalsy();
  });

  it("reads unknown groupings as none", () => {
    for (const value of [undefined, "", "project", "field:", "bogus"]) expect(parseGroup(value)).toEqual({ grouping: "none" });
  });

  it("keeps known columns in order and drops the rest", () => {
    expect(parseColumns("title,updated-at,bogus,title")).toEqual(["title", "updated-at"]);
    expect(parseColumns(undefined)).toEqual(defaultColumns);
    expect(parseColumns("bogus")).toEqual(defaultColumns);
    expect(columnsParam(defaultColumns)).toBeUndefined();
    expect(columnsParam([])).toBeUndefined();
    expect(columnsParam(["key", "labels"])).toBe("key,labels");
  });

  it("accepts only known sorts", () => {
    expect(parseSort("priority")).toBe("priority");
    expect(parseSort("constructor")).toBeUndefined();
    expect(parseSort(undefined)).toBeUndefined();
  });
});

describe("cardFieldsOf", () => {
  it("shows every field when the view stores none, and nothing when it stores an empty list", () => {
    expect(cardFieldsOf({})).toEqual(["type", "status", "priority", "assignees", "labels", "milestone", "dates", "children", "blocked"]);
    expect(cardFieldsOf({ cardFields: [] })).toEqual([]);
  });
  it("drops fields this client does not know", () => {
    expect(cardFieldsOf({ cardFields: ["labels", "later" as never, "blocked"] })).toEqual(["labels", "blocked"]);
  });
});

describe("custom fields in the URL (QA A17-4)", () => {
  const id = "3db91f66-ebb0-43e0-b54a-af8bd80109e4";
  it("reads field sorts in both directions", async () => {
    const { parseFieldSort } = await import("./display.ts");
    expect(parseFieldSort(`field:${id}`)).toEqual({ field: "custom-field", fieldId: id, direction: "asc" });
    expect(parseFieldSort(`field:${id}:desc`)).toEqual({ field: "custom-field", fieldId: id, direction: "desc" });
    expect(parseFieldSort("due")).toBeUndefined();
    expect(parseSort(`field:${id}`)).toBeUndefined();
  });
  it("keeps field columns after the built-in ones", async () => {
    const { parseFieldColumns } = await import("./display.ts");
    expect(columnsParam(defaultColumns, defaultColumns, [id])).toBe(`field:${id}`);
    expect(columnsParam(["key", "labels"], defaultColumns, [id])).toBe(`key,labels,field:${id}`);
    expect(parseColumns(`field:${id}`)).toEqual(defaultColumns);
    expect(parseFieldColumns(`key,field:${id},field:bogus,field:${id}`)).toEqual([id]);
  });
});
