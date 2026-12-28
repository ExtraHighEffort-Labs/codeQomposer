import { assert, it } from "@effect/vitest";
import { type OrchestrationV2TurnItem, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { makeTicketCommandCapture } from "./TicketCommandCapture.ts";
import { isDocumentationOnly, ticketChecks } from "./TicketEvidence.ts";

it.effect("only offers real Lead commands observed on the same clean commit since submission", () =>
  Effect.gen(function* () {
    const head = "a".repeat(40);
    let sha = head;
    let dirty = false;
    const capture = makeTicketCommandCapture({
      statusDetailsLocal: () =>
        Effect.succeed({
          isRepo: true,
          hasOriginRemote: false,
          isDefaultBranch: false,
          branch: "lead",
          headSha: sha,
          upstreamRef: null,
          hasWorkingTreeChanges: dirty,
          workingTree: { files: [], insertions: 0, deletions: 0 },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
        }),
    });
    const now = yield* DateTime.now;
    const before = DateTime.formatIso(DateTime.subtract(now, { seconds: 2 }));
    const threadId = ThreadId.make("lead");
    const start = {
      id: TurnItemId.make("check"),
      type: "command_execution",
      status: "running",
      threadId,
      runId: RunId.make("run"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      title: null,
      input: "vp test",
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      swarmCheck: { headSha: head, observedAt: DateTime.formatIso(now) },
    } as const satisfies OrchestrationV2TurnItem;
    const end = {
      ...start,
      status: "completed",
      completedAt: now,
      exitCode: 0,
      output: "-".repeat(1150) + "passed",
    } as const;
    const eligible = (item: OrchestrationV2TurnItem) =>
      ticketChecks([item], threadId, head, before);
    assert.isEmpty(eligible(yield* capture({ ...end, runId: null }, "repo")));
    assert.isEmpty(eligible(yield* capture(end, undefined)));
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo2")));
    yield* capture(start, "repo", "repo2");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo2")));
    yield* capture(start, "repo");
    sha = "b".repeat(40);
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    sha = head;
    dirty = true;
    yield* capture(start, "repo");
    dirty = false;
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, input: "different" }, "repo")));
    yield* capture(start, "repo");
    const command = yield* capture(end, "repo");
    assert.deepEqual(eligible(command), [
      { itemId: "check", command: "vp test", exitCode: 0, outputTail: end.output.slice(-1000) },
    ]);
    assert.isEmpty(ticketChecks([command], threadId, head, DateTime.formatIso(now)));

    assert.equal(eligible(yield* capture(end, "repo"))[0]?.command, "vp test");
    const earlier = DateTime.subtract(now, { milliseconds: 250 });
    for (const initial of [
      { ...start, status: "pending", startedAt: null },
      { ...start, startedAt: null },
      { ...start, input: "vp test  ", startedAt: earlier },
      { ...start, input: "{}" },
    ] as const) {
      const id = TurnItemId.make("native-" + initial.status + "-" + initial.input);
      yield* capture({ ...initial, id }, "C:/repo", "C:\\repo\\");
      if (initial.input === "{}") yield* capture({ ...start, id }, "C:/repo");
      const result = yield* capture({ ...end, id }, "C:/repo", "c:/repo");
      assert.equal(eligible(result)[0]?.command, "vp test", JSON.stringify(initial));
    }
    const pending = {
      ...start,
      id: TurnItemId.make("pending"),
      status: "pending",
      startedAt: null,
      input: "",
    } as const;
    yield* capture(pending, "repo");
    assert.equal(
      eligible(yield* capture({ ...end, id: pending.id, startedAt: null }, "repo", "."))[0]
        ?.command,
      "vp test",
    );
    yield* capture({ ...start, status: "pending", startedAt: null, input: "" }, "repo");
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, input: "different" }, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo/subdirectory")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, runId: RunId.make("other") }, "repo")));
    assert.isEmpty(ticketChecks([command], threadId, "b".repeat(40), before));
    assert.isEmpty(ticketChecks([command], ThreadId.make("worker"), head, before));
    assert.isEmpty(eligible({ ...command, outputIndicatesFailure: true }));
    assert.isEmpty(eligible({ ...command, monitor: true }));
    assert.isEmpty(eligible({ ...command, exitCode: undefined }));
    assert.isEmpty(eligible({ ...command, toolNonExecutionKind: "denied" }));
    assert.equal(eligible({ ...command, status: "failed", exitCode: 1 })[0]?.exitCode, 1);
    const native = { ...end, id: TurnItemId.make("claude"), exitCode: undefined };
    yield* capture({ ...start, id: native.id }, "repo");
    const confirmed = yield* capture(native, "repo", undefined, false, "claude");
    assert.isUndefined(confirmed.exitCode);
    assert.deepInclude(eligible(confirmed)[0], { exitCode: null, confirmedBy: "claude" });
    assert.isEmpty(eligible({ ...confirmed, outputIndicatesFailure: true }));
    assert.isEmpty(eligible({ ...confirmed, status: "failed" }));
    assert.isEmpty(
      eligible(
        yield* capture(
          { ...native, id: TurnItemId.make("no-start") },
          "repo",
          undefined,
          false,
          "claude",
        ),
      ),
    );
    const streaming = TurnItemId.make("streamed-directory");
    yield* capture({ ...start, id: streaming, input: "{}" }, "/repo");
    yield* capture({ ...start, id: streaming }, "/repo", "/repo/src");
    assert.lengthOf(eligible(yield* capture({ ...end, id: streaming }, "/repo", "/repo/src/")), 1);
    const late = TurnItemId.make("late");
    yield* capture({ ...start, id: late }, "repo");
    const unconfirmed = { ...end, id: late, exitCode: undefined };
    assert.isEmpty(eligible(yield* capture(unconfirmed, "repo", undefined, true)));
    assert.lengthOf(eligible(yield* capture({ ...end, id: late }, "repo")), 1);
    assert.lengthOf(eligible(yield* capture(unconfirmed, "repo", undefined, true)), 1);
    const replay = TurnItemId.make("replay");
    yield* capture({ ...start, id: replay }, "repo", undefined, true);
    assert.isEmpty(eligible(yield* capture({ ...end, id: replay }, "repo")));
    for (const [index, failure] of (
      [
        { ...end, status: "failed" },
        { ...end, outputIndicatesFailure: true },
        { ...end, outputIndicatesDenial: true },
      ] as const
    ).entries()) {
      const id = TurnItemId.make("failed-" + index);
      yield* capture({ ...start, id }, "repo");
      yield* capture({ ...failure, id }, "repo");
      assert.isEmpty(eligible(yield* capture({ ...end, id }, "repo")));
    }
    assert.isTrue(isDocumentationOnly(["guide.md"]));
    assert.isFalse(isDocumentationOnly(["guide.md", "app.ts"]));
    assert.isFalse(isDocumentationOnly([]));
  }),
);
