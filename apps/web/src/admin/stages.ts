import type { components } from "@schoty/sdk";

type Stage = components["schemas"]["PipelineStage"];

/** The stages without one, and without what the others needed or read from it: they would point at nothing. */
export function removeStage(stages: Stage[], at: number): Stage[] {
  const id = stages[at]?.id;
  const left = stages.filter((_, i) => i !== at);
  if (id === undefined || left.some((stage) => stage.id === id)) return left;
  return left.map((stage) => ({ ...stage, needs: stage.needs.filter((need) => need !== id), inputs: stage.inputs.filter((input) => !input.from.startsWith(`${id}.`)) }));
}

/**
 * The stages with one changed. A new id goes into what the others need and read from it, unless another stage has the old or
 * the new id: then it cannot be told which of the two they mean.
 */
export function changeStage(stages: Stage[], at: number, next: Stage): Stage[] {
  const old = stages[at]?.id;
  const others = stages.filter((_, i) => i !== at).map((stage) => stage.id);
  const renamed = old !== undefined && old !== next.id && !others.includes(old) && !others.includes(next.id);
  return stages.map((stage, i) => i === at ? next : !renamed ? stage : { ...stage, needs: stage.needs.map((need) => need === old ? next.id : need),
    inputs: stage.inputs.map((input) => input.from.startsWith(`${old}.`) ? { ...input, from: next.id + input.from.slice(old.length) } : input) });
}
