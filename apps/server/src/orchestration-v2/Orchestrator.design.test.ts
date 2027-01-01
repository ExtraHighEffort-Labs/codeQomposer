import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DesignError,
  type DesignState,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { DESIGN_HANDOFF_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as RoleFixtures from "../../testkit/RoleFixtures.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const threadId = ThreadId.make("thread:design");
const snapshotId = "00000000-0000-4000-8000-0000000000d2";
const missingSnapshotId = "00000000-0000-4000-8000-0000000000d3";

type DispatchFields = Partial<
  Omit<Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>, "type">
>;

/** One thread whose turns stay open until `finishTurn`. */
const makeWorkbench = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { captured, finishes, references } = yield* Records;
  const awaitEvent = (matches: (event: OrchestrationV2DomainEvent) => boolean) =>
    orchestrator.streamDomainEventsFrom(0).pipe(Stream.filter(matches), Stream.runHead);
  const awaitTurn = (ordinal: number) =>
    awaitEvent(
      (event) =>
        event.type === "provider-turn.updated" &&
        event.payload.status === "running" &&
        event.payload.ordinal === ordinal,
    );
  const create = (mode: "design" | "code") =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${mode}`),
      threadId,
      projectId: ProjectId.make("project:design"),
      title: "Design",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      design: { mode },
      createdBy: "user",
      creationSource: "web",
    });
  const setMode = (mode: "design" | "code", step: string) =>
    orchestrator.dispatch({
      type: "thread.design.set",
      commandId: CommandId.make(`mode:${step}`),
      threadId,
      design: { mode },
    });
  const send = (name: string, fields: DispatchFields = {}) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${name}`),
      threadId,
      messageId: MessageId.make(`message:${name}`),
      text: name,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
      ...fields,
    });
  const run = (name: string) =>
    orchestrator.getThreadProjection(threadId).pipe(
      Effect.map(({ runs }) => {
        const found = runs.find((row) => row.userMessageId === `message:${name}`);
        assert.isDefined(found);
        return found;
      }),
    );
  return {
    orchestrator,
    delegateDesign: Effect.gen(function* () {
      yield* send("lead");
      yield* awaitTurn(1);
      const lead = yield* run("lead");
      return yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate-design"),
        parentThreadId: threadId,
        parentRunId: lead.id,
        parentNodeId: lead.rootNodeId!,
        ticket: { ticketId: "T-1", mode: "design" },
        task: "Draw the settings page",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
    }),
    captured,
    references,
    awaitEvent,
    awaitTurn,
    create,
    setMode,
    send,
    run,
    finishTurn: Queue.offer(finishes, undefined),
  };
});

class Records extends Context.Service<
  Records,
  {
    readonly captured: Ref.Ref<ReadonlyArray<CapturedTurn>>;
    readonly finishes: Queue.Queue<void>;
    readonly references: Ref.Ref<ReadonlyArray<string>>;
  }
>()("t3/orchestration-v2/Orchestrator.design.test/Records") {}

const layerWith = (designs: boolean) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const finishes = yield* Queue.unbounded<void>();
      const references = yield* Ref.make<ReadonlyArray<string>>([]);
      return ProviderReplayHarness.layerWithRegistry(
        { name: "orchestrator-design" },
        ProviderAdapterRegistry.layerSingle(
          makeCapturingCodexAdapter(captured, {
            response: "Done.",
            modelSelection,
            holdTurn: Queue.take(finishes),
          }),
        ),
        designs
          ? {
              design: DesignFixtures.makeLayer({
                isSavedCopy: ({ path }) => Effect.succeed(path === "DESIGN.md"),
                snapshotIndex: () => Effect.succeed(null),
                forRun: ({ design }) => Effect.succeed(`[context for ${design?.mode}]`),
                setReference: (input) =>
                  input.snapshotId === snapshotId
                    ? Ref.update(references, (all) => [...all, input.snapshotId]).pipe(
                        Effect.as({} as DesignState),
                      )
                    : Effect.fail(
                        new DesignError({ reason: "not-found", detail: "That design is gone." }),
                      ),
              }),
            }
          : {},
      ).pipe(Layer.provideMerge(Layer.succeed(Records, { captured, finishes, references })));
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

