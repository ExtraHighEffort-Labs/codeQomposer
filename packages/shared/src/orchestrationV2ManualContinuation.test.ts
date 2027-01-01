import { describe, expect, it } from "vite-plus/test";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
  RunAttemptId,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  designSwarmNeverStarted,
  unsentManualContinuationSource,
} from "./orchestrationV2ManualContinuation.ts";

// The source only reads id/manualContinuationOfRunId on runs, runId+attemptOrdinal+reason+id
// on attempts, and runAttemptId on turns, so the fixtures carry just those fields.
const run = (id: string, manualContinuationOfRunId?: string) =>
  ({ id, manualContinuationOfRunId }) as unknown as OrchestrationV2Run;

const attempt = (id: string, runId: string, ordinal: number, reason = "initial") =>
  ({ id, runId, attemptOrdinal: ordinal, reason }) as unknown as OrchestrationV2RunAttempt;

const turn = (runAttemptId: string | null) =>
  ({ runAttemptId: runAttemptId as RunAttemptId | null }) as OrchestrationV2ProviderTurn;

const projection = (
  runs: OrchestrationV2Run[],
  attempts: OrchestrationV2RunAttempt[],
  providerTurns: OrchestrationV2ProviderTurn[],
) =>
  ({ runs, attempts, providerTurns }) as Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "attempts" | "providerTurns"
  >;

describe("designSwarmNeverStarted", () => {
  const referenceSnapshotId = "00000000-0000-4000-8000-0000000000d2";
  const build = {
    status: "failed",
    startedAt: null,
    design: { mode: "code", referenceSnapshotId, swarm: true },
  } as const;

  it.each<{
    readonly name: string;
    readonly source: Parameters<typeof designSwarmNeverStarted>[0];
    readonly refused?: true;
    readonly expected: boolean;
  }>([
    { name: "a design Swarm that failed to start", source: build, expected: true },
    { name: "one refused as invalid", source: build, refused: true, expected: false },
    {
      name: "one whose agent began",
      source: { ...build, startedAt: DateTime.makeUnsafe(0) },
      expected: false,
    },
    {
      name: "a design build without a Swarm",
      source: { ...build, design: { mode: "code", referenceSnapshotId } },
      expected: false,
    },
    {
      name: "an ordinary message",
      source: { status: "failed", startedAt: null },
      expected: false,
    },
  ])("$name: $expected", ({ source, refused, expected }) => {
    const failure = { class: refused ? "validation_error" : "provider_error" } as const;
    expect(designSwarmNeverStarted(source, failure)).toBe(expected);
  });
});

describe("unsentManualContinuationSource", () => {
  it("returns the source run when it never had an accepted attempt", () => {
    const source = run("src");
    expect(
      unsentManualContinuationSource(run("r2", "src" as RunId), projection([source], [], [])),
    ).toBe(source);
  });

  it("returns undefined once the source attempt was accepted", () => {
    const a1 = attempt("a1", "src", 1);
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([run("src")], [a1], [turn("a1")]),
      ),
    ).toBeUndefined();
  });

  it("returns the source when a steering restart ran after the accepted attempt", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1);
    const a2 = attempt("a2", "src", 2, "steering_restart");
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([source], [a1, a2], [turn("a1")]),
      ),
    ).toBe(source);
  });

  it("ignores a steering restart that predates the accepted attempt", () => {
    const a1 = attempt("a1", "src", 1, "steering_restart");
    const a2 = attempt("a2", "src", 2);
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([run("src")], [a1, a2], [turn("a2")]),
      ),
    ).toBeUndefined();
  });

  it("walks a chain of manual continuations until a source that never delivered", () => {
    const root = run("root");
    const mid = run("mid", "root" as RunId);
    expect(
      unsentManualContinuationSource(run("r3", "mid" as RunId), projection([root, mid], [], [])),
    ).toBe(root);
  });

  it("treats a turn with promptDropped as unsent", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1);
    const dropped = { ...turn("a1"), promptDropped: true as const };
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([source], [a1], [dropped]),
      ),
    ).toBe(source);
  });
});
