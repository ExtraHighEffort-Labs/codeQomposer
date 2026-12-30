import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { Quiescence } from "@t3tools/shared/Quiescence";
import {
  EventId,
  MessageId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  type RunId,
  ThreadId,
  TurnItemId,
  withMessageSenderNote,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  explicitKnowledgeNotes,
  knowledgeQuery,
  knowledgeSteerContext,
} from "../knowledge/KnowledgeDelivery.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { isSlashCommandMessage, withInlineContext } from "./ContextHandoffDelivery.ts";
import * as EventSink from "./EventSink.ts";
import { isLaunchCompletion, withMessageReferences } from "./NotificationMailbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const INTERRUPT_CONFIRMATION_TIMEOUT = "2 seconds";

// Even adapters without reportsSteerAcceptance may emit pending after the call succeeds.
// Only a steer that never went pending can rely on successful run completion alone.
export const awaitSteerAcceptance = Effect.fn("ProviderTurnControlService.awaitSteerAcceptance")(
  function* (
    events: ReturnType<EventSink.EventSinkV2Shape["stream"]>,
    target: {
      runId: RunId;
      attemptId: RunAttemptId | null;
      messageId: MessageId;
      pending: boolean;
    },
  ) {
    let pending = target.pending;
    const outcome = yield* events.pipe(
      Stream.map(({ event }) => {
        if (event.type === "thread.deleted") return false;
        if (event.type === "run.updated" && event.payload.id === target.runId) {
          if (event.payload.activeAttemptId !== target.attemptId) return false;
          if (event.payload.completedAt !== null) {
            return !pending && event.payload.status === "completed";
          }
        }
        if (
          event.type === "turn-item.updated" &&
          event.payload.type === "user_message" &&
          event.payload.messageId === target.messageId
        ) {
          if (event.payload.runId !== target.runId) return false;
          if (event.payload.status !== "pending") return event.payload.status === "completed";
          pending = true;
        }
        return undefined;
      }),
      Stream.filter((result) => result !== undefined),
      Stream.runHead,
    );
    return Option.contains(outcome, true);
  },
  (effect, _events, { runId }) =>
    effect.pipe(
      Effect.catch(() =>
        Effect.logWarning("Could not confirm Knowledge steer delivery.", { runId }).pipe(
          Effect.as(false),
        ),
      ),
    ),
);

export class ProviderTurnControlError extends Schema.TaggedError<ProviderTurnControlError>()(
  "ProviderTurnControlError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["interrupt", "restart", "steer"]),
    providerTurnId: ProviderTurnId,
    turnCompleted: Schema.optional(Schema.Boolean),
    steerDeclined: Schema.optional(Schema.Boolean),
    /** The steer call crossed to the provider and failed without a confirmed ack. */
    deliveryUncertain: Schema.optional(Schema.Boolean),
    /** The provider never confirmed the stop; Force stop is the way out. */
    unresponsive: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isProviderTurnControlError = Schema.is(ProviderTurnControlError);

export interface ProviderTurnControlServiceV2Shape {
  readonly interrupt: (input: {
    readonly subagent?: {
      readonly id: NodeId;
      readonly nativeTaskId: string;
      readonly requestedAt?: DateTime.Utc;
    };
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
  }) => Effect.Effect<
    void | ProviderAdapter.ProviderAdapterSubagentOutcome,
    ProviderTurnControlError
  >;
  readonly steer: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly messageId: MessageId;
    readonly modelSelection?: ModelSelection;
  }) => Effect.Effect<void, ProviderTurnControlError>;
  /** Best effort: a turn that ended or moved sessions picks the selection up when it next starts. */
  readonly applyModelSelection: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<
    void,
    | ProjectionStore.ProjectionStoreV2Error
    | ProviderSessionManager.ProviderSessionManagerV2Error
    | ProviderAdapter.ProviderAdapterError
  >;
  /** Best effort: a provider thread that is no longer live picks the title up when its next turn starts. */
  readonly applyThreadTitle: (input: {
    readonly threadId: ThreadId;
    readonly title: string;
  }) => Effect.Effect<
    void,
    | ProjectionStore.ProjectionStoreV2Error
    | ProviderSessionManager.ProviderSessionManagerV2Error
    | ProviderAdapter.ProviderAdapterError
  >;
  readonly interruptAndAwaitTerminal: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly replacementProviderSessionId?: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly interruptedAttemptId: RunAttemptId;
  }) => Effect.Effect<void, ProviderTurnControlError>;
}

export class ProviderTurnControlServiceV2 extends Context.Service<
  ProviderTurnControlServiceV2,
  ProviderTurnControlServiceV2Shape
