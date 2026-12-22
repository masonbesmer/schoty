import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { draftProblems, newStatusId } from "./workflowDraft.ts";

describe("newStatusId (A07-5)", () => {
  it("drops leading digits as the server requires and numbers a taken id", () => {
    expect(newStatusId("1 idea", [])).toBe("idea");
    expect(newStatusId("1 idea", ["idea"])).toBe("idea-2");
    expect(newStatusId("2 done", ["done", "done-2"])).toBe("done-3");
    expect(newStatusId("123", [])).toBe("");
  });
});

describe("draftProblems (A07-8)", () => {
  const def = {
    initialStatus: "todo",
    statuses: [{ id: "todo", name: "To do", category: "todo", color: "#000000" }, { id: "done", name: "", category: "done", color: "#000000" }],
    transitions: [{ id: "t", name: "Loop", from: "todo", to: "todo" }],
  } as unknown as components["schemas"]["WorkflowDefinition"];
  it("names the status and transition in the way", () => {
    expect(draftProblems(def)).toEqual(["Status done needs a name.", "Transition “Loop” goes from To do to itself; choose another To status."]);
    const twice = { ...def, statuses: [def.statuses[0], { ...def.statuses[1], name: "to DO " }], transitions: [] } as typeof def;
    expect(draftProblems(twice)).toEqual(["Two statuses are named “to DO”. Give each a name of its own."]); // P18-010
    expect(draftProblems({ ...def, initialStatus: "gone" })).toContain("Choose the status new issues start in.");
  });
});
