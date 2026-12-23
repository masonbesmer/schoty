import { describe, expect, it } from "vitest";
import { changeStage, removeStage } from "./stages.ts";

const stage = (id: string, needs: string[] = [], from: string[] = []) => ({ id, name: id, capability: "coding", needs, timeoutSeconds: 600, approval: false, retries: 0,
  inputs: from.map((source, at) => ({ name: `in${String(at)}`, from: source })), outputs: [] });

describe("the stages of a pipeline draft", () => {
  const stages = [stage("plan"), stage("act", ["plan"], ["plan.out", "issue.title"]), stage("check", ["plan", "act"])];
  it("point at nothing that was removed", () => {
    const left = removeStage(stages, 0);
    expect(left.map((item) => item.needs)).toEqual([[], ["act"]]);
    expect(left[0]?.inputs.map((input) => input.from)).toEqual(["issue.title"]);
  });
  it("follow a new id", () => {
    const next = changeStage(stages, 0, stage("draft"));
    expect(next.map((item) => item.needs)).toEqual([[], ["draft"], ["draft", "act"]]);
    expect(next[1]?.inputs.map((input) => input.from)).toEqual(["draft.out", "issue.title"]);
  });
  it("keep what they need while two stages have one id", () => {
    const twice = changeStage(stages, 1, stage("plan"));
    expect(twice[2]?.needs).toEqual(["plan", "act"]);
    expect(changeStage(twice, 1, stage("planning"))[2]?.needs).toEqual(["plan", "act"]);
    expect(removeStage(twice, 1)[1]?.needs).toEqual(["plan", "act"]);
  });
});
