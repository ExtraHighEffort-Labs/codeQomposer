import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  RunId,
  ServerSettings as Settings,
  ThreadId,
} from "@t3tools/contracts";
import {
  canSuggestPrompt,
  makeLatestPromptSampler,
  offerablePromptSuggestion,
} from "@t3tools/provider-core/server/promptSuggestion";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as HelperUsageLedger from "../usage/HelperUsageLedger.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

// These agents predict the next prompt themselves.
const SELF_SUGGESTING_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex", "pi"]);
// Lets a queued message start, or an ACP agent's own suggestion arrive, before paying for one.
const SETTLE_DELAY = "2 seconds";
// A composer that opens later than this finds no prediction.
const COMPOSER_WAIT = "30 minutes";
const RECENT_RUNS_READ = 12;
const MESSAGES_SENT = 6;
const MAX_SUGGESTION_CHARS = 300;
const MAX_REMEMBERED_RUNS = 512;

/** The `ThreadViewers` key a client holds while its composer listens for the thread's suggestion. */
export const promptSuggestionListenerKey = (threadId: ThreadId) => `prompt-suggestion:${threadId}`;

/** The chosen model, or null while either switch or the generator itself is off. */
const chosenModel = (settings: Settings) => {
  const selection = settings.promptSuggestionModelSelection;
  return settings.promptSuggestionsEnabled &&
    selection !== null &&
    settings.textGenerators[selection.instanceId]?.enabled === true
    ? selection
    : null;
};

