import { assert, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ClientModeChanges from "./ClientModeChanges.ts";

const thread = ThreadId.make("thread-client-mode");
const other = ThreadId.make("thread-other");
const command = (name: string) => CommandId.make(`command-${name}`);

it("counts a client's change for the next turn only", () => {
  const changes = ClientModeChanges.make();
  changes.noteApplied(thread, command("a"), true);
  changes.recordClient(thread, command("a"), "default");
  assert.isFalse(changes.take(other, "default"));
  assert.isTrue(changes.take(thread, "default"));
  assert.isFalse(changes.take(thread, "default"));
});

it("counts nothing a client did not record", () => {
  const changes = ClientModeChanges.make();
  changes.noteApplied(thread, command("a"), true);
  assert.isFalse(changes.take(thread, "default"));
  // A restart, or a record that arrives after its turn already started.
  changes.recordClient(thread, command("a"), "default");
  assert.isFalse(changes.take(thread, "default"));
  // Nothing recorded stays nothing, even beside a thread that carries no mode.
  assert.isFalse(changes.take(thread, undefined as never));
});

it("drops a client's change once any later one is applied", () => {
  const changes = ClientModeChanges.make();
  changes.noteApplied(thread, command("a"), true);
  changes.recordClient(thread, command("a"), "default");
  changes.noteApplied(thread, command("server"), true);
  assert.isFalse(changes.take(thread, "default"));
  // Even when the later change is applied before the client's own record arrives.
  changes.noteApplied(thread, command("b"), true);
  changes.noteApplied(thread, command("server-again"), true);
  changes.recordClient(thread, command("b"), "default");
  assert.isFalse(changes.take(thread, "default"));
});

it("ignores a command that changed nothing, and a mode the thread no longer has", () => {
  const changes = ClientModeChanges.make();
  changes.noteApplied(thread, command("a"), false);
  changes.recordClient(thread, command("a"), "default");
  assert.isFalse(changes.take(thread, "default"));
  changes.noteApplied(thread, command("b"), true);
  changes.recordClient(thread, command("b"), "default");
  assert.isFalse(changes.take(thread, "plan"));
});

it("treats a turn as the person's own only when nothing says otherwise", () => {
  type Turn = Parameters<typeof ClientModeChanges.isPersonsOwnTurn>[0];
  const own = (change: {
    readonly run?: Partial<Turn["run"]>;
    readonly attempt?: Turn["attempt"];
    readonly message?: Partial<Turn["message"]>;
  }) =>
    ClientModeChanges.isPersonsOwnTurn({
      run: { ...change.run } as Turn["run"],
      attempt: change.attempt ?? { reason: "initial" },
      message: {
        createdBy: "user",
        creationSource: "web",
        ...change.message,
      } as Turn["message"],
    });
  assert.isTrue(own({}));
  assert.isTrue(own({ message: { creationSource: "mobile" } }));
  const marker = "set" as never;
  const others: ReadonlyArray<Parameters<typeof own>[0]> = [
    { message: { createdBy: "agent" } },
    { message: { createdBy: "system" } },
    { message: { creationSource: "mcp" } },
    { message: { creationSource: "server" } },
    { message: { creationSource: "provider" } },
    { message: { scheduledTaskId: marker } },
    { message: { senderThreadId: marker } },
    { message: { linkedSender: marker } },
    { message: { notification: marker } },
    { message: { delegatedCompletion: marker } },
    { message: { idleCompaction: marker } },
    { message: { workflowScript: true } },
    { message: { context: { version: 1, records: [], guest: marker } } },
    { run: { restartContinuationOfRunId: marker } },
    { run: { manualContinuationOfRunId: marker } },
    { run: { usageLimitContinuationOfRunId: marker } },
    { run: { delegatedTaskId: marker } },
    { run: { delegatedCompletion: marker } },
    { run: { freshContext: true } },
    { attempt: { reason: "steering_restart" } },
    { attempt: { reason: "retry" } },
    { attempt: { reason: "provider_recovery" } },
  ];
  for (const change of others) assert.isFalse(own(change), JSON.stringify(change));
});

it.effect("records only a newly accepted interaction-mode command", () =>
  Effect.gen(function* () {
    const changes = ClientModeChanges.make();
    const set = {
      type: "thread.interaction-mode.set" as const,
      commandId: command("set"),
      threadId: thread,
      interactionMode: "default" as const,
    };
    const record = (input: Parameters<typeof ClientModeChanges.recordClientCommand>) =>
      ClientModeChanges.recordClientCommand(...input).pipe(
        Effect.provideService(ClientModeChanges.ClientModeChanges, changes),
      );
    changes.noteApplied(thread, set.commandId, true);
    yield* record([set, { replayed: true }]);
    yield* record([
      {
        type: "thread.runtime-mode.set",
        commandId: set.commandId,
        threadId: thread,
        runtimeMode: "approval-required",
      },
      {},
    ]);
    assert.isFalse(changes.take(thread, "default"));
    changes.noteApplied(thread, set.commandId, true);
    yield* record([set, {}]);
    assert.isTrue(changes.take(thread, "default"));
  }),
);
