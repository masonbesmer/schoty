import { describe, expect, it } from "vitest";
import { assign, csvHeaders, distinctHeaders, downloadName, guessMapping, mappingProblem, rowError } from "./csv.ts";

describe("csvHeaders", () => {
  it("reads the first record only", () => {
    expect(csvHeaders("Summary,Issue key,Labels,Labels\r\nA,B,C,D\r\n")).toEqual(["Summary", "Issue key", "Labels", "Labels"]);
    expect(csvHeaders("title\ndue\n")).toEqual(["title"]);
  });
  it("handles a BOM, quotes, doubled quotes and line breaks inside quotes", () => {
    expect(csvHeaders('﻿"Title","Say ""hi""","multi\nline",plain')).toEqual(["Title", 'Say "hi"', "multi\nline", "plain"]);
  });
  it("keeps empty headers", () => {
    expect(csvHeaders("a,,b")).toEqual(["a", "", "b"]);
  });
});

describe("mapping", () => {
  it("guesses fields by id or label, once per field", () => {
    expect(guessMapping(["Title", "Due date", "labels", "Labels", "Notes", "title"])).toEqual({ Title: "title", "Due date": "dueDate", labels: "labels", Labels: "labels" });
  });
  it("moves a single-column field to the newly chosen header", () => {
    expect(assign({ A: "title", B: "status" }, "C", "title")).toEqual({ B: "status", C: "title" });
  });
  it("lets labels come from several headers", () => {
    expect(assign({ A: "labels" }, "B", "labels")).toEqual({ A: "labels", B: "labels" });
  });
  it("unmaps with an empty field", () => {
    expect(assign({ A: "title", B: "labels" }, "B", "")).toEqual({ A: "title" });
  });
  it("requires a title column", () => {
    expect(mappingProblem({ A: "description" })).toMatch(/title/u);
    expect(mappingProblem({ A: "title" })).toBeUndefined();
  });
  it("dedupes headers in order", () => {
    expect(distinctHeaders(["a", "b", "a"])).toEqual(["a", "b"]);
  });
  it("describes row errors", () => {
    expect(rowError({ field: "labels", code: "unknown_label" })).toMatch(/^Labels names a label/u);
    expect(rowError({ field: "x", code: "new_code" })).toBe("x (new_code)");
  });
});

describe("downloadName", () => {
  it("reads the export's file name, named after the view (A08-8)", () => {
    expect(downloadName("attachment; filename=All.csv", "view.csv")).toBe("All.csv");
    expect(downloadName('attachment; filename="Sprint board.csv"', "view.csv")).toBe("Sprint board.csv");
    expect(downloadName("attachment; filename*=utf-8''%C3%9Cberblick%20%E6%97%A5%E6%9C%AC.csv", "view.csv")).toBe("Überblick 日本.csv");
  });
  it("falls back when the header is missing or malformed", () => {
    expect(downloadName(null, "view.csv")).toBe("view.csv");
    expect(downloadName("attachment", "view.csv")).toBe("view.csv");
    expect(downloadName("attachment; filename*=utf-8''%E0%A4%A.csv", "view.csv")).toBe("view.csv");
  });
});
