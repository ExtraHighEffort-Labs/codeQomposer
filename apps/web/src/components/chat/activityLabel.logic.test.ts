import { describe, expect, it } from "vite-plus/test";

import type { WorkLogEntry } from "../../session-logic";
import {
  activityLabelParts,
  liveWorkEntryRowLabel,
  waitingQuestion,
  workEntryRowLabel,
} from "./activityLabel.logic";

const entry = (fields: Partial<WorkLogEntry>): WorkLogEntry => ({
  id: "entry",
  createdAt: "2026-11-30T00:00:00Z",
  label: "Tool",
  tone: "tool",
  ...fields,
});

describe("activityLabelParts", () => {
  it("splits a sentence into its verb, what follows, and the target", () => {
    expect(activityLabelParts("Changed 1 file src/notes.js", "src/notes.js")).toEqual({
      verb: "Changed",
      rest: "1 file",
      target: "src/notes.js",
      after: "",
    });
    expect(activityLabelParts("Ran npm test", "npm test")).toEqual({
      verb: "Ran",
      rest: "",
      target: "npm test",
      after: "",
    });
  });

  it("keeps the whole sentence when the target is not in it or it starts with a number", () => {
    expect(activityLabelParts("Explored 2 files", "src/other.js")).toEqual({
      verb: "Explored",
      rest: "2 files",
      target: "",
      after: "",
    });
    expect(activityLabelParts("2 files", null).verb).toBe("2 files");
  });

  it.each([
    ["src/notes.js was read", "src/notes.js"],
    ["Read src/notes.js twice", "src/notes.js"],
    ["已运行 npm test", "npm test"],
    ["一つのファイルを変更", null],
  ])("loses no character of %s", (text, target) => {
    const { verb, rest, target: named, after } = activityLabelParts(text, target);
    expect([verb, rest, named].filter(Boolean).join(" ") + after).toBe(text);
  });
});

describe("workEntryRowLabel", () => {
  it.each([
    ["completed", "Ran npm test"],
    ["inProgress", "Running npm test"],
    ["failed", "Failed npm test"],
    ["declined", "Declined npm test"],
    ["stopped", "Stopped npm test"],
  ] as const)("says what a %s command did", (toolLifecycleStatus, text) => {
    const command = entry({ command: "npm test", toolLifecycleStatus });
    expect(workEntryRowLabel(command, "npm test", undefined)).toEqual({
      text,
      target: "npm test",
      sentence: true,
    });
  });

  it("leaves an agent's own title for a command, and a thought, as they are", () => {
    expect(
      workEntryRowLabel(entry({ command: "npm test" }), "Check the totals", undefined),
    ).toEqual({ text: "Check the totals", target: null, sentence: true });
    expect(
      workEntryRowLabel(entry({ itemType: "reasoning", tone: "thinking" }), "Thinking", undefined),
    ).toEqual({ text: "Thinking", target: null, sentence: false });
  });

  it("marks the file in a label that already says what was done to it", () => {
    const changed = entry({ itemType: "file_change", changedFiles: ["C:/repo/src/a.ts"] });
    expect(workEntryRowLabel(changed, "Created repo/src/a.ts", "C:/repo")).toEqual({
      text: "Created repo/src/a.ts",
      target: "repo/src/a.ts",
      sentence: true,
    });
  });
});

describe("waitingQuestion", () => {
  const asked = (fields: Partial<WorkLogEntry>, item: Record<string, unknown> = {}) =>
    waitingQuestion(
      entry({
        toolLifecycleStatus: "inProgress",
        projectedItem: {
          item: {
            type: "user_input_request",
            questions: [{ question: "Hide archived notes?" }, { question: "And pinned ones?" }],
            ...item,
          },
        } as never,
        ...fields,
      }),
    );

  it("is what an open question asks, and nothing once it is answered or over", () => {
    expect(asked({})).toBe("Hide archived notes? · And pinned ones?");
    expect(asked({}, { questionAnswer: { answers: {} } })).toBeNull();
    expect(asked({ toolLifecycleStatus: "stopped" })).toBeNull();
    expect(asked({}, { type: "command_execution" })).toBeNull();
  });
});

describe("liveWorkEntryRowLabel", () => {
  it.each([
    ["inProgress", true, "Running npm test"],
    ["completed", true, "Ran npm test"],
    ["completed", false, "Ran npm test"],
    ["failed", true, "Failed npm test"],
  ] as const)("says a %s command, active %s, as its collapsed row does", (status, active, text) => {
    const command = entry({ command: "npm test", toolLifecycleStatus: status });
    expect(liveWorkEntryRowLabel(command, "npm test", active, undefined).text).toBe(text);
  });

  it("keeps the provider's description of a running command", () => {
    const command = entry({
      itemType: "command_execution",
      command: "npm test",
      toolLifecycleStatus: "inProgress",
      structuredPayload: { type: "command_execution", description: "Run the tests" } as never,
    });
    expect(liveWorkEntryRowLabel(command, "Running · Run the tests", true, undefined).text).toBe(
      "Running · Run the tests",
    );
  });
});
