import {
  isCompactionCommandMessage,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as RoleMemory from "./RoleMemory.ts";
import * as RoleStore from "./RoleStore.ts";

const NEARLY_FULL_RATIO = 0.7;
// Usage that falls this far was compacted, even when the provider did not say so.
const COMPACTED_RATIO = 0.5;
const MAX_REMEMBERED_CHATS = 512;

interface Cycle {
  /** This context already got its pass for being nearly full. */
  readonly nearlyFull: boolean;
  readonly compaction?: { readonly itemId: TurnItemId | null; readonly runId: RunId | null };
  /** The last run whose end got a pass. A compaction it reports afterwards adds nothing. */
  readonly passedRunId?: RunId;
}

/** Decides from each event in turn whether its chat is due a pass. */
export const makeHandler = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const store = yield* RoleStore.RoleStore;
  const memory = yield* RoleMemory.RoleMemory;
  const cycles = new Map<ThreadId, Cycle>();

  const keep = (threadId: ThreadId, cycle: Cycle) => {
    cycles.delete(threadId);
    cycles.set(threadId, cycle);
    for (const oldest of cycles.keys()) {
      if (cycles.size <= MAX_REMEMBERED_CHATS) break;
      cycles.delete(oldest);
    }
  };

  const roleFor = Effect.fnUntraced(function* (threadId: ThreadId) {
    const { projectId } = yield* projections.getThread(threadId);
    const role = yield* store.forThread({ projectId, threadId });
    return role?.autoRefreshMemory && !role.archived ? role : null;
  });

  const onCompaction = Effect.fn("RoleMemoryReactor.onCompaction")(function* (
    threadId: ThreadId,
    compaction: NonNullable<Cycle["compaction"]>,
  ) {
    const cycle = cycles.get(threadId);
    // Its start already asked for a pass, and nothing is said before it finishes.
    if (cycle?.compaction?.itemId === compaction.itemId) return;
    if (compaction.runId !== null && cycle?.passedRunId === compaction.runId) {
      return keep(threadId, { ...cycle, nearlyFull: false, compaction });
    }
    const role = yield* roleFor(threadId);
    if (!role) return;
    keep(threadId, { nearlyFull: false, compaction });
    yield* memory.capture({ role, threadId, trigger: "compaction" });
  });

  const onCompleted = Effect.fn("RoleMemoryReactor.onCompleted")(function* (
    run: Extract<OrchestrationV2DomainEvent, { type: "run.updated" }>["payload"],
  ) {
    const { id: runId, threadId } = run;
    const role = yield* roleFor(threadId);
    if (!role) return;
    const cycle = cycles.get(threadId);
    // Usage reported around a compaction can still count what it removed.
    if (cycle?.compaction?.runId === runId) return;
    const providerThreadIds = run.providerThreadId === null ? [] : [run.providerThreadId];
    const { messages, providerThreads, providerTurns } = yield* projections.getThreadRecords(
      threadId,
      ["messages", "providerThreads", "providerTurns"],
      {
        messageIds: [run.userMessageId],
        providerThreadIds,
        providerTurnThreadIds: providerThreadIds,
        latestProviderTurnUsageOnly: true,
      },
    );
    // Not every provider reports the compaction itself.
    if (messages.some(isCompactionCommandMessage)) {
      keep(threadId, {
        nearlyFull: false,
        compaction: { itemId: null, runId },
        passedRunId: runId,
      });
      return yield* memory.capture({ role, threadId, trigger: "compaction" });
    }
    const usage = providerTurns.at(-1)?.tokenUsage ?? providerThreads.at(-1)?.contextUsage;
    if (!usage?.maxTokens) return;
    const ratio = usage.usedTokens / usage.maxTokens;
    if (cycle?.nearlyFull) {
      if (ratio < COMPACTED_RATIO) keep(threadId, { ...cycle, nearlyFull: false });
      return;
    }
    if (ratio < NEARLY_FULL_RATIO) return;
    keep(threadId, { ...cycle, nearlyFull: true, passedRunId: runId });
    yield* memory.capture({ role, threadId, trigger: "compaction" });
  });

  return (event: OrchestrationV2DomainEvent) => {
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      return item.type === "compaction" &&
        (item.status === "running" || item.status === "completed")
        ? onCompaction(item.threadId, { itemId: item.id, runId: item.runId })
        : Effect.void;
    }
    // A later write of a finished run, such as its checkpoint, is not a second completion.
    return event.type === "run.updated" &&
      event.payload.status === "completed" &&
      event.payload.completedAt !== null &&
      DateTime.Equivalence(event.occurredAt, event.payload.completedAt)
      ? onCompleted(event.payload)
      : Effect.void;
  };
});

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const handle = yield* makeHandler;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      handle(event).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Role memory reactor skipped an event", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
    ),
  );
});

/**
 * Updates a role's memory once when its context is nearly full, and once per compaction. The stored
 * chat outlives a provider's compaction, so the pass can run in the background around it.
 */
export const layer = Layer.effectDiscard(make);
