import { ThreadId, type AcpRegistrySession } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  baseUrlProblem,
  groupSessions,
  insideProject,
  readHeaders,
} from "./AcpSessionManagementSection.logic";

describe("readHeaders", () => {
  it.each([
    ["", { ok: true, headers: undefined }],
    ["  ", { ok: true, headers: undefined }],
    ['{"Authorization":"Bearer x"}', { ok: true, headers: { Authorization: "Bearer x" } }],
    ["Authorization: x", { ok: false, problem: "json" }],
    ['["x"]', { ok: false, problem: "shape" }],
    ["null", { ok: false, problem: "shape" }],
    ['{" ":"x"}', { ok: false, problem: "name" }],
    [`{"${"n".repeat(129)}":"x"}`, { ok: false, problem: "name" }],
    ['{"X":1}', { ok: false, problem: "value" }],
    [`{"X":"${"v".repeat(8193)}"}`, { ok: false, problem: "value" }],
  ])("checks %j", (text, expected) => {
    expect(readHeaders(text)).toEqual(expected);
  });

  it("allows at most 32 headers", () => {
    const headers = (count: number) =>
      JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, i) => [`H${i}`, "v"])));
    expect(readHeaders(headers(32)).ok).toBe(true);
    expect(readHeaders(headers(33))).toEqual({ ok: false, problem: "count" });
  });
});

describe("baseUrlProblem", () => {
  it.each([
    ["https://api.example.com/v1", null],
    ["http://127.0.0.1:8080", null],
    ["", "empty"],
    ["api.example.com", "address"],
    ["ftp://api.example.com", "protocol"],
  ])("checks %j", (text, expected) => {
    expect(baseUrlProblem(text)).toBe(expected);
  });
});

describe("groupSessions", () => {
  const session = (sessionId: string, patch: Partial<AcpRegistrySession> = {}) =>
    ({
      sessionId,
      cwd: "/work/app",
      additionalDirectories: [],
      title: sessionId,
      updatedAt: null,
      importedThreadId: null,
      ...patch,
    }) as AcpRegistrySession;

  it("separates sessions in the app, ready to import, and started elsewhere", () => {
    const groups = groupSessions(
      [
        session("in-app", { importedThreadId: ThreadId.make("t1") }),
        session("repair", { importedThreadId: ThreadId.make("t2"), nativeHistoryPending: true }),
        session("ready", { cwd: "/work/app/packages/ui" }),
        session("elsewhere", { cwd: "/work/other" }),
        session("no-folder", { cwd: "" }),
      ],
      "/work/app/",
    );
    expect(groups.inApp.map((s) => s.sessionId)).toEqual(["in-app"]);
    expect(groups.available.map((s) => s.sessionId)).toEqual(["repair", "ready", "no-folder"]);
    expect(groups.elsewhere.map((s) => s.sessionId)).toEqual(["elsewhere"]);
  });

  it("compares Windows folders without case or separator differences", () => {
    expect(insideProject("c:\\Work\\App\\src", "C:/work/app")).toBe(true);
    expect(insideProject("/work/application", "/work/app")).toBe(false);
  });
});
