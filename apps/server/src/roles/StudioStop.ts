import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RoleBinding,
  RoleError,
  type StudioStopInput,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  ACTIVE_RUN_STATUSES,
  type ThreadManagementService,
} from "../orchestration-v2/ThreadManagementService.ts";
import type { RoleStore } from "./RoleStore.ts";
import { type Draft, draftPosts } from "./StudioProjection.ts";

/** As many runs as the room itself reads, so Stop knows every turn it shows. */
const RUN_LIMIT = 160;
/** Each sweep catches what started while the one before it ran. */
const MAX_SWEEPS = 6;
const STOP_REASON = "Stopped from Team Chat.";

/** A handoff a person approved is theirs, like any message they queued. */
const isAutomatic = (message: OrchestrationV2ConversationMessage | undefined) =>
  message?.context?.roleHandoff?.autoApproved === true;

const refuse = (message: string) => new RoleError({ message });

interface StopOptions {
  readonly input: StudioStopInput;
  readonly store: Pick<RoleStore["Service"], "team">;
  readonly threads: Pick<
    ThreadManagementService["Service"],
    "getProjectThreadRecords" | "getThreadShell" | "dispatch"
  >;
}

/**
 * Stops the team's room turns, or one chat's, and removes automatic handoffs that still wait.
 * Private and scheduled turns keep running, and other queued messages stay queued. The caller holds
 * the project's role lock, so no handoff or room post can be sent meanwhile.
 */
