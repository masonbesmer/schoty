import { describe, expect, it } from "vitest";
import { groupIssues, groupableFields, lowerFirst, type FieldDefinition, type Names } from "./grouping.ts";
import type { Issue, ProjectIssueType } from "./issues.ts";

const names: Names = { status: (i) => i.status, project: (id) => id, person: (id) => `P-${id}`, label: (id) => `L-${id}` };
const issue = (id: string, customFields: Issue["customFields"] = [], extra: Partial<Issue> = {}): Issue => ({
  id, projectId: "p1", key: id, number: 1, title: id, type: "task", status: "todo", priority: "none", dueDate: null, createdAt: "", updatedAt: "",
  version: 1, description: { type: "doc", schemaVersion: 1, content: [] }, assigneeIds: [], labelIds: [], customFields, ...extra,
});
const def = (id: string, kind: FieldDefinition["definition"]["kind"], active = true, options: { id: string; name: string }[] = []): FieldDefinition =>
  ({ id, version: 1, definition: { name: `Field ${id}`, kind, active, options: options.map((o) => ({ ...o, active: true })) } });
const size = def("size", "single-select", true, [{ id: "s", name: "Small" }, { id: "l", name: "Large" }]);
const tags = def("tags", "multi-select", true, [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }]);

describe("groupIssues by custom field", () => {
  it("groups a single-select in option order with the empty bucket, named after the field, last", () => {
    const groups = groupIssues([issue("1", [{ fieldId: "size", value: { ids: ["l"] } }]), issue("2", [{ fieldId: "size", value: { ids: ["s"] } }]), issue("3")], "field", names, size);
    expect(groups.map((g) => [g.label, g.issues.map((i) => i.id)])).toEqual([["Small", ["2"]], ["Large", ["1"]], ["No field size", ["3"]]]);
  });

  it("lists an issue under each value of a multi-valued field", () => {
    const groups = groupIssues([issue("1", [{ fieldId: "tags", value: { ids: ["a", "b"] } }]), issue("2", [{ fieldId: "tags", value: { ids: [] } }])], "field", names, tags);
    expect(groups.map((g) => [g.label, g.issues.map((i) => i.id)])).toEqual([["Alpha", ["1"]], ["Beta", ["1"]], ["No field tags", ["2"]]]);
  });

  it("names people and booleans", () => {
    const people = groupIssues([issue("1", [{ fieldId: "u", value: { ids: ["x", "y"] } }])], "field", names, def("u", "multi-user"));
    expect(people.map((g) => g.label)).toEqual(["P-x", "P-y"]);
    const flags = groupIssues([issue("1", [{ fieldId: "f", value: { boolean: false } }]), issue("2", [{ fieldId: "f", value: { boolean: true } }]), issue("3")], "field", names, def("f", "boolean"));
    expect(flags.map((g) => g.label)).toEqual(["Yes", "No", "No field f"]);
  });

  it("shows the view ungrouped when the field is not usable", () => {
    for (const field of [undefined, def("t", "short-text")]) {
      const groups = groupIssues([issue("1"), issue("2")], "field", names, field);
      expect(groups).toHaveLength(1);
      expect(groups[0]?.label).toBe("");
    }
  });

  it("keeps the other groupings", () => {
    const groups = groupIssues([issue("1", [], { assigneeIds: ["a"] }), issue("2")], "assignee", names);
    expect(groups.map((g) => g.label)).toEqual(["P-a", "No assignee"]);
  });
});

describe("groupableFields", () => {
  const type = (active: boolean, definitions: FieldDefinition[], bound = definitions.map((d) => d.id)): ProjectIssueType => ({
    active, fields: bound.map((fieldId) => ({ fieldId, required: false })), definitions,
    type: { key: "task", settings: { name: "Task" } } as ProjectIssueType["type"],
  });
  it("keeps active supported fields of active types, once, by name", () => {
    const fields = groupableFields([[type(true, [tags, size, def("t", "short-text"), def("old", "boolean", false)])], [type(true, [size])], [type(false, [def("u", "user")])], undefined]);
    expect(fields.map((f) => f.id)).toEqual(["size", "tags"]);
  });
  it("ignores unbound definitions", () => {
    expect(groupableFields([[type(true, [size], [])]])).toEqual([]);
  });
});

describe("lowerFirst", () => {
  it("lowers a leading capital and keeps an acronym", () => {
    expect(lowerFirst("Story points")).toBe("story points");
    expect(lowerFirst("SLA tier")).toBe("SLA tier");
    expect(lowerFirst("severity")).toBe("severity");
    expect(lowerFirst("")).toBe("");
  });
});
