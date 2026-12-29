/**
 * Where a demo-data run stands, read from the lines of its log (seed.ts writes them in this order), for the page's progress
 * (Laws of UX: goal-gradient effect, Doherty threshold): the stage under way, and how far the issues are.
 */
export const seedStages = ["Project", "Labels and milestones", "Issues", "Statuses, links and comments", "Dashboard"] as const;

/** The stage under way (0-based) and, while the issues are being created, the share of them made (0 to 1). */
export function seedProgress(lines: readonly string[]): { stage: number; issues?: number } {
  let stage = 0;
  let issues: number | undefined;
  for (const line of lines) {
    if (/^Created project /u.test(line)) stage = Math.max(stage, 1);
    else if (/^Created \d+ milestones?\./u.test(line)) { stage = Math.max(stage, 2); issues = 0; }
    else if (/^Creating issues: \d+ of \d+/u.test(line)) {
      const [, made, planned] = /^Creating issues: (\d+) of (\d+)/u.exec(line) ?? [];
      if (Number(planned) > 0) issues = Number(made) / Number(planned);
    } else if (/^Created \d+ issues?\./u.test(line)) { stage = Math.max(stage, 3); issues = undefined; }
    else if (/^Added \d+ comments?\./u.test(line)) stage = Math.max(stage, 4);
  }
  return stage === 2 ? { stage, issues: issues ?? 0 } : { stage };
}