export const stopStudio = Effect.fn("StudioStop.stop")(function* ({
  input,
  store,
  threads,
}: StopOptions): Effect.fn.Return<void, RoleError> {
  const { projectId, threadId: only, expectedLatestRunId: expected } = input;
  const askedAt = DateTime.toEpochMillis(yield* DateTime.now);
  const team = yield* store.team({ projectId });
  const bindings = team.bindings.filter(({ studio }) => studio === true);
  if (only !== undefined && !bindings.some(({ threadId }) => threadId === only)) {
    return yield* refuse("This chat is not in Team Chat. Open it to stop it.");
  }
  const roleOf = new Map(bindings.map(({ threadId, roleId }) => [threadId, roleId]));
  // An interrupted run stays active until its provider confirms, so each is asked only once.
  const stopped = new Set<string>();
  let movedOn = false;

  const dispatch = Effect.fnUntraced(function* (
    command:
      | { readonly type: "queued-run.cancel"; readonly runId: OrchestrationV2Run["id"] }
      | {
          readonly type: "thread.stop";
          readonly expectedLatestRunId: OrchestrationV2Run["id"] | null;
          readonly reason: string;
        },
    threadId: ThreadId,
  ) {
    const commandId = CommandId.make(`studio-stop:${yield* randomUuidV4}`);
    return yield* threads.dispatch({ ...command, commandId, threadId }).pipe(
      Effect.as(true),
      // The run can start, end or give way to the next one first. The next sweep reads it again.
      Effect.catch((error) =>
        Effect.logWarning("Team Chat stop was refused", {
          threadId,
          type: command.type,
          error: error._tag,
        }).pipe(Effect.as(false)),
      ),
    );
  });

  /** Whether this turn is the room's work and was not asked for after Stop. */
  const shouldStop = (
    run: OrchestrationV2Run,
    drafts: readonly Draft[],
    runs: readonly OrchestrationV2Run[],
    messages: readonly OrchestrationV2ConversationMessage[],
  ) => {
    const owner = drafts.find((draft) => draft.runs.some((records) => records.run.id === run.id));
    if (!owner) return only !== undefined && run.id === expected;
    if (
      owner.sender === undefined &&
      DateTime.toEpochMillis(owner.message.createdAt) > askedAt &&
      run.id !== expected
    ) {
      return false;
    }
    if (only === undefined || expected === undefined) return true;
    const shown = runs.find(({ id }) => id === expected);
    if (shown && run.ordinal <= shown.ordinal) return true;
    if (owner.runs.some((records) => records.run.id === expected)) return true;
    // A waiting relay can start between the click and here. It is part of what the person stopped.
    if (isAutomatic(messages.find(({ id }) => id === run.userMessageId))) return true;
    movedOn = true;
    return false;
  };

  /** Whether this chat needs another look, because something in it was stopped or refused to. */
  const sweepChat = Effect.fn("StudioStop.sweepChat")(
    function* (binding: RoleBinding) {
      const { threadId } = binding;
      const stopsTurn = only === undefined || only === threadId;
      const target = { projectId, threadId };
      const { thread, runs: loaded } = yield* threads.getProjectThreadRecords(target, ["runs"], {
        latestRunLimit: RUN_LIMIT,
        runStatuses: [...ACTIVE_RUN_STATUSES, "queued"],
      });
      if (thread.handoff?.state === "departed" || !isListedThreadLineage(thread.lineage)) {
        return false;
      }
      const runs = loaded.toSorted((a, b) => a.ordinal - b.ordinal);
      const queued = runs.filter(({ status }) => status === "queued");
      const live = runs.findLast(({ status }) =>
        ["preparing", "starting", "running"].includes(status),
      );
      const latest = live ?? latestExecutedRun(runs);
      const active = live ?? runs.findLast(({ status }) => status === "waiting");
      let working = active ? [active] : [];
      if (!active && stopsTurn && latest && !stopped.has(latest.id)) {
        // Delegated work outlives its turn and wakes the role again. A dev server or watch does not.
        const shell = yield* threads.getThreadShell(threadId);
        const tasks = (shell?.pendingBackgroundTasks ?? []).filter(
          (task) => !isPullRequestWatchTask(task) && backgroundWorkHoldsCompletion([task]),
        );
        if (tasks.length > 0) {
          // A private turn's work can outlast it into the room's turns, so each task is its own run's.
          working = runs.filter(({ id }) => tasks.some(({ runId = latest.id }) => runId === id));
        } else if ((shell?.runningSubagentCount ?? 0) > 0) {
          working = [latest];
        }
      }
      if (!stopsTurn) working = [];
      working = working.filter(({ id }) => !stopped.has(id));
      if (working.length === 0 && queued.length === 0) return false;

      const { messages } = yield* threads.getProjectThreadRecords(target, ["messages"], {
        messageRunIds: runs.map(({ id }) => id),
        messageRoles: ["user"],
      });
      let again = false;
      if (working.length > 0) {
        const byRun = Map.groupBy(messages, ({ runId }) => runId);
        const view = {
          runs: new Map(
            runs.map((run) => [
              run.id,
              { run, messages: byRun.get(run.id) ?? [], items: [], checkpoint: undefined },
            ]),
          ),
          snapshots: [],
          specArtifactId: undefined,
        };
        const drafts = draftPosts(view, roleOf, binding);
        if (working.some((run) => shouldStop(run, drafts, runs, messages))) {
          again = true;
          // This holds the queue, so ending the turn does not start the next message.
          const accepted = yield* dispatch(
            {
              type: "thread.stop",
              expectedLatestRunId: latest?.id ?? null,
              reason: STOP_REASON,
            },
            threadId,
          );
          if (accepted) {
            for (const { id } of working) stopped.add(id);
            if (latest) stopped.add(latest.id);
          }
        }
      }
      for (const run of queued) {
        const message = messages.find(({ id }) => id === run.userMessageId);
        if (!stopsTurn && message?.context?.roleHandoff?.sourceThreadId !== only) continue;
        if (!isAutomatic(message)) continue;
        again = true;
        yield* dispatch({ type: "queued-run.cancel", runId: run.id }, threadId);
      }
      return again;
    },
    (effect, { threadId }) =>
      effect.pipe(
        Effect.catchTags({ ThreadManagementThreadNotFoundError: () => Effect.succeed(false) }),
        // One unreadable chat must not keep the rest of the team running.
        Effect.catch((error) =>
          Effect.logWarning("Stop could not read a role's chat", {
            threadId,
            error: error._tag,
          }).pipe(Effect.as(true)),
        ),
      ),
  );

  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    const again = yield* Effect.forEach(bindings, sweepChat, { concurrency: 4 });
    if (again.includes(true)) continue;
    if (movedOn) {
      return yield* refuse("This role already moved on to a newer message. Stop it again.");
    }
    return;
  }
  return yield* refuse("Some work could not be stopped. Try Stop again.");
});
