import { describe, expect, it } from "vitest";
import { labelOptions, mergeLabels, pickedOptions, valuesOf } from "./labels.tsx";

const workspace = { id: "w", name: "Regression" }, own = { id: "p", name: "regression", projectId: "atl" }, other = { id: "q", name: "regression", projectId: "mkt" };
const docs = { id: "d", name: "docs" };

describe("labels of one name (P05-002, P25-009)", () => {
  it("groups by scope and names it where two are alike", () => {
    expect(labelOptions([workspace, docs, own])).toEqual([
      { id: "p", name: "regression", label: "regression (this project)", group: "This project" },
      { id: "w", name: "Regression", label: "Regression (workspace)", group: "Workspace" },
      { id: "d", name: "docs", label: "docs", group: "Workspace" },
    ]);
    expect(labelOptions(undefined)).toEqual([]);
  });
  it("merges them in filters", () => {
    const options = mergeLabels([workspace, own, docs, workspace, other]);
    expect(options).toEqual([{ id: "d", label: "docs", ids: ["d"] }, { id: "w", label: "Regression", ids: ["w", "p", "q"] }]);
    expect(pickedOptions(options, ["q", "p", "gone"])).toEqual(["w", "gone"]);
    // Picking it matches all of them; an older filter that names one keeps matching one while something else changes.
    expect(valuesOf(options, ["w"], [])).toEqual(["w", "p", "q"]);
    expect(valuesOf(options, ["w", "d"], ["p"])).toEqual(["p", "d"]);
    expect(valuesOf(options, ["d"], ["p", "w"])).toEqual(["d"]);
  });
  it("shows a filter naming the reader as Me, and keeps the name in it", () => {
    const options = [{ id: "me", ids: ["me", "u1"], picks: ["me"] }, { id: "u2" }];
    expect(pickedOptions(options, ["u1"])).toEqual(["me"]);
    expect(valuesOf(options, ["me", "u2"], ["u1"])).toEqual(["u1", "u2"]);
    expect(valuesOf(options, ["me"], [])).toEqual(["me"]);
  });
});
