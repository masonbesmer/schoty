import { describe, expect, it } from "vitest";
import { passwordProblem } from "../forms.tsx";
import { searchOptions } from "../Picker.tsx";
import { zoneAliases, zoneLabel } from "../time.ts";
import { detailLines, shortId, unnamedActor } from "./auditText.ts";
import { deliveryReason, manifestPlace, manifestProblems } from "./Plugins.tsx";
import { findPeople } from "./Users.tsx";

describe("passwordProblem", () => {
  it("counts characters as the server does and cuts nothing off (P01-002, P01-011)", () => {
    expect(passwordProblem("🔑".repeat(6))).toBe("Use at least 12 characters. This has 6.");
    expect(passwordProblem("🔑".repeat(12))).toBe("");
    expect(passwordProblem("a".repeat(256))).toBe("");
    expect(passwordProblem("a".repeat(300))).toBe("Use at most 256 characters. This has 300.");
  });
});

describe("audit events", () => {
  it("cuts long ids to their end and keeps names that serve as ids (R08-9)", () => {
    expect(shortId("01a2a6a7-7038-7c87-a8ef-873766fa1cad")).toBe("66fa1cad");
    expect(shortId("hello.example.com")).toBe("hello.example.com");
  });
  const names = new Map([["01a2-ben", "Ben Okafor"]]);
  it("shows details as lines, changes as old and new value, and people by name", () => {
    expect(detailLines({ userId: "01a2-ben", role: "viewer" }, names)).toBe("userId: Ben Okafor\nrole: viewer");
    expect(detailLines({ status: { from: "active", to: "disabled" }, name: true }, names)).toBe("status: active → disabled\nname: true");
    expect(detailLines({ removedGrants: [{ project: "p1", role: "manager" }, { project: "p2", role: "contributor" }], count: 2 }, names))
      .toBe("removedGrants: project p1 role manager, project p2 role contributor\ncount: 2");
  });
  it("tells nobody signed in, somebody gone and the server apart (P21-011)", () => {
    expect(unnamedActor({ clientIp: "192.0.2.1" }, "instance")).toBe("Anonymous");
    expect(unnamedActor({}, "instance")).toBe("System");
    expect(unnamedActor({ actorId: "x" }, "workspace")).toBe("Former member");
    expect(unnamedActor({ actorId: "x", clientIp: "192.0.2.1" }, "instance")).toBe("Deleted account");
  });
});

describe("plugin manifest refusals", () => {
  it("says every place and every reason in words (P22-003)", () => {
    expect(manifestProblems([{ field: "id", code: "reverse_dns_required" }])).toEqual(["Plugin id: must be a reverse domain name in lower case, like com.example.my-plugin."]);
    expect(manifestProblems([{ field: "links[0].url", code: "other_origin" }])).toEqual(["Issue link 1, url (links[0].url): must be on the same host as the endpoint."]);
    expect(manifestProblems([{ field: "homepage", code: "unknown_field" }])[0]).toMatch(/^“homepage”: is not something a manifest can have/u);
    expect(manifestProblems([{ field: "apiVersion", code: "unsupported" }])[0]).toContain("It must be 4.");
    expect(manifestPlace("configSchema.properties.token.enum")).toBe("Setting “token”, enum (configSchema.properties.token.enum)");
    expect(manifestPlace("configSchema.type")).toBe("Settings, type (configSchema.type)");
    // A code this version does not know still reads as a sentence.
    expect(manifestProblems([{ field: "name", code: "odd" }])).toEqual(["Name: is not valid (odd)."]);
  });
  it("has words for why a delivery stopped, and none for one that arrived (P22-005)", () => {
    expect(deliveryReason({ status: "dropped", dropReason: "endpoint_not_allowed" })).toContain("private address");
    expect(deliveryReason({ status: "retrying", lastError: "host_not_found" })).toBe("The endpoint’s host has no address.");
    expect(deliveryReason({ status: "delivered" })).toBe("");
  });
});

describe("findPeople", () => {
  const person = (displayName: string, extra: object = {}) => ({ id: displayName, displayName, email: `${displayName.toLowerCase()}@example.test`, status: "active" as const,
    isInstanceAdmin: false, hasPassword: true, ssoLinked: false, totp: false, passkeys: 0, createdAt: "2026-12-01T00:00:00Z", ...extra });
  const people = [person("Cy", { createdAt: "2026-12-03T00:00:00Z" }), person("Ana", { isInstanceAdmin: true }), person("Bo", { status: "disabled" }), person("Old", { status: "disabled", importPlaceholder: true })];
  const names = (...args: [string, Parameters<typeof findPeople>[2], Parameters<typeof findPeople>[3]]) => findPeople(people, ...args).map((item) => item.displayName);
  it("searches, filters and sorts (P21-008); placeholders are not listed as disabled people (P21-005)", () => {
    expect(names("", "all", "name")).toEqual(["Ana", "Bo", "Cy", "Old"]);
    expect(names(" BO@", "all", "name")).toEqual(["Bo"]);
    expect(names("", "admins", "name")).toEqual(["Ana"]);
    expect(names("", "disabled", "name")).toEqual(["Bo"]);
    expect(names("", "placeholders", "name")).toEqual(["Old"]);
    expect(names("", "active", "newest")).toEqual(["Cy", "Ana"]);
  });
});

describe("time zone search", () => {
  const options = ["Europe/Bucharest", "Europe/Budapest", "America/New_York", "Asia/Kolkata", "Europe/Dublin"].map((zone) => ({ id: zone, label: zoneLabel(zone), keywords: zoneAliases(zone).join(" ") }));
  it("finds a zone by its abbreviation before zones that only contain the letters (P01-022)", () => {
    expect(searchOptions(options, "EST").map((item) => item.id)).toEqual(["America/New_York", "Europe/Bucharest", "Europe/Budapest"]);
    expect(searchOptions(options, "ist").map((item) => item.id)).toEqual(["Asia/Kolkata", "Europe/Dublin"]);
    expect(searchOptions(options, "new york").map((item) => item.id)).toEqual(["America/New_York"]);
    expect(searchOptions(options, "")).toHaveLength(5);
  });
});
