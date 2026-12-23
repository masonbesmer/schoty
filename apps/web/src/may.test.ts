import { expect, test } from "vitest";
import { may } from "./may.ts";

const project = (mutateIssues: boolean, administer: boolean, archivedAt?: string) =>
  ({ capabilities: { mutateIssues, administer, comment: false }, ...(archivedAt && { archivedAt }) });

test("a manager configures and edits, a contributor edits, a viewer does neither", () => {
  expect(may(project(true, true))).toEqual({ edit: true, manage: true, configure: true });
  expect(may(project(true, false))).toEqual({ edit: true, manage: false, configure: false });
  expect(may(project(false, false))).toEqual({ edit: false, manage: false, configure: false });
});

test("an archived project keeps only its settings page, for its managers", () => {
  expect(may(project(false, true, "2026-01-01T00:00:00Z"))).toEqual({ edit: false, manage: true, configure: false });
  expect(may(project(true, false, "2026-01-01T00:00:00Z"))).toEqual({ edit: false, manage: false, configure: false });
});

test("a project that is not known allows nothing", () => {
  expect(may(undefined)).toEqual({ edit: false, manage: false, configure: false });
});
