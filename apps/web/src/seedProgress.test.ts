import { describe, expect, it } from "vitest";
import { seedProgress, seedStages } from "./seedProgress.ts";

describe("demo data progress", () => {
  it("follows the log through the stages", () => {
    expect(seedProgress([])).toEqual({ stage: 0 });
    expect(seedProgress(["Created project DEMO Demo."])).toEqual({ stage: 1 });
    expect(seedProgress(["Created project DEMO Demo.", "Created 6 labels.", "Created 2 milestones."])).toEqual({ stage: 2, issues: 0 });
    expect(seedProgress(["Created project DEMO Demo.", "Created 1 milestone.", "Creating issues: 12 of 48…"])).toEqual({ stage: 2, issues: 0.25 });
    expect(seedProgress(["Created project DEMO Demo.", "Created 2 milestones.", "Creating issues: 24 of 48…", "Created 48 issues.", "Moved 40 issues to their statuses."]))
      .toEqual({ stage: 3 });
    expect(seedProgress(["Created project DEMO Demo.", "Created 2 milestones.", "Created 1 issue.", "Added 3 relations.", "Added 9 comments."])).toEqual({ stage: seedStages.length - 1 });
  });
  it("is not taken in by other lines", () => {
    expect(seedProgress(["Skipped the label “bug”: Out of labels.", "Created 0 labels."])).toEqual({ stage: 0 });
    expect(seedProgress(["Created project DEMO Demo.", "Stopped after creating 4 of 12 issues."])).toEqual({ stage: 1 });
  });
});
