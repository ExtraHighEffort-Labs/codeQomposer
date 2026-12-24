import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskId,
  TurnItemId,
} from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as PromptSuggestionFallback from "../src/orchestration-v2/PromptSuggestionFallback.ts";
import * as ThreadViewers from "../src/orchestration-v2/ThreadViewers.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as TextGenerators from "../src/textGeneration/TextGenerators.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Provider Sessions", () => {
  it.effect("asks the text generator for a next prompt only for agents that don't", () => {
    const generator = ProviderInstanceId.make("router");
    const asked: Array<{ readonly thread: string; readonly sent: ReadonlyArray<string> }> = [];
    let held: Deferred.Deferred<void> | undefined;
    // What the runner would be told once its credentials are resolved.
    const mayStillSend: Array<boolean> = [];
    const composer = Scope.makeUnsafe();
    const story = Story.make({
      name: "prompt-suggestion-fallback",
      // A steer the provider refuses.
      failedEffects: ["provider-turn.steer"],
      providers: {
        cursor: { driver: "cursor", supportsResumeTurn: true },
        claudeAgent: { driver: "claudeAgent" },
        acp: { driver: "acpRegistry" },
      },
      settings: {
        promptSuggestionsEnabled: true,
        promptSuggestionModelSelection: { instanceId: generator, model: "small" },
        textGenerators: {
          [generator]: {
            kind: "openaiCompatible",
            label: "Router",
            baseUrl: "https://api.test/v1",
            apiKey: "",
            enabled: true,
          },
        },
      },
      textGeneration: {
        generatePromptSuggestion: ({ messages }) =>
          Effect.suspend(() => {
            const sent = messages.map((message) => message.text);
            asked.push({ thread: sent[0]!, sent });
            const wait = held === undefined ? Effect.void : Deferred.await(held);
            return Effect.gen(function* () {
              yield* wait;
              mayStillSend.push(yield* yield* TextGenerators.SendCheck);
              return { suggestion: "Yes, run them" };
            });
          }),
      },
    });
    const claude = Thread.ref("suggest-claude");
    const own = Thread.ref("suggest-own");
    const failed = Thread.ref("suggest-failed");
    const stopped = Thread.ref("suggest-stopped");
    const followedUp = Thread.ref("suggest-followed-up");
    const unopened = Thread.ref("suggest-unopened");
    const due = Thread.ref("suggest-due");
    const history = Thread.ref("suggest-history");
    const resumed = Thread.ref("suggest-resumed");
    const switched = Thread.ref("suggest-switched");
    const closed = Thread.ref("suggest-closed");
    const refused = Thread.ref("suggest-refused");
    const stoppedLate = Thread.ref("suggest-stopped-late");
    const late = Thread.ref("suggest-late");
    const begin = (threadId: typeof due, instanceId: string, prompt: string) => [
      Story.when(
        Thread.create(threadId, {
          modelSelection: {
            instanceId: ProviderInstanceId.make(instanceId),
            model: "test-model",
          },
        }),
      ),
      Story.when(Thread.send(threadId, prompt)),
      ...Story.turnStarts(threadId, prompt),
    ];
    const finish = (threadId: typeof due, reply = "Done. Run the tests?") => [
      Story.emit(Provider.assistantMessage(threadId, reply)),
      Story.emit(Provider.turnCompleted(threadId)),
    ];
    const askedThreads = (...threads: ReadonlyArray<string>) =>
      Story.projection(due, () =>
        assert.deepEqual(
          asked.map((request) => request.thread),
          threads,
        ),
      );
    const holdAnswers = Story.run(
      "answers are held",
      Effect.sync(() => {
        held = Deferred.makeUnsafe<void>();
      }),
    );
    return story(
      ...[claude, own, failed, stopped, followedUp, history, resumed, switched, refused, due].map(
        Story.view,
      ),

      begin(claude, "claudeAgent", "claude prompt"),
      finish(claude),
      begin(own, "acp", "own prompt"),
      finish(own),
      Story.emit(Provider.promptSuggestion(own, "From the agent")),
      Story.promptSuggestion(own, "From the agent"),
      begin(failed, "cursor", "failed prompt"),
      Story.emit(Provider.turnFailed(failed, { message: "boom" })),
      begin(stopped, "cursor", "stopped prompt"),
      Story.when(Thread.interrupt(stopped)),
      Story.turnInterrupts(stopped),
      // The next prompt is sent before this reply's suggestion is due.
      begin(followedUp, "cursor", "followed-up prompt"),
      finish(followedUp),
      Story.when(Thread.send(followedUp, "sent right away")),
      Story.turnStarts(followedUp, "sent right away"),
      // No client has this one open yet.
      begin(unopened, "cursor", "unopened prompt"),
      finish(unopened),
      Story.run(
        "Inbox shows the unopened one",
        Effect.flatMap(ThreadViewers.ThreadViewers, (viewers) => viewers.view(unopened)),
      ),
      // The agent that suggested once is not paid for again, even when it stays silent.
      Story.when(Thread.send(own, "own follow-up")),
      Story.turnStarts(own, "own follow-up"),
      finish(own),
      // What was cleared, what a schedule asked for and what was never delivered stays here.
      begin(history, "cursor", "cleared prompt"),
      finish(history, "cleared reply"),
      Story.when(Thread.send(history, "fresh prompt", { freshContext: true })),
      Story.turnStarts(history, "fresh prompt"),
      finish(history, "fresh reply"),
      Story.when(
        Thread.send(history, "scheduled prompt", {
          scheduledTaskId: ScheduledTaskId.make("nightly"),
        }),
      ),
      Story.turnStarts(history),
      finish(history, "scheduled reply"),
      Story.when(Thread.send(history, "kept prompt")),
      Story.turnStarts(history, "kept prompt"),
      Story.when(Thread.queue(history, "cancelled prompt")),
      Story.when(Thread.cancelQueued(history)),
      finish(history, "kept reply"),
      // Resuming a failed turn is not a send that gets a prediction.
      begin(resumed, "cursor", "interrupted prompt"),
      Story.emit(Provider.turnRunning(resumed)),
      Story.emit(Provider.turnInterrupted(resumed)),
      Story.when(Thread.continue(resumed)),
      Story.call(Provider.resumeTurn, { threadId: resumed }),
      Story.succeed(Provider.resumeTurn),
      Story.emit(Provider.turnRunning(resumed)),
      finish(resumed),
      // A steer the provider refused, or never answered for, stays on this side.
      begin(refused, "cursor", "kept before"),
      finish(refused, "reply before"),
      Story.when(Thread.send(refused, "steered turn")),
      Story.turnStarts(refused, "steered turn"),
      Story.when(Thread.steer(refused, "refused steer")),
      Story.call(Provider.steerTurn, { threadId: refused, text: "refused steer" }),
      Story.fail(Provider.steerTurn, Provider.steerError("delivery failed")),
      finish(refused, "steered reply"),
      Story.when(Thread.send(refused, "kept after")),
      Story.turnStarts(refused, "kept after"),
      finish(refused, "reply after"),
      Story.advance("2 seconds"),
      Story.when(Thread.send(refused, "unanswered turn")),
      Story.turnStarts(refused, "unanswered turn"),
      Story.when(Thread.steer(refused, "unanswered steer")),
      Story.call(Provider.steerTurn, { threadId: refused, text: "unanswered steer" }),
      finish(refused, "unanswered reply"),
      Story.advance("2 seconds"),
      Story.succeed(Provider.steerTurn),
      begin(due, "cursor", "due prompt"),
      finish(due),
      Story.advance("2 seconds"),
      Story.promptSuggestion(due, "Yes, run them"),
      Story.promptSuggestion(claude, null),
      Story.projection(due, () =>
        assert.deepEqual(
          asked.map((request) => request.sent),
          [
            ["fresh prompt", "fresh reply", "kept prompt", "kept reply"],
            ["kept before", "reply before", "kept after", "reply after"],
            ["due prompt", "Done. Run the tests?"],
          ],
        ),
      ),

      // Opening the other conversation asks for its reply, once.
      Story.view(unopened),
      Story.advance("2 seconds"),
      Story.promptSuggestion(unopened, "Yes, run them"),
      Story.advance("1 minute"),
      askedThreads("fresh prompt", "kept before", "due prompt", "unopened prompt"),

      // An answer on its way is dropped when the choice changes or the composer closes.
      holdAnswers,
      begin(switched, "cursor", "switched prompt"),
      finish(switched),
      Story.advance("2 seconds"),
      Story.run(
        "another model is chosen, then the first answers",
        Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({
            promptSuggestionModelSelection: { instanceId: generator, model: "other" },
            promptSuggestionGeneratorSeen: {
              kind: "openaiCompatible",
              baseUrl: "https://api.test/v1",
            },
          });
          yield* Deferred.succeed(held!, undefined);
        }),
      ),
      Story.promptSuggestion(switched, null),
      holdAnswers,
      Story.run(
        "a composer opens",
        Effect.flatMap(ThreadViewers.ThreadViewers, (viewers) =>
          viewers
            .view(PromptSuggestionFallback.promptSuggestionListenerKey(closed))
            .pipe(Scope.provide(composer)),
        ),
      ),
      begin(closed, "cursor", "closed prompt"),
      finish(closed),
      Story.advance("2 seconds"),
      Story.run(
        "the composer closes, then the answer arrives",
        Effect.suspend(() =>
          Scope.close(composer, Exit.void).pipe(Effect.andThen(Deferred.succeed(held!, undefined))),
        ),
      ),
      Story.promptSuggestion(closed, null),
      // Stop can still reach a finished run while its checkpoint is captured.
      holdAnswers,
      Story.view(stoppedLate),
      begin(stoppedLate, "cursor", "late stop prompt"),
      finish(stoppedLate),
      Story.advance("2 seconds"),
      Story.run(
        "a stop request lands, then the answer arrives",
        Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const sink = yield* EventSink.EventSinkV2;
          const { runs, turnItems } = yield* projections.getThreadRecords(stoppedLate, [
            "runs",
            "turnItems",
          ]);
          const run = runs.at(-1)!;
          const last = turnItems.at(-1)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("late-stop"),
                type: "turn-item.updated",
                threadId: stoppedLate,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("late-stop"),
                  threadId: stoppedLate,
                  runId: run.id,
                  nodeId: run.rootNodeId,
                  providerThreadId: last.providerThreadId ?? null,
                  providerTurnId: last.providerTurnId ?? null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: last.ordinal + 1,
                  status: "completed",
                  title: null,
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "run_interrupt_request",
                  message: "Stop",
                },
              },
            ],
          });
          yield* Deferred.succeed(held!, undefined);
        }),
      ),
      Story.promptSuggestion(stoppedLate, null),
      // A composer that opens half an hour later is not paid for.
      begin(late, "cursor", "late prompt"),
      finish(late),
      Story.advance("31 minutes"),
      Story.view(late),
      Story.advance("2 seconds"),
      Story.run(
        "only answers still wanted may be sent",
        Effect.sync(() => {
          // In order: history, refused, due, unopened, then the switched, closed and stopped ones.
          assert.deepEqual(mayStillSend, [true, true, true, true, false, false, false]);
        }),
      ),

      // A restarted server sees a late write of a finished run, such as its checkpoint.
      Story.run(
        "the reactor starts again",
        Layer.build(Layer.fresh(PromptSuggestionFallback.layer)).pipe(
          Effect.provide(FileSystem.layerNoop({})),
        ),
      ),
      Story.run(
        "a late checkpoint is stored",
        Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const sink = yield* EventSink.EventSinkV2;
          const { runs } = yield* projections.getThreadRecords(due, ["runs"]);
          const run = runs.at(-1)!;
          yield* sink.write({
            events: [
              {
                id: EventId.make("late-checkpoint"),
                type: "run.updated",
                threadId: due,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: yield* DateTime.now,
                payload: run,
              },
            ],
          });
        }),
      ),
      Story.advance("2 seconds"),
      askedThreads(
        "fresh prompt",
        "kept before",
        "due prompt",
        "unopened prompt",
        "switched prompt",
        "closed prompt",
        "late stop prompt",
      ),
    );
  });

  it.effect("resumes a thread natively again after its next turn start fails", () => {
    const story = Story.make({
      name: "session-resume-after-start-failure",
      providers: {
        codex: { driver: "codex", scriptResumeThread: true },
      },
    });
    const t1 = Thread.ref("resume-after-start-fail");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),

      // Second turn fails to start without closing the session; third turn must resume natively again.
      Story.when(Thread.send(t1, "second")),
      Story.call(Provider.startTurn, { threadId: t1, text: "second" }),
      Story.fail(Provider.startTurn, Provider.startError("transient start failure")),
      Story.runs(t1, ["completed", "failed"]),

      Story.when(Thread.send(t1, "third")),
      Story.call(Provider.resumeThread, { threadId: t1 }),
      Story.succeed(Provider.resumeThread),
      Story.call(Provider.startTurn, { threadId: t1, text: /third/ }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "failed", "completed"]),
    );
  });

  it.effect("fails a turn whose provider retry stalls past 15 minutes plus retry delay", () => {
    const story = Story.make({ name: "session-retry-stall" });
    const t1 = Thread.ref("retry-stall");
    const t2 = Thread.ref("retry-stall-other");
    const failure = makeProviderFailure({
      message: "Rate limit exceeded",
      code: "rate_limited",
      class: "usage_limit",
      retryable: true,
    });
    const retry = { attempt: 2, maxAttempts: 5, retryDelayMs: 60_000 };
    return story(
      Story.runningTurn(t1, "first"),
      Story.runningTurn(t2, "sibling"),
      Story.emit(
        Provider.turnItem(t1, {
          id: "retry-1",
          type: "error",
          status: "running",
          failure,
          retry,
        }),
      ),

      // 15 minutes is still within the 15m + 60s stall window.
      Story.advance("15 minutes"),
      // Activity on t1 proves the provider is alive and resets the stall window.
      Story.emit(
        Provider.turnItem(t1, {
          id: "compaction-1",
          type: "compaction",
          driver: ProviderDriverKind.make("codex"),
          status: "running",
        }),
      ),
      Story.advance("1 minute"),
      // Activity on another thread does not reset t1's stall window.
      Story.emit(
        Provider.turnItem(t2, {
          id: "compaction-other",
          type: "compaction",
          driver: ProviderDriverKind.make("codex"),
          status: "running",
        }),
      ),
      Story.advance("15 minutes"),
      // Crossing 15m + 60s triggers the watchdog interrupt and fails the stalled turn.
      Story.advance("1 minute"),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(
        Provider.turnItem(t1, {
          id: "retry-1",
          type: "error",
          status: "interrupted",
          failure,
          retry,
        }),
      ),
      Story.emit(Provider.noWait(Provider.turnInterrupted(t1))),
      Story.emit(Provider.turnCompleted(t2)),

      Story.runs(t1, ["failed"]),
      Story.runs(t2, ["completed"]),
      Story.projection(t1, (p) => {
        const errorItem = p.turnItems.find((item) => item.type === "error");
        assert.isDefined(errorItem);
        assert.equal(errorItem.status, "failed");
        assert.equal(errorItem.failure.code, "rate_limited");
        assert.equal(errorItem.failure.retryable, false);
        assert.deepEqual(errorItem.retry, retry);
      }),
    );
  });
});
