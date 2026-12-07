import { describe, expect, it } from "vitest";
import { columnsParam, defaultColumns, groupParam, parseColumns, parseGroup, parseSort } from "./display.ts";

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
