import type { components } from "@schoty/sdk";
import { formatDateTime, formatDay } from "../time.ts";

type Input = components["schemas"]["FieldDefinitionInput"];

/** What a field takes, in one line for its row (ADR 0197): its choices, its bounds or its length. Nothing for a kind without a limit. */
export function fieldFacts({ kind, options = [], minimum, maximum, maxLength }: Pick<Input, "kind" | "options" | "minimum" | "maximum" | "maxLength">): string {
  if (kind === "single-select" || kind === "multi-select") {
    const offered = options.filter((option) => option.active), off = options.length - offered.length;
    return [offered.length > 0 ? offered.map((option) => option.name).join(", ") : "No choice is offered", off > 0 && `${String(off)} not offered`].filter(Boolean).join(" · ");
  }
  if (maxLength !== undefined) return `Up to ${maxLength.toLocaleString()} characters`;
  const show = (value: string) => kind === "date" ? formatDay(value) : kind === "datetime" ? formatDateTime(value) : value;
  if (minimum && maximum) return `${show(minimum)} to ${show(maximum)}`;
  if (minimum) return `From ${show(minimum)}`;
  return maximum ? `Up to ${show(maximum)}` : "";
}