>()("t3/orchestration-v2/ProviderTurnControlService/ProviderTurnControlServiceV2") {}

export const layer: Layer.Layer<
  ProviderTurnControlServiceV2,
  never,
  | EventSink.EventSinkV2
  | McpAppModelContext.McpAppModelContext
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
> = Layer.effect(
  ProviderTurnControlServiceV2,
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const mcpAppModelContext = yield* McpAppModelContext.McpAppModelContext;
    const knowledge = yield* Effect.serviceOption(KnowledgeVaultService.KnowledgeVaultService);
    const roles = yield* Effect.serviceOption(RoleStore);
    const scope = yield* Effect.scope;

    const steerKnowledge = Effect.fn("ProviderTurnControlService.steerKnowledge")(function* (
      message: OrchestrationV2ConversationMessage,
      run: OrchestrationV2Run,
      reportsAcceptance: boolean,
    ) {
      const selection = message.context?.knowledge;
      if (
        !selection ||
        Option.isNone(knowledge) ||
        message.context?.guest ||
        isSlashCommandMessage(message)
      )
        return;
      const include = explicitKnowledgeNotes(selection);
      if (!include.length) return;
      const { threadId, id: runId } = run;
      const { projectId, lineage } = yield* projections.getThread(threadId);
      if (lineage.swarmReview) return;
      // An unreadable role only withholds its memory. The steer itself still goes through.
      const role = Option.isSome(roles)
        ? yield* roles.value
            .forThread({ projectId, threadId })
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      const lookup = yield* knowledge.value.lookup({
        projectId,
        query: knowledgeQuery(message.text),
        selection: { include, exclude: selection.exclude },
        ...(role ? { roleId: role.id } : {}),
      });
      const delivery = knowledgeSteerContext(lookup, include);
      if (!delivery) return;
      const save = knowledge.value.recordTurn(
        { projectId, threadId },
        { ...delivery.receipt, runId },
      );
      // A receipt can race the call. Replay from before submission without blocking Stop or another steer.
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      const submitted = awaitSteerAcceptance(eventSink.stream({ threadId, afterSequence }), {
        runId,
        attemptId: run.activeAttemptId,
        messageId: message.id,
        pending: reportsAcceptance,
      }).pipe(
        Effect.flatMap((accepted) => (accepted ? save : Effect.void)),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
      return { text: delivery.text, submitted };
    });

    const load = Effect.fn("ProviderTurnControlService.load")(function* (input: {
      readonly threadId: ThreadId;
      readonly providerSessionId: ProviderSessionId;
      readonly replacementProviderSessionId?: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly operation: "interrupt" | "restart" | "steer";
      readonly messageId?: MessageId;
    }) {
      const context = yield* projections.getProviderControlContext(input.threadId, input);
      const { providerThread, providerTurn } = context;
      const targetsRecordedSession = providerThread?.providerSessionId === input.providerSessionId;
      const targetsCommittedReplacement =
        input.operation === "restart" &&
        input.replacementProviderSessionId !== undefined &&
        providerThread?.providerSessionId === input.replacementProviderSessionId;
      if (
        providerThread === undefined ||
        providerTurn === undefined ||
        (!targetsRecordedSession && !targetsCommittedReplacement) ||
        providerTurn.providerThreadId !== providerThread.id
      ) {
        return yield* new ProviderTurnControlError({
          threadId: input.threadId,
          operation: input.operation,
          providerTurnId: input.providerTurnId,
          cause: "The recorded provider execution target is no longer valid.",
        });
      }
      // A restart-session command commits the replacement binding before its
      // process-bound effect runs. The old live runtime must still receive
      // the interrupt, but only when the projection matches the exact
      // replacement captured by that same durable effect.
      const interruptProviderThread = targetsRecordedSession
        ? providerThread
        : { ...providerThread, providerSessionId: input.providerSessionId };
      const continuingRun =
        input.operation === "steer" &&
        context.run?.status === "running" &&
        context.run.activeAttemptId === providerTurn.runAttemptId;
      if (providerTurn.status !== "running" && !continuingRun) {
        if (input.operation === "steer") {
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "steer",
            providerTurnId: input.providerTurnId,
            turnCompleted: providerTurn.status === "completed",
            cause: "The provider turn ended before the steering message was delivered.",
          });
        }
        return {
          context,
          providerThread: interruptProviderThread,
          providerTurn,
          session: Option.none(),
        };
      }
      const session = yield* sessions.get(input.providerSessionId);
      if (Option.isNone(session)) {
        // Interrupt/restart against a already-released session must not fail
        // the durable effect (and retry 5x). The turn may still look running
        // in projection until recovery/finalization; there is no live adapter
        // to interrupt.
        if (input.operation === "interrupt" || input.operation === "restart") {
          yield* Effect.logWarning(
            "Provider interrupt/restart found no live session; treating as already stopped",
            {
              threadId: input.threadId,
              operation: input.operation,
              providerSessionId: input.providerSessionId,
              providerTurnId: input.providerTurnId,
              providerTurnStatus: providerTurn.status,
            },
          );
          return {
            context,
            providerThread: interruptProviderThread,
            providerTurn,
            session: Option.none(),
          };
        }
        return yield* new ProviderTurnControlError({
          threadId: input.threadId,
          operation: input.operation,
          providerTurnId: input.providerTurnId,
          cause: `Provider session ${input.providerSessionId} is not active.`,
        });
      }
      return { context, providerThread: interruptProviderThread, providerTurn, session };
    });

    const quiescence = yield* Quiescence;

    const awaitSettled = Effect.fn("ProviderTurnControlService.awaitSettled")(function* (
      threadId: ThreadId,
      target: ProjectionStore.ProjectionProviderControlTarget,
    ) {
      const isSettled = projections
        .getProviderControlContext(threadId, target)
        .pipe(
          Effect.map(
            ({ providerTurn, attempt }) =>
              providerTurn?.status !== "running" && attempt?.status !== "running",
          ),
        );
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      if (yield* isSettled) return;
      yield* quiescence.waiting(
        eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" || event.type === "run-attempt.updated",
          ),
          Stream.mapEffect(() => isSettled),
          Stream.takeUntil((settled) => settled),
          Stream.runDrain,
        ),
      );
    });

    return ProviderTurnControlServiceV2.of({
      applyModelSelection: Effect.fn("ProviderTurnControlService.applyModelSelection")(
        function* (input) {
          const { providerThread, providerTurn } = yield* projections.getRunningTurnContext(
            input.threadId,
          );
          if (
            providerThread?.id !== input.providerThreadId ||
            providerThread.providerSessionId !== input.providerSessionId ||
            providerTurn === undefined
          ) {
            return;
          }
          const session = yield* sessions.get(input.providerSessionId);
          if (Option.isNone(session) || session.value.applyModelSelection === undefined) return;
          yield* session.value.applyModelSelection({
            providerThread,
            modelSelection: input.modelSelection,
          });
        },
      ),
      applyThreadTitle: Effect.fn("ProviderTurnControlService.applyThreadTitle")(function* (input) {
        const { thread, providerThreads } = yield* projections.getThreadRecords(input.threadId, [
          "providerThreads",
        ]);
        const providerThread = providerThreads.find(
          (candidate) => candidate.id === thread.activeProviderThreadId,
        );
        if (!providerThread?.providerSessionId) return;
        const session = yield* sessions.get(providerThread.providerSessionId);
        if (Option.isNone(session) || session.value.applyThreadTitle === undefined) return;
        yield* session.value.applyThreadTitle({ providerThread, title: input.title });
      }),
      interrupt: Effect.fn("ProviderTurnControlService.interrupt")(
        function* (input) {
          const loaded = yield* load({ ...input, operation: "interrupt" });
          const session = Option.isSome(loaded.session)
            ? loaded.session
            : yield* sessions.get(input.providerSessionId);
          if (Option.isNone(session)) {
            if (input.subagent !== undefined) {
              return yield* new ProviderTurnControlError({
                threadId: input.threadId,
                operation: "interrupt",
                providerTurnId: input.providerTurnId,
                cause: "No live provider session can confirm this subagent's outcome.",
              });
            }
            return;
          }
          if (input.subagent !== undefined) {
            if (session.value.stopSubagent === undefined) {
              return yield* new ProviderTurnControlError({
                threadId: input.threadId,
                operation: "interrupt",
                providerTurnId: input.providerTurnId,
                cause: "The provider does not support stopping a native subagent.",
              });
            }
            return yield* session.value.stopSubagent({
              providerThread: loaded.providerThread,
              nativeTaskId: input.subagent.nativeTaskId,
              ...(input.subagent.requestedAt === undefined
                ? {}
                : { requestedAt: input.subagent.requestedAt }),
            });
          }
          // Settled turns still reach adapters, which alone know whether background work remains.
          yield* session.value
            .interruptTurn({
              providerThread: loaded.providerThread,
              providerTurnId: loaded.providerTurn.id,
              requestRuntimeRestart: true,
            })
            .pipe(
              Effect.catchTags({
                ProviderAdapterInterruptTimeoutError: (cause) =>
                  Effect.fail(
                    new ProviderTurnControlError({
                      threadId: input.threadId,
                      operation: "interrupt",
                      providerTurnId: input.providerTurnId,
                      unresponsive: true,
                      cause,
                    }),
                  ),
              }),
            );
          if (loaded.providerTurn.status === "running") {
            // Let native terminal ingestion finalize the attempt before the Stop follow-up repairs it.
            const { runAttemptId } = loaded.providerTurn;
            yield* awaitSettled(input.threadId, {
              providerThreadId: input.providerThreadId,
              providerTurnId: input.providerTurnId,
              ...(runAttemptId === null ? {} : { attemptId: runAttemptId }),
            }).pipe(Effect.timeoutOption(INTERRUPT_CONFIRMATION_TIMEOUT));
          }
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderTurnControlError(cause)
                ? cause
                : new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "interrupt",
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
            ),
          ),
      ),
      interruptAndAwaitTerminal: Effect.fn("ProviderTurnControlService.interruptAndAwaitTerminal")(
        function* (input) {
          const loaded = yield* load({ ...input, operation: "restart" });
          if (Option.isNone(loaded.session)) {
            // Without a live adapter, no terminal event can arrive; proceed to detach/start without polling.
            if (loaded.providerTurn.status === "running") {
              yield* Effect.logWarning(
                "Provider restart interrupt skipped; no live session for a still-projected running turn",
                {
                  threadId: input.threadId,
                  providerSessionId: input.providerSessionId,
                  providerTurnId: input.providerTurnId,
                },
              );
            }
            return;
          }

          yield* loaded.session.value.interruptTurn({
            providerThread: loaded.providerThread,
            providerTurnId: loaded.providerTurn.id,
          });

          const settled = yield* awaitSettled(input.threadId, {
            providerThreadId: input.providerThreadId,
            providerTurnId: input.providerTurnId,
            attemptId: input.interruptedAttemptId,
          }).pipe(Effect.timeoutOption(INTERRUPT_CONFIRMATION_TIMEOUT));
          if (Option.isSome(settled)) return;
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "restart",
            providerTurnId: input.providerTurnId,
            cause: `Provider turn ${input.providerTurnId} did not terminalize before restart.`,
          });
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderTurnControlError(cause)
                ? cause
                : new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "restart",
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
            ),
          ),
      ),
      steer: Effect.fn("ProviderTurnControlService.steer")(
        function* (input) {
          const context = yield* projections.getProviderControlContext(input.threadId, input);
          const ownership = context.message?.delegatedCompletion;
          if (ownership !== undefined) {
            const projection = yield* projections.getThreadRecords(input.threadId, ["runs"], {
              runIds: [ownership.parentRunId],
            });
            const cohort = projection.runs.find(
              (run) => run.id === ownership.parentRunId,
            )?.delegatedCompletion;
            if (
              cohort?.disposition !== "open" ||
              cohort.delivery?.messageId !== input.messageId ||
              cohort.delivery.generation !== ownership.generation ||
              cohort.delivery.taskIds.length === 0
            )
              return;
          }
          const loaded = yield* load({ ...input, operation: "steer" });
          if (Option.isNone(loaded.session)) return;
          const { message: storedMessage, run } = loaded.context;
          if (storedMessage === undefined || run === undefined) {
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "steer",
              providerTurnId: input.providerTurnId,
              cause: "The persisted steering message or target run is missing.",
            });
          }
          const message = withMessageReferences(storedMessage, loaded.session.value, false);
          const delivery = yield* steerKnowledge(
            storedMessage,
            run,
            loaded.session.value.reportsSteerAcceptance === true,
          );
          const text = withMessageSenderNote(
            message,
            projectComposerContextForProvider({
              text: message.text,
              records: message.context?.records ?? [],
            }),
          );
          const appContext = yield* McpAppModelContext.forProvider(
            mcpAppModelContext,
            input.threadId,
          );
          const submitted = yield* loaded.session.value
            .steerTurn({
              threadId: input.threadId,
              runId: run.id,
              providerThread: loaded.providerThread,
              providerTurnId: loaded.providerTurn.id,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(appContext.length === 0 ? {} : { appContext }),
              ...(isLaunchCompletion(storedMessage) ? { requeuedIfUnread: true } : {}),
              message: {
                messageId: message.id,
                text: withInlineContext(delivery?.text ?? "", text),
                attachments: message.attachments,
                createdBy: message.createdBy,
                creationSource: message.creationSource,
                ...(message.scheduledTaskId === undefined
                  ? {}
                  : { scheduledTaskId: message.scheduledTaskId }),
                ...(message.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: message.senderThreadId }),
              },
            })
            .pipe(
              Effect.as(true),
              Effect.catchTags({
                ProviderAdapterSteerDeclinedError: (cause) =>
                  Effect.fail(
                    new ProviderTurnControlError({
                      threadId: input.threadId,
                      operation: "steer",
                      providerTurnId: input.providerTurnId,
                      steerDeclined: true,
                      cause,
                    }),
                  ),
              }),
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.gen(function* () {
                    const existing = Option.getOrUndefined(Cause.findErrorOption(cause));
                    if (isProviderTurnControlError(existing)) return yield* existing;
                    const current = yield* projections
                      .getProviderControlContext(input.threadId, input)
                      .pipe(Effect.catchCause(() => Effect.undefined));
                    const status = current?.providerTurn?.status;
                    if (status === "completed") {
                      return yield* new ProviderTurnControlError({
                        threadId: input.threadId,
                        operation: "steer",
                        providerTurnId: input.providerTurnId,
                        turnCompleted: true,
                        cause: Cause.squash(cause),
                      });
                    }
                    // An unread launch notice goes out as the next turn, so the user has nothing to resend.
                    if (isLaunchCompletion(storedMessage)) {
                      yield* Effect.logWarning("Launch notice waits for the next turn", {
                        threadId: input.threadId,
                        runId: run.id,
                        messageId: message.id,
                        cause,
                      });
                      return;
                    }
                    const now = yield* DateTime.now;
                    const noticeEvents: Array<OrchestrationV2DomainEvent> = [];
                    const pendingSteerItem = (yield* projections
                      .getThreadRecords(input.threadId, ["turnItems"], {
                        turnItemTypes: ["user_message"],
                        turnItemStatuses: ["pending"],
                        turnItemRunIds: [run.id],
                      })
                      .pipe(
                        Effect.catchCause(() => Effect.succeed({ turnItems: [] })),
                      )).turnItems.find(
                      (item) =>
                        item.type === "user_message" &&
                        item.messageId === message.id &&
                        (item.inputIntent === "steer" ||
                          item.inputIntent === "promoted_queued_to_steer"),
                    );
                    if (pendingSteerItem !== undefined) {
                      noticeEvents.push({
                        id: EventId.make(
                          `event:steer-delivery-unconfirmed-cancel:${run.id}:${message.id}`,
                        ),
                        type: "turn-item.updated",
                        threadId: input.threadId,
                        runId: run.id,
                        ...(pendingSteerItem.nodeId === null
                          ? {}
                          : { nodeId: pendingSteerItem.nodeId }),
                        providerInstanceId: run.providerInstanceId,
                        occurredAt: now,
                        payload: {
                          ...pendingSteerItem,
                          status: "cancelled",
                          completedAt: now,
                          updatedAt: now,
                        },
                      });
                    }
                    noticeEvents.push({
                      id: EventId.make(`event:steer-delivery-unconfirmed:${run.id}:${message.id}`),
                      type: "turn-item.updated",
                      threadId: input.threadId,
                      runId: run.id,
                      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: now,
                      payload: {
                        id: TurnItemId.make(
                          `turn-item:${run.id}:steer-delivery-unconfirmed:${message.id}`,
                        ),
                        threadId: input.threadId,
                        runId: run.id,
                        nodeId: run.rootNodeId,
                        providerThreadId: loaded.providerThread.id,
                        providerTurnId: loaded.providerTurn.id,
                        nativeItemRef: null,
                        parentItemId: null,
                        ordinal: 0,
                        type: "system_notice",
                        status: "completed",
                        title: "Steer delivery not confirmed",
                        message: `The provider did not confirm receiving your steer before the delivery failed. It may or may not have been delivered. Check the response before resending: "${message.text}"`,
                        startedAt: now,
                        completedAt: now,
                        updatedAt: now,
                      },
                    });
                    yield* eventSink.write({ events: noticeEvents }).pipe(
                      Effect.catchCause((writeCause) =>
                        Effect.logWarning("Failed to record unconfirmed steer delivery notice", {
                          threadId: input.threadId,
                          runId: run.id,
                          messageId: message.id,
                          cause: writeCause,
                        }),
                      ),
                    );
                    return yield* new ProviderTurnControlError({
                      threadId: input.threadId,
                      operation: "steer",
                      providerTurnId: input.providerTurnId,
                      turnCompleted: false,
                      deliveryUncertain: true,
                      cause: Cause.squash(cause),
                    });
                  }),
              ),
            );
          if (submitted && delivery) yield* delivery.submitted;
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderTurnControlError(cause)
                ? cause
                : new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "steer",
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
            ),
          ),
      ),
    });
  }),
);
