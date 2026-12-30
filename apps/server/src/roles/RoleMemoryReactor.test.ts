import { expect, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { draft, layerMemory, setup } from "../../testkit/RoleFixtures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { MemoryPass } from "./RoleMemory.ts";
import * as RoleMemoryReactor from "./RoleMemoryReactor.ts";
import * as RoleStore from "./RoleStore.ts";

const projectId = ProjectId.make("project-a");
const chat = ThreadId.make("reviewer-chat");
const plain = ThreadId.make("ordinary-chat");
const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);

it.effect("asks for a pass once per nearly full context and once per compaction", () => {
  const passes: MemoryPass[] = [];
  return Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const store = yield* RoleStore.RoleStore;
    yield* store.save({
      projectId,
      role: { ...draft("reviewer"), autoRefreshMemory: true },
      expectedRevision: null,
    });
    yield* store.bind({ projectId, threadId: chat, roleId: "reviewer" });
    for (const id of [chat, plain]) {
      yield* projections.apply(
        threadCreatedEvent(`thread-${id}`, makeThread(id, at(0), { projectId })),
      );
      yield* projections.apply(
        providerThreadUpdatedEvent(
          `provider-${id}`,
          makeProviderThread(id, ProviderThreadId.make(`provider-${id}`), at(0)),
        ),
      );
    }
    const handle = yield* RoleMemoryReactor.makeHandler;
    const passesAfter = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
      yield* handle(event);
      return passes.length;
    });
    const compaction = (ordinal: number, status: OrchestrationV2TurnItem["status"]) =>
      passesAfter(
        turnItemUpdatedEvent(
          `compaction-${ordinal}-${status}`,
          makeTurnItem(chat, TurnItemId.make(`compaction-${ordinal}`), at(ordinal), {
            type: "compaction",
            driver: null,
            runId: RunId.make(`run-${ordinal}`),
            status,
          }),
        ),
      );
    // The context holds 100 tokens.
    const finish = Effect.fnUntraced(function* (
      ordinal: number,
      usedTokens: number,
      { text = "Go on", threadId = chat } = {},
    ) {
      const providerThreadId = ProviderThreadId.make(`provider-${threadId}`);
      const run = makeRun(threadId, RunId.make(`run-${ordinal}`), at(ordinal), {
        ordinal,
        providerThreadId,
      });
      yield* projections.apply(runEvent(`created-${ordinal}`, "run.created", run));
      yield* projections.apply(
        messageUpdatedEvent(
          `message-${ordinal}`,
          makeMessage(threadId, run.userMessageId, at(ordinal), {
            role: "user",
            runId: run.id,
            text,
          }),
        ),
      );
      yield* projections.apply({
        id: EventId.make(`turn-${ordinal}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: at(ordinal),
        payload: {
          id: ProviderTurnId.make(`turn-${ordinal}`),
          providerThreadId,
          nodeId: NodeId.make(`node-${ordinal}`),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          startedAt: at(ordinal),
          completedAt: at(ordinal),
          tokenUsage: { usedTokens, maxTokens: 100, updatedAt: DateTime.formatIso(at(ordinal)) },
        },
      });
      const count = yield* passesAfter(runEvent(`done-${ordinal}`, "run.updated", run));
      // A later write of the same finished run changes nothing.
      expect(
        yield* passesAfter(runEvent(`later-${ordinal}`, "run.updated", run, at(ordinal + 500))),
      ).toBe(count);
      return count;
    });

    expect(yield* finish(1, 90, { threadId: plain })).toBe(0);
    expect(yield* finish(2, 40)).toBe(0);
    expect(yield* finish(3, 71)).toBe(1);
    expect(yield* finish(4, 65)).toBe(1);
    expect(yield* finish(5, 95)).toBe(1);
    expect(yield* compaction(6, "failed")).toBe(1);
    expect(yield* compaction(6, "running")).toBe(2);
    expect(yield* compaction(6, "completed")).toBe(2);
    // This turn's usage may still count what the compaction removed.
    expect(yield* finish(6, 95)).toBe(2);
    expect(yield* finish(7, 72)).toBe(3);
    expect(yield* finish(8, 20, { text: "/compact" })).toBe(4);
    // The provider can report that same compaction after its run ended.
    expect(yield* compaction(8, "running")).toBe(4);
    expect(yield* compaction(8, "completed")).toBe(4);
    expect(yield* finish(9, 30)).toBe(4);
    expect(yield* finish(10, 70)).toBe(5);
    // Some providers compact without saying so.
    expect(yield* finish(11, 20)).toBe(5);
    expect(yield* finish(12, 80)).toBe(6);
    // That run already got its pass, and the context it reported is gone.
    expect(yield* compaction(12, "completed")).toBe(6);
    expect(yield* finish(13, 80)).toBe(7);
    expect(yield* compaction(14, "completed")).toBe(8);
    expect(yield* finish(14, 20, { text: "/compact" })).toBe(8);
    expect(new Set(passes.map(({ threadId, trigger }) => `${threadId} ${trigger}`))).toEqual(
      new Set([`${chat} compaction`]),
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerMemory((pass) => passes.push(pass)),
        setup(undefined, { projectId, threadIds: [chat, plain] }),
        makePersistenceLayers().layerAll,
      ),
    ),
  );
});
