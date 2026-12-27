import type { OrchestrationV2DomainEvent, ProviderInstanceId } from "@t3tools/contracts";
import { evaluateQuotaGuard, type QuotaObservation } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { autoResumeSource, limitRecoveryCommand } from "./usageLimitRecovery.ts";
import { routineSpan } from "@t3tools/shared/observability";

/** While the quota guard holds a resume, the provider's usage is read again this often. */
const QUOTA_GUARD_RECHECK_MS = 5 * 60 * 1000;

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Without a registry the guard reads no usage, so it holds rather than resume.
  const providers = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const usageOf = (instanceId: ProviderInstanceId | undefined) =>
    instanceId === undefined || Option.isNone(providers)
      ? Effect.undefined
      : providers.value.getProviders.pipe(
          Effect.map((list) => list.find((p) => p.instanceId === instanceId)?.usageLimits),
        );
  /**
   * The batch quota guard, for an unattended resume: a missing or stale reading is read again
   * first (a provider status read, not a model request); anything still not "ok" holds the resume.
   */
  const quotaHold = Effect.fn("UsageLimitRecoveryWorker.quotaHold")(function* (
    instanceId: ProviderInstanceId | undefined,
    percent: number,
  ) {
    // Judged at the time the reading is in hand: the sweep's start is older than a refreshed one.
    const observe = Effect.gen(function* () {
      const usage = yield* usageOf(instanceId);
      return evaluateQuotaGuard(percent, usage, yield* Clock.currentTimeMillis);
    });
    let observed: QuotaObservation = yield* observe;
    if (
      (observed.status === "stale" || observed.status === "unknown") &&
      instanceId !== undefined &&
      Option.isSome(providers)
    ) {
      yield* providers.value.refreshInstance(instanceId).pipe(Effect.ignore);
      observed = yield* observe;
    }
    return observed.status === "ok" ? null : observed;
  });
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  // Keep a disable event even if the switch is turned back on before the next tick.
  let cancellationPending = false;
  yield* forkParked(
    Stream.runForEach(settings.streamChanges, (change) => {
      if (!change.autoResumeLimitedThreads) cancellationPending = true;
      return due.invalidate;
    }),
  );
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const cancelScheduled = cancellationPending || !preferences.autoResumeLimitedThreads;
    cancellationPending = false;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      includePendingResumes: cancelScheduled,
    });
    let acted = false;
    let held = false;
    for (const thread of candidates) {
      const recovery = thread.limitRecovery;
      const automatic =
        recovery?.autoResume &&
        recovery.runId === thread.latestRunId &&
        recovery.resetAt === thread.usageLimitResetAt &&
        autoResumeSource(recovery) === "settings";
      const candidate = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (candidate === null && !(cancelScheduled && automatic)) continue;
      const guard = preferences.autoResumeQuotaPercent ?? null;
      if (
        !(cancelScheduled && automatic) &&
        candidate?.type === "message.dispatch" &&
        guard !== null
      ) {
        const hold = yield* quotaHold(thread.providerInstanceId, guard);
        if (hold !== null) {
          held = true;
          yield* Effect.logInfo("orchestration-v2.limit-recovery.quota-guard-held", {
            threadId: thread.id,
            providerInstanceId: thread.providerInstanceId ?? null,
            guardPercent: guard,
            ...hold,
          });
          continue;
        }
      }
      // A quota refresh or an earlier candidate can outlive the sweep's settings and clock.
      const current = yield* settings.getSettings;
      if (
        automatic &&
        (cancelScheduled || cancellationPending || !current.autoResumeLimitedThreads)
      ) {
        acted = true;
        yield* orchestrator.cancelAutomaticResume(thread.id, recovery).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.cancel-failed", {
              threadId: thread.id,
              cause,
            }),
          ),
        );
        continue;
      }
      if (
        candidate?.type === "message.dispatch" &&
        (current.autoResumeQuotaPercent ?? null) !== guard
      ) {
        yield* due.invalidate;
        break;
      }
      const command = limitRecoveryCommand(
        thread,
        current.autoResumeLimitedThreads,
        yield* Clock.currentTimeMillis,
        current.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(
      readVersion,
      Math.min(wakeAt ?? Infinity, held ? nowMs + QUOTA_GUARD_RECHECK_MS : Infinity),
      nowMs,
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
