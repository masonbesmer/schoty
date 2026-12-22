type Budget = { scope: "workspace" | "project" | "user" | "agent"; scopeId?: string | undefined; period: string; currency: string; limitMinor?: number | undefined };
const whose = { workspace: "The workspace budget", project: "A project budget", user: "A member's budget", agent: "An agent's budget" } as const;

/**
 * What a new cost budget would stand against (P23-006, ADR 0046): existing cost budgets in another currency that can apply to the
 * same run or request, and enabled providers priced in another one. Two budgets of one kind for different projects, people or agents
 * never meet; every other pair can. A provider without a price costs nothing to count.
 */
export function currencyClash(budget: Budget, budgets: Budget[], providers: { name: string; currency: string; enabled: boolean; inputPriceMinor: number; outputPriceMinor: number }[]): string[] {
  if (budget.limitMinor === undefined) return [];
  const others = budgets.filter((b) => b.limitMinor !== undefined && b.currency !== budget.currency && (b.scope !== budget.scope || b.scopeId === budget.scopeId));
  return [...new Set(others.map((b) => `${whose[b.scope]} is in ${b.currency}.`)),
    ...providers.filter((p) => p.enabled && p.inputPriceMinor + p.outputPriceMinor > 0 && p.currency !== budget.currency).map((p) => `The provider ${p.name} is priced in ${p.currency}.`)];
}