/** Whether only the user's own sends opened or joined `source`. */
const sentByUser = (
  appThread: OrchestrationV2ThreadProjection["thread"],
  predicted: OrchestrationV2Run,
  source: OrchestrationV2Run,
  prompts: OrchestrationV2ThreadProjection["messages"],
) =>
  prompts.every((message) =>
    canSuggestPrompt({
      appThread,
      message,
      resume: source.id === predicted.id && predicted.manualContinuationOfRunId !== undefined,
      restartContinuationOfRunId: source.restartContinuationOfRunId,
    }),
  );

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const viewers = yield* ThreadViewers.ThreadViewers;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;
  const sample = makeLatestPromptSampler(scope, "prompt suggestion fallback failed");
  // The completing write and a follow-up in the same millisecond still ask once.
  const handled = new Set<RunId>();

  const predict = Effect.fn("PromptSuggestionFallback.predict")(function* (
    run: OrchestrationV2Run,
  ) {
    const { threadId } = run;
    // Having the thread open elsewhere, as Inbox does, is no reason to pay for a suggestion.
    const listener = promptSuggestionListenerKey(threadId);
    // Nothing waits for a composer over a prompt that could never be predicted.
    const own = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["user"],
    });
    if (own.thread.deletedAt !== null || !sentByUser(own.thread, run, run, own.messages)) return;
    const composer = yield* Effect.gen(function* () {
      do {
        yield* viewers.whenViewed(listener);
        yield* Effect.sleep(SETTLE_DELAY);
      } while (!viewers.isViewed(listener));
    }).pipe(Effect.timeoutOption(COMPOSER_WAIT));
    if (Option.isNone(composer)) return;
    const chosen = yield* serverSettings.getSettings;
    const modelSelection = chosenModel(chosen);
    if (
      modelSelection === null ||
      (yield* sessions.suppliesPromptSuggestions(run.providerInstanceId))
    ) {
      return;
    }
    // Messages go to, and a reply comes from, only the model chosen now, while still listened
    // for and not stopped: a finished run can still be stopped while its checkpoint is captured.
    const stillWanted = Effect.all({
      stopped: projections.hasRunInterruptRequest(threadId, run.id),
      settings: serverSettings.getSettings,
    }).pipe(
      Effect.map(
        ({ stopped, settings }) =>
          !stopped &&
          Equal.equals(chosenModel(settings), modelSelection) &&
          Equal.equals(
            settings.textGenerators[modelSelection.instanceId],
            chosen.textGenerators[modelSelection.instanceId],
          ) &&
          viewers.isViewed(listener),
      ),
      Effect.orElseSucceed(() => false),
    );
    const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    // The reply must still be the conversation's last one.
    if (
      thread.deletedAt !== null ||
      runs.some((other) =>
        other.id === run.id
          ? other.status !== "completed"
          : other.ordinal > run.ordinal && other.status !== "cancelled",
      )
    ) {
      return;
    }
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: runs.flatMap((other) => (other.freshContext === true ? [other.id] : [])),
      turnItemTypes: ["user_message"],
    });
    const boundary = contextBoundaryOrdinal({ runs, turnItems });
    // Finished turns of the current context only: a queued, stopped or rolled back one never counts.
    const finished = runs
      .filter((other) => other.status === "completed" && other.ordinal >= boundary)
      .slice(-RECENT_RUNS_READ);
    const sent = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: finished.map((other) => other.id),
      messageRoles: ["user", "assistant"],
    });
    // A steer the agent refused or never confirmed stays stored on its run, so that run stays
    // here. Without steer receipts only its effect or a notice tells.
    const steers = yield* outbox.firstSteers(
      threadId,
      finished.flatMap((source) =>
        sent.messages.flatMap((message) =>
          message.runId === source.id &&
          message.role === "user" &&
          message.id !== source.userMessageId
            ? [message.id]
            : [],
        ),
      ),
    );
    const delivery = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: finished.map((other) => other.id),
      turnItemTypes: ["user_message", "system_notice"],
    });
    const undelivered = new Set(
      delivery.turnItems.flatMap((item) =>
        (item.type === "user_message" && item.status !== "completed") ||
        (item.type === "system_notice" && item.title === "Steer delivery not confirmed")
          ? [item.runId]
          : [],
      ),
    );
    const userTurns = finished.flatMap((source) => {
      const messages = sent.messages.filter((message) => message.runId === source.id);
      const prompts = messages.filter((message) => message.role === "user");
      const last = prompts.at(-1);
      const delivered =
        !undelivered.has(source.id) &&
        prompts.every((message) => (steers.get(message.id)?.status ?? "succeeded") === "succeeded");
      // A schedule, agent or notification that opened or joined a run may have shaped its replies.
      return last !== undefined && delivered && sentByUser(thread, run, source, prompts)
        ? [{ runId: source.id, messages, last }]
        : [];
    });
    const current = userTurns.at(-1);
    if (current?.runId !== run.id) return;
    const turn = {
      appThread: thread,
      message: { ...current.last, messageId: current.last.id },
      inlineContextLength: 0,
    };
    const messages = userTurns
      .flatMap((userTurn) =>
        userTurn.messages.flatMap(({ role, streaming, text }) =>
          !streaming && text.trim()
            ? [{ role: role === "assistant" ? ("assistant" as const) : ("user" as const), text }]
            : [],
        ),
      )
      .slice(-MESSAGES_SENT);
    const project = yield* projects.get(thread.projectId);
    if (Option.isNone(project)) return;
    // Storage cleanup removes worktrees but keeps the path.
    const worktreePath = thread.worktreePath;
    const worktreeExists =
      worktreePath !== null &&
      (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
    const { generatePromptSuggestion } = textGeneration;
    if (generatePromptSuggestion === undefined || !(yield* stillWanted)) return;
    const { suggestion } = yield* generatePromptSuggestion({
      cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
      messages,
      modelSelection,
      projectId: thread.projectId,
    }).pipe(
      Effect.provideService(HelperUsageLedger.HelperUsageScope, { threadId, runId: run.id }),
      Effect.provideService(TextGenerators.SendCheck, stillWanted),
    );
    const text = offerablePromptSuggestion(turn, suggestion);
    if (text === null || text.length > MAX_SUGGESTION_CHARS || !(yield* stillWanted)) return;
    yield* sessions.offerPromptSuggestion({ threadId, runId: run.id, text });
  });

  const handle = Effect.fn("PromptSuggestionFallback.handle")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type !== "run.created" && event.type !== "run.updated") return;
    const run = event.payload;
    // A new or changed turn makes a pending prediction stale.
    if (run.status !== "completed") return yield* sample(run.threadId, null);
    // Only the write that completes a run asks: a later one, such as a late checkpoint after a
    // restart, must not pay for the same reply again.
    if (
      event.type !== "run.updated" ||
      run.completedAt === null ||
      !DateTime.Equivalence(event.occurredAt, run.completedAt) ||
      handled.has(run.id)
    ) {
      return;
    }
    handled.add(run.id);
    for (const oldest of handled) {
      if (handled.size <= MAX_REMEMBERED_RUNS) break;
      handled.delete(oldest);
    }
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    if (Option.isNone(settings) || chosenModel(settings.value) === null) return;
    const driver =
      settings.value.providerInstances[run.providerInstanceId]?.driver ?? run.providerInstanceId;
    yield* sample(run.threadId, SELF_SUGGESTING_DRIVERS.has(driver) ? null : predict(run));
  });

  yield* forkParked(Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), handle));
});

/**
 * Predicts the next prompt with the chosen text generator for agents that don't. It asks at most
 * once per finished reply, and only while a client's composer listens for that thread.
 */
export const layer = Layer.effectDiscard(make);