const isReadOnly = (turn: CapturedTurn | undefined) => {
  assert.isDefined(turn);
  const { approvalPolicy, sandboxPolicy, runtimeMode } = turn.runtimePolicy;
  return (
    JSON.stringify([runtimeMode, approvalPolicy, sandboxPolicy]) ===
    JSON.stringify([
      RuntimePolicy.DESIGN_ACCESS.runtimeMode,
      RuntimePolicy.DESIGN_ACCESS.approvalPolicy,
      RuntimePolicy.DESIGN_ACCESS.sandboxPolicy,
    ])
  );
};

it.effect.each([
  { from: "code", to: "design" },
  { from: "design", to: "code" },
] as const)(
  "a message sent after switching from $from to $to waits for its own turn and keeps its mode",
  ({ from, to }) =>
    Effect.gen(function* () {
      const bench = yield* makeWorkbench;
      yield* bench.create(from);
      yield* bench.send("first");
      yield* bench.awaitTurn(1);
      yield* bench.setMode(to, "switch");
      const first = yield* bench.run("first");
      yield* bench.send("second", {
        dispatchMode: { type: "steer_active", targetRunId: first.id },
        deliveryIntent: "steer",
      });
      const second = yield* bench.run("second");
      assert.equal(second.status, "queued");
      assert.isUndefined(second.steerWhenReadyRunId);
      assert.deepEqual(second.design, to === "design" ? { mode: "design" } : undefined);
      const promoted = yield* bench.orchestrator
        .dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make("promote"),
          threadId,
          queuedRunId: second.id,
          targetRunId: first.id,
        })
        .pipe(Effect.flip);
      assert.include(String(promoted.cause ?? promoted), "their own turn");

      // Switching back changes neither run.
      yield* bench.setMode(from, "back");
      yield* bench.finishTurn;
      yield* bench.awaitTurn(2);
      const turns = yield* Ref.get(bench.captured);
      assert.deepEqual(turns.map(isReadOnly), [from === "design", to === "design"]);
      assert.deepEqual(
        turns.map((turn) => turn.text.includes("[context for design]")),
        [from === "design", to === "design"],
      );
      assert.deepEqual(
        turns.map((turn) => turn.text.includes("## Code turn")),
        [false, from === "design"],
      );
      const { attempts, turnItems } = yield* bench.orchestrator.getThreadProjection(threadId);
      const designRun = from === "design" ? first : second;
      assert.deepEqual(attempts.find((attempt) => attempt.runId === designRun.id)?.startedModes, {
        runtimeMode: "approval-required",
        interactionMode: "default",
      });
      assert.deepEqual(
        turnItems.flatMap((item) => (item.type === "user_message" ? [item.design?.mode] : [])),
        from === "design" ? ["design", undefined] : [undefined, "design"],
      );
    }).pipe(Effect.provide(layerWith(true))),
);

