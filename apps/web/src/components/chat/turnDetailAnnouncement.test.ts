import { MessageId, RunId, type ScreenReaderAnnouncements } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  nextTurnDetailAnnouncement,
  turnDetail,
  type TurnDetailMemory,
  type TurnDetailSnapshot,
  type TurnMessage,
} from "./turnDetailAnnouncement";

const run = RunId.make("run-1");
const at = "2026-01-01T00:00:00.000Z";

function message(
  id: string,
  role: "user" | "assistant",
  fields: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  return {
    kind: "message",
    id,
    createdAt: at,
    message: {
      id: MessageId.make(id),
      role,
      text: id,
      runId: role === "assistant" ? run : null,
      streaming: false,
      createdAt: at,
      updatedAt: at,
      ...fields,
    },
  };
}

function work(id: string, fields: Partial<WorkLogEntry> = {}): TimelineEntry {
  return {
    kind: "work",
    id,
    createdAt: at,
    entry: { id, createdAt: at, runId: run, label: id, tone: "tool", ...fields },
  };
}

const prompt = message("prompt", "user");
const command = (id: string, fields: Partial<WorkLogEntry> = {}) =>
  work(id, {
    itemType: "command_execution",
    command: "git status",
    toolLifecycleStatus: "inProgress",
    ...fields,
  });

describe("turnDetail", () => {
  it.each<{
    name: string;
    entries: ReadonlyArray<TimelineEntry>;
    activity: string | null;
  }>([
    { name: "a running command", entries: [prompt, command("git")], activity: "Running git" },
    {
      name: "a file change, with the verb its icon stands for",
      entries: [prompt, work("edit", { itemType: "file_change", changedFiles: ["search.ts"] })],
      activity: "Editing search.ts",
    },
    {
      name: "nothing once the agent is writing again",
      entries: [prompt, command("git"), message("reply", "assistant", { streaming: true })],
      activity: null,
    },
    {
      name: "no step for a command that exited with an error",
      entries: [
        prompt,
        command("git", {
          toolLifecycleStatus: "completed",
          detail: "<exited with exit code 1>",
        }),
      ],
      activity: null,
    },
    {
      name: "nothing from the turn before",
      entries: [message("earlier", "user"), command("git"), prompt],
      activity: null,
    },
  ])("names $name", ({ entries, activity }) => {
    expect(turnDetail(entries, undefined, null).activity).toBe(activity);
  });

  it.each<{
    name: string;
    entries: ReadonlyArray<TimelineEntry>;
    finished: ReadonlyArray<string>;
  }>([
    {
      name: "a message the agent kept working after, but not its last",
      entries: [
        prompt,
        message("first", "assistant"),
        command("git"),
        message("last", "assistant"),
      ],
      finished: ["first"],
    },
    {
      name: "a message once the next one starts",
      entries: [
        prompt,
        message("first", "assistant"),
        message("second", "assistant", { streaming: true }),
      ],
      finished: ["first"],
    },
  ])("counts $name as finished", ({ entries, finished }) => {
    const { messages } = turnDetail(entries, undefined, null);
    expect(messages.filter((spoken) => spoken.finished).map((spoken) => spoken.text)).toEqual(
      finished,
    );
  });

  const superseded = { ...command("old", { toolLifecycleStatus: "failed" }) };
  const ended = (id: string, status: "completed" | "failed", exitCode: number) =>
    command(id, {
      toolLifecycleStatus: status,
      projectedItem: {
        item: { type: "command_execution", status, exitCode },
      } as NonNullable<WorkLogEntry["projectedItem"]>,
    });

  it.each<{ name: string; entry: TimelineEntry; failed: boolean }>([
    {
      name: "a command that failed",
      entry: ended("npm", "failed", 1),
      failed: true,
    },
    {
      name: "a failure in an attempt a steer superseded",
      entry: {
        ...superseded,
        attempt: { status: "superseded" } as NonNullable<TimelineEntry["attempt"]>,
      },
      failed: false,
    },
    { name: "an interrupted command", entry: ended("sigint", "failed", 130), failed: false },
    {
      name: "a command stopped on Windows",
      entry: ended("ctrl-c", "completed", 3221225786),
      failed: false,
    },
  ])("counts $name as the dock does", ({ entry, failed }) => {
    const detail = turnDetail([prompt, entry], undefined, null);
    expect(detail.steps.map((step) => step.failed)).toEqual([failed]);
    expect(detail.activity).toBeNull();
  });

  it.each<{ name: string; knownTailId: string | null; fresh: ReadonlyArray<boolean> }>([
    { name: "after the entry last seen", knownTailId: "seen", fresh: [false, true] },
  ])("marks messages and steps as fresh $name", ({ knownTailId, fresh }) => {
    const entries = [
      prompt,
      message("loaded", "assistant"),
      command("seen"),
      message("new", "assistant"),
      command("git", { toolLifecycleStatus: "failed" }),
    ];
    const detail = turnDetail(entries, undefined, knownTailId);
    expect(detail.messages.map((spoken) => spoken.fresh)).toEqual(fresh);
    expect(detail.steps).toEqual([
      { id: "git", failed: true, fresh: true },
      { id: "seen", failed: false, fresh: false },
    ]);
  });
});

type Frame = Pick<TurnDetailSnapshot, "status" | "activity" | "messages" | "steps">;
const said = (id: string, finished = true, fresh = false): TurnMessage => ({
  id,
  text: id,
  finished,
  fresh,
});
const step = (id: string, failed = false, fresh = false) => ({ id, failed, fresh });
const frame = (
  activity: string | null,
  messages: ReadonlyArray<TurnMessage> = [],
  steps: Frame["steps"] = [],
): Frame => ({ status: "working", activity, messages, steps });

function speak(level: ScreenReaderAnnouncements, frames: ReadonlyArray<Frame>) {
  let memory: TurnDetailMemory | null = null;
  const spoken: string[] = [];
  for (const next of frames) {
    const result = nextTurnDetailAnnouncement(memory, { ...next, level, tailId: null });
    memory = result.memory;
    spoken.push(...result.messages);
    if (result.activity !== null) spoken.push(result.activity);
  }
  return spoken;
}

describe("nextTurnDetailAnnouncement", () => {
  const turn = [
    frame(null),
    frame("Running git", [said("first", false)], [step("git")]),
    frame("Running git", [said("first", false)], [step("git")]),
    frame("Reading a.ts", [said("first"), said("second", false)], [step("git", true)]),
    frame(null, [said("first"), said("second")], [step("git", true)]),
  ];

  it.each<{ level: ScreenReaderAnnouncements; spoken: ReadonlyArray<string> }>([
    { level: "status", spoken: [] },
    { level: "messages", spoken: ["Agent: first", "Agent: second"] },
    {
      level: "everything",
      spoken: ["Running git", "Agent: first", "1 action failed", "Reading a.ts", "Agent: second"],
    },
  ])("says each message, step and failure once at the $level level", ({ level, spoken }) => {
    expect(speak(level, turn)).toEqual(spoken);
  });

  it("stays silent about what was there when the thread opened", () => {
    expect(
      speak("everything", [
        frame("Running git", [said("first")], [step("old", true)]),
        frame("Running git", [said("first")], [step("old", true), step("loaded", true)]),
        frame(
          "Reading a.ts",
          [said("first"), said("second", true, true)],
          [step("old", true), step("npm", true, true), step("rg", true, true)],
        ),
      ]),
    ).toEqual(["Agent: second", "2 actions failed", "Reading a.ts"]);
  });
});
