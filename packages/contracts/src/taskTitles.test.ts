import { describe, expect, it } from "vite-plus/test";

import { plannedTaskAttention, taskNumbers } from "./plannedTasks.ts";
import {
  idWithoutCorrections,
  instructionSubject,
  taskName,
  type NamedTask,
} from "./taskTitles.ts";
import { ThreadId } from "./baseSchemas.ts";

const of = (taskId: string) => ({
  taskId,
  revision: 1,
  approvalId: "approval",
  runId: "run",
  attemptId: "attempt",
});
const follows = (
  id: string,
  origin: string,
  kind: "fix" | "verification",
  instructions: string,
  findings: number[] = [],
) =>
  ({
    id,
    instructions,
    followUp: { kind, of: of(origin), review: { id: "review", findings, unverified: [] } },
  }) as unknown as NamedTask;

const tasks: NamedTask[] = [
  { id: "library", instructions: "Add a library page. It lists saved items.\nDone when: listed." },
  follows(
    "library-fix",
    "library",
    "fix",
    "Fix: Totals skip tax. (and 1 more)\n\nLead.\n\nDefects to fix\n- Totals skip tax. [D1, C1]\n- Rounding is off. [D1]",
    [0, 1],
  ),
  follows("library-fix-verify", "library-fix", "verification", "Verify: x\n\n- [C1] Rows missing"),
];
const named = (id: string) => taskName(tasks, id, taskNumbers(tasks));

describe("task names", () => {
  it("names an original by its first sentence and a correction by what it takes on", () => {
    expect(named("library")).toEqual({
      number: "1",
      subject: "Add a library page",
      kind: "original",
    });
    expect(named("library-fix")).toEqual({
      number: "1.a",
      subject: "Totals skip tax",
      kind: "fix",
      findings: 2,
      origin: "1",
    });
    expect(named("library-fix-verify")).toMatchObject({
      number: "1.b",
      subject: "Rows missing",
      kind: "verification",
      findings: 0,
      origin: "1.a",
    });
    expect(named("unknown")).toBeNull();
  });

  it.each([
    ["## Wire e.g. the a.ts loader\nMore.", "Wire e.g. the a.ts loader"],
    ["- **Filter** `open` orders.", "Filter open orders"],
    [
      "Rebuild the whole import pipeline so that every row is checked ".repeat(2),
      "Rebuild the whole import pipeline so that every row is checked…",
    ],
    ["", ""],
  ])("keeps a short subject of %j", (instructions, subject) => {
    expect(instructionSubject(instructions)).toBe(subject);
  });

  it("never spells out the suffixes a chain of corrections added to an id", () => {
    expect(idWithoutCorrections("library-fix-fix-2-verify")).toEqual({
      base: "library",
      corrected: true,
    });
    expect(idWithoutCorrections("hotfix")).toEqual({ base: "hotfix", corrected: false });
  });

  it("gives a summary item the number and subject only when the plan's text is at hand", () => {
    const attention = (plan: readonly { id: string; instructions?: string }[]) =>
      plannedTaskAttention(ThreadId.make("thread"), { revision: 1, tasks: plan, approvals: [] })[0];
    // Nothing has run: the one still to approve is the last correction.
    expect(attention(tasks)).toMatchObject({ taskNumber: "1.b", taskTitle: "Rows missing" });
    expect(attention([{ id: "library" }])).not.toHaveProperty("taskNumber");
  });
});