it.effect("a message in the running turn's own mode still steers it", () =>
  Effect.gen(function* () {
    const bench = yield* makeWorkbench;
    yield* bench.create("design");
    yield* bench.send("first");
    yield* bench.awaitTurn(1);
    const first = yield* bench.run("first");
    yield* bench.send("second", {
      dispatchMode: { type: "steer_active", targetRunId: first.id },
      deliveryIntent: "steer",
    });
    const { runs, turnItems } = yield* bench.orchestrator.getThreadProjection(threadId);
    assert.lengthOf(runs, 1);
    assert.deepEqual(
      turnItems.flatMap((item) =>
        item.type === "user_message" ? [[item.inputIntent, item.design?.mode]] : [],
      ),
      [
        ["turn_start", "design"],
        ["steer", "design"],
      ],
    );
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect.each([
  {
    name: "a restart that asks for a Swarm stops the turn and gets its own run",
    intent: "restart",
    swarm: true,
  },
  { name: "a restart without a Swarm keeps its run", intent: "restart", swarm: false },
  { name: "a steer that asks for a Swarm waits for its own run", intent: "steer", swarm: true },
] as const)("$name", ({ intent, swarm }) =>
  Effect.gen(function* () {
    const context = { version: 1, records: [], tickets: { autoDispatch: true } } as const;
    const bench = yield* makeWorkbench;
    yield* bench.create("code");
    yield* bench.send("first", { context });
    yield* bench.awaitTurn(1);
    const first = yield* bench.run("first");
    yield* bench.send("second", { deliveryIntent: intent, ...(swarm && { context }) });
    const { runs } = yield* bench.orchestrator.getThreadProjection(threadId);
    if (!swarm) {
      assert.deepEqual(
        runs.map((run) => [run.id, run.userMessageId]),
        [[first.id, "message:second"]],
      );
      return;
    }
    assert.deepEqual(
      runs.map((run) => run.userMessageId),
      ["message:first", "message:second"],
    );
    assert.equal(runs[0]?.id, first.id);
    if (intent === "steer") yield* bench.finishTurn;
    yield* bench.awaitTurn(2);
    assert.equal(
      (yield* bench.run("first")).status,
      intent === "restart" ? "interrupted" : "completed",
    );
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("Send now leaves a queued Swarm request for its own turn and still steers others", () =>
  Effect.gen(function* () {
    const context = { version: 1, records: [], tickets: { autoDispatch: false } } as const;
    const bench = yield* makeWorkbench;
    const queue = { dispatchMode: { type: "queue_after_active" } } as const;
    yield* bench.create("code");
    yield* bench.send("first");
    yield* bench.awaitTurn(1);
    const first = yield* bench.run("first");
    yield* bench.send("swarm", { ...queue, context });
    yield* bench.send("dropped", { ...queue, context });
    yield* bench.send("plain", queue);
    const swarm = yield* bench.run("swarm");
    const promote = (queuedRunId: typeof swarm.id) =>
      bench.orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make(`promote:${queuedRunId}`),
        threadId,
        queuedRunId,
        targetRunId: first.id,
      });
    const refused = yield* promote(swarm.id).pipe(Effect.flip);
    assert.include(String(refused.cause ?? refused), "stays queued");
    assert.deepEqual(yield* bench.run("swarm"), swarm);

    yield* bench.orchestrator.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel"),
      threadId,
      runId: (yield* bench.run("dropped")).id,
    });
    assert.equal((yield* bench.run("dropped")).status, "cancelled");

    yield* promote((yield* bench.run("plain")).id);
    const { messages, turnItems } = yield* bench.orchestrator.getThreadProjection(threadId);
    assert.deepEqual(
      turnItems.flatMap((item) =>
        item.type === "user_message" && item.inputIntent === "promoted_queued_to_steer"
          ? [item.messageId]
          : [],
      ),
      [MessageId.make("message:plain")],
    );
    assert.deepEqual(
      messages.find((message) => message.id === "message:swarm")?.context?.tickets,
      context.tickets,
    );
    yield* bench.finishTurn;
    yield* bench.awaitTurn(2);
    assert.equal((yield* bench.run("swarm")).status, "running");
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("implementing a design switches to Code, takes its own turn and records the design", () =>
  Effect.gen(function* () {
    const bench = yield* makeWorkbench;
    yield* bench.create("code");
    yield* bench.send("first");
    yield* bench.awaitTurn(1);
    yield* bench.setMode("design", "switch");
    const first = yield* bench.run("first");
    const missing = yield* bench
      .send("missing", { implementDesign: missingSnapshotId })
      .pipe(Effect.flip);
    assert.include(String(missing.cause ?? missing), "That design is gone.");

    yield* bench.send("implement", {
      implementDesign: snapshotId,
      dispatchMode: { type: "steer_active", targetRunId: first.id },
      deliveryIntent: "steer",
    });
    const { thread, runs } = yield* bench.orchestrator.getThreadProjection(threadId);
    assert.lengthOf(runs, 2);
    const implement = yield* bench.run("implement");
    assert.equal(implement.status, "queued");
    assert.deepEqual(implement.design, { mode: "code", referenceSnapshotId: snapshotId });
    assert.deepEqual(thread.design, { mode: "code" });
    assert.deepEqual(yield* Ref.get(bench.references), [snapshotId]);
    yield* bench.finishTurn;
    yield* bench.awaitTurn(2);
    const turn = (yield* Ref.get(bench.captured))[1];
    assert.isFalse(isReadOnly(turn));
    assert.include(turn?.text, "[context for code]");
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect.each([
  { last: "code", now: "design" },
  { last: "design", now: "code" },
] as const)(
  "a provider's own wake keeps the $last access of its last turn while the thread is on $now",
  ({ last, now }) =>
    Effect.gen(function* () {
      const bench = yield* makeWorkbench;
      yield* bench.create(last);
      yield* bench.send("first");
      yield* bench.awaitTurn(1);
      yield* bench.setMode(now, "switch");
      const wake = (creationSource: "provider" | "server") =>
        bench.send(creationSource, {
          createdBy: "agent",
          creationSource,
          dispatchMode: { type: "queue_after_active" },
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Build finished",
          },
        });
      yield* wake("provider");
      yield* wake("server");
      assert.equal((yield* bench.run("provider")).design?.mode === "design", last === "design");
      assert.equal((yield* bench.run("server")).design?.mode === "design", now === "design");
    }).pipe(Effect.provide(layerWith(true))),
);

it.effect("a Design ticket starts its first turn read-only under a Code lead", () =>
  Effect.gen(function* () {
    const bench = yield* makeWorkbench;
    yield* bench.create("code");
    yield* bench.delegateDesign;
    const lead = yield* bench.orchestrator.getThreadProjection(threadId);
    const childId = lead.subagents[0]!.childThreadId!;
    const shell = yield* bench.orchestrator.getThreadShell(childId);
    assert.isNotNull(shell);
    assert.deepEqual(shell.lineage.ticket, { ticketId: "T-1", mode: "design" });
    assert.equal(shell.lineage.parentThreadId, threadId);
    assert.deepEqual(shell.forkedFrom, { type: "node", nodeId: lead.subagents[0]!.id });
    assert.equal(shell.design?.mode, "design");
    const child = yield* bench.orchestrator.getThreadProjection(childId);
    assert.deepEqual(child.thread.lineage, shell.lineage);
    assert.equal(child.runs[0]?.design?.mode, "design");
    yield* bench.awaitEvent(
      (event) =>
        event.threadId === childId &&
        event.type === "provider-turn.updated" &&
        event.payload.status === "running",
    );
    const turns = yield* Ref.get(bench.captured);
    assert.deepEqual(turns.map(isReadOnly), [false, true]);
    assert.include(turns[1]?.text, "[context for design]");
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("refuses Design where the provider can't keep the project read-only", () =>
  Effect.gen(function* () {
    const bench = yield* makeWorkbench;
    const refused = yield* bench.create("design").pipe(Effect.flip);
    assert.include(String(refused.cause ?? refused), "read-only");
    yield* bench.create("code");
    yield* bench.setMode("design", "switch").pipe(Effect.flip);
    const denied = yield* bench.delegateDesign.pipe(Effect.flip);
    assert.include(String(denied.cause ?? denied), "read-only");
    const { thread, subagents } = yield* bench.orchestrator.getThreadProjection(threadId);
    assert.isEmpty(subagents);
    assert.deepEqual(thread.design, { mode: "code" });
  }).pipe(Effect.provide(layerWith(false))),
);

it.effect.each([
  { mode: "design", swarm: false },
  { mode: "code", swarm: false },
  { mode: "code", swarm: true },
] as const)(
  "resuming a stopped $mode turn (Swarm: $swarm) continues it without sending the design again",
  ({ mode, swarm }) =>
    Effect.gen(function* () {
      const bench = yield* makeWorkbench;
      yield* bench.create(mode);
      yield* bench.send("first", {
        ...(mode === "code" && { implementDesign: snapshotId }),
        ...(swarm && {
          context: { version: 1, records: [], tickets: { autoDispatch: true } } as const,
        }),
      });
      yield* bench.awaitTurn(1);
      const first = yield* bench.run("first");
      assert.deepEqual(
        first.design,
        mode === "design"
          ? { mode }
          : { mode, referenceSnapshotId: snapshotId, ...(swarm && { swarm }) },
      );
      yield* bench.orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop"),
        threadId,
        runId: first.id,
      });
      yield* bench.awaitEvent(
        (event) => event.type === "run.updated" && event.payload.status === "interrupted",
      );
      yield* bench.send("resume", { text: "", manualContinuationOfRunId: first.id });
      yield* bench.awaitTurn(2);
      const turns = yield* Ref.get(bench.captured);
      assert.include(turns[0]?.text, `[context for ${mode}]`);
      assert.equal(turns[1]?.text, "");
      assert.deepEqual(turns.map(isReadOnly), [mode === "design", mode === "design"]);
      assert.deepEqual((yield* bench.run("resume")).design, first.design);
    }).pipe(Effect.provide(layerWith(true))),
);

it.effect.each([
  { changed: ["changed.txt"], names: "changed.txt", stopped: false },
  { changed: ["changed.txt"], names: "changed.txt", stopped: true },
  { changed: ["DESIGN.md", "changed.txt"], names: "changed.txt", stopped: false },
  {
    changed: ["a.txt", "b.txt", "c.txt", "d.txt"],
    names: "a.txt, b.txt, c.txt and 1 more",
    stopped: false,
  },
  // Saved by the user from the design.
  { changed: ["DESIGN.md"], names: undefined, stopped: false },
])("a Design turn over changes to $changed names $names", ({ changed, names, stopped }) =>
  Effect.gen(function* () {
    const bench = yield* makeWorkbench;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* bench.create("design");
    yield* bench.send("first");
    yield* bench.awaitTurn(1);
    const cwd = (yield* Ref.get(bench.captured))[0]?.runtimePolicy.cwd;
    assert.isString(cwd);
    for (const file of changed) {
      yield* fileSystem.writeFileString(path.join(cwd!, file), "changed\n");
    }
    if (stopped) {
      yield* bench.orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop"),
        threadId,
        runId: (yield* bench.run("first")).id,
      });
    } else {
      yield* bench.finishTurn;
    }
    yield* bench.awaitEvent(
      (event) => event.type === "run.updated" && event.payload.checkpointId !== null,
    );
    const { turnItems } = yield* bench.orchestrator.getThreadProjection(threadId);
    assert.deepEqual(
      turnItems.flatMap((item) =>
        item.type === "system_notice" ? [[item.title, item.message.split(". ")[0]]] : [],
      ),
      names === undefined
        ? []
        : [["Files changed while designing", `Changed since the previous turn ended: ${names}`]],
    );
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("a role's Code turn is told about its design teammate and its Design turn is not", () => {
  const projectId = ProjectId.make("project:design");
  const roles = RoleFixtures.setup(new Map(), { projectId, threadIds: [threadId] });
  return Effect.gen(function* () {
    const store = yield* RoleStore;
    for (const [slug, workspaceMode] of [
      ["lead-dev", "swarm"],
      ["ui-designer", "design"],
    ] as const) {
      const role = { ...RoleFixtures.draft(slug), permissionMode: "auto", workspaceMode } as const;
      yield* store.save({ projectId, expectedRevision: null, role });
    }
    yield* store.bind({ projectId, threadId, roleId: "lead-dev" });
    const bench = yield* makeWorkbench;
    yield* bench.create("code");
    yield* bench.send("first");
    yield* bench.awaitTurn(1);
    yield* bench.setMode("design", "switch");
    yield* bench.send("second", { dispatchMode: { type: "queue_after_active" } });
    yield* bench.finishTurn;
    yield* bench.awaitTurn(2);
    const turns = yield* Ref.get(bench.captured);
    assert.deepEqual(
      turns.map(({ text }) => text.includes(DESIGN_HANDOFF_INSTRUCTIONS)),
      [true, false],
    );
  }).pipe(Effect.provide(layerWith(true).pipe(Layer.provideMerge(roles))));
});

it.effect("a role's turn starts with what its team said since its last completed turn", () => {
  const projectId = ProjectId.make("project:design");
  const designer = ThreadId.make("thread:designer");
  const roles = RoleFixtures.setup(new Map(), { projectId, threadIds: [threadId, designer] });
  return Effect.gen(function* () {
    const store = yield* RoleStore;
    const bench = yield* makeWorkbench;
    yield* bench.create("code");
    yield* bench.orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:designer"),
      threadId: designer,
      projectId,
      title: "Designer",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    for (const [slug, chat] of [
      ["lead-dev", threadId],
      ["ui-designer", designer],
    ] as const) {
      const role = { ...RoleFixtures.draft(slug), permissionMode: "auto" } as const;
      yield* store.save({ projectId, expectedRevision: null, role });
      yield* store.bind({ projectId, threadId: chat, roleId: slug });
    }
    const say = Effect.fn(function* (name: string, chat: ThreadId) {
      yield* TestClock.adjust("1 second");
      yield* bench.send(name, { threadId: chat });
      yield* bench.finishTurn;
      const done = yield* bench.awaitEvent(
        (event) =>
          event.type === "run.updated" &&
          event.payload.userMessageId === `message:${name}` &&
          event.payload.completedAt !== null,
      );
      assert.isTrue(Option.isSome(done));
      return (yield* Ref.get(bench.captured)).at(-1)!.text;
    });
    yield* say("Draw the settings page", designer);
    const first = yield* say("first", threadId);
    assert.include(first, '"text":"Draw the settings page"');
    assert.include(first, '"text":"Done."');
    assert.include(yield* say("second", threadId), "No new team messages.");
    yield* say("Now the billing page", designer);
    const third = yield* say("third", threadId);
    assert.include(third, '"text":"Now the billing page"');
    assert.notInclude(third, "Draw the settings page");
  }).pipe(Effect.provide(layerWith(true).pipe(Layer.provideMerge(roles))));
});
