import type { ThreadUndoPlacement } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import type { AsyncResult } from "effect/reactivity";

import type { EnvironmentThreadShell } from "./shell.ts";
import { effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";

// Shared across hook instances so sidebar, header and menu actions invalidate each other.
const currentActions = new Map<string, symbol>();
const listeners = new Set<() => void>();
let actionSequence = 0;

/** Monotonic token captured when an undoable action starts so slower batches cannot replace newer notices. */
export function nextSequence(): number {
  actionSequence += 1;
  return actionSequence;
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify() {
  for (const listener of listeners) listener();
}

export function begin(kind: string, threadKey: string) {
  const key = JSON.stringify([kind, threadKey]);
  const token = Symbol();
  currentActions.set(key, token);
  notify();
  const isCurrent = () => currentActions.get(key) === token;
  return {
    isCurrent,
    finish: () => {
      if (isCurrent()) {
        currentActions.delete(key);
        notify();
      }
    },
  };
}

export function invalidate(kind: string, threadKey: string) {
  currentActions.delete(JSON.stringify([kind, threadKey]));
  notify();
}

// Acknowledging an older request must not retire claims that began while it was pending.
export function captureInvalidation(threadKey: string, kinds: readonly string[]) {
  const claims = kinds.map((kind) => {
    const key = JSON.stringify([kind, threadKey]);
    return [key, currentActions.get(key)] as const;
  });
  return () => {
    let changed = false;
    for (const [key, token] of claims) {
      if (token !== undefined && currentActions.get(key) === token) {
        currentActions.delete(key);
        changed = true;
      }
    }
    if (changed) notify();
  };
}

export type ThreadUndoStep =
  | { readonly action: "unsettle"; readonly restoreUnsettledAt?: string | null }
  | { readonly action: "unsnooze" }
  /** `orderKey: null` restores a pin saved without a manual order; omitted pins at the top. */
  | { readonly action: "pin"; readonly orderKey?: string | null }
  | { readonly action: "reorderActive"; readonly orderKey: string }
  | { readonly action: "snooze"; readonly snoozedUntil: string };

export type ThreadUndoPlan = readonly [ThreadUndoStep, ...ThreadUndoStep[]];

export type ExpectedPlacement =
  | { action: "settle"; before: EnvironmentThreadShell | null }
  | { action: "snooze"; until: string }
  | { action: "unpin"; before: EnvironmentThreadShell | null };

export type UndoGuard = { readonly expectedPlacement?: ThreadUndoPlacement };

export function guardPlacement(
  read: () => EnvironmentThreadShell | null | undefined,
  expected: ExpectedPlacement,
  pending: () => boolean,
) {
  const accepted = read();
  // Optimistic and queued-offline wall clocks are replaced by the host's clock once it answers.
  const timestamp = expected.action === "settle" ? accepted?.settledAt : accepted?.snoozedAt;
  const checkTime = timestamp != null && !pending();
  const matches = (current: EnvironmentThreadShell, step: ThreadUndoStep) => {
    if (expected.action === "snooze") {
      return (
        current.snoozedUntil != null &&
        Date.parse(current.snoozedUntil) === Date.parse(expected.until) &&
        (!checkTime || current.snoozedAt === timestamp)
      );
    }
    if (step.action === "unsettle") {
      return (
        current.settledOverride === "settled" &&
        current.pinnedAt == null &&
        current.snoozedUntil == null &&
        (!checkTime || current.settledAt === timestamp)
      );
    }
    if (current.settledOverride === "settled") return false;
    if (expected.action === "unpin" && step.action === "pin") {
      return (
        current.pinnedAt == null &&
        current.snoozedUntil === expected.before?.snoozedUntil &&
        current.snoozedAt === expected.before?.snoozedAt &&
        current.activeOrderKey === expected.before?.activeOrderKey &&
        current.unsettledAt === expected.before?.unsettledAt
      );
    }
    // Re-read after every await. A later pin or snooze can land during the unsettle.
    const restoredOrder =
      step.action === "pin" && expected.action === "settle"
        ? expected.before?.activeOrderKey
        : null;
    return (
      current.snoozedUntil == null &&
      (step.action === "snooze" ||
        (current.pinnedAt == null &&
          (current.activeOrderKey == null || current.activeOrderKey === restoredOrder)))
    );
  };
  return (step: ThreadUndoStep) => {
    const current = read();
    if (!current || current.archivedAt != null || !matches(current, step)) return false;
    // Send the same row we checked. Only the host can catch changes during dispatch.
    const optimistic = pending();
    const expectedPlacement: ThreadUndoPlacement = {
      settledOverride: current.settledOverride,
      unsettledAt: current.unsettledAt,
      snoozedUntil: current.snoozedUntil,
      pinned: current.pinnedAt != null,
      pinOrderKey: current.pinOrderKey,
      activeOrderKey: current.activeOrderKey,
      ...(optimistic
        ? {}
        : {
            settledAt: current.settledAt,
            snoozedAt: current.snoozedAt,
            pinnedAt: current.pinnedAt,
            activeOrderAt: current.activeOrderAt ?? null,
          }),
    };
    return { expectedPlacement };
  };
}

export type ThreadUndoSource = {
  readonly pinnedAt?: string | null;
  readonly pinOrderKey?: string | null;
  readonly activeOrderKey?: string | null;
  readonly unsettledAt?: string | null;
} & Partial<ThreadSnoozeShell>;

export function planThreadUndo(
  action: "settle" | "snooze" | "unpin",
  thread?: ThreadUndoSource | null,
  options?: { readonly now?: string },
): ThreadUndoPlan {
  // oxlint-disable-next-line effecttsgo/global-date -- synchronous planner; callers can inject `now` and the wall clock is only the default
  const now = options?.now ?? new Date().toISOString();
  const snoozedUntil =
    thread?.snoozedUntil != null &&
    effectiveSnoozed(
      {
        ...thread,
        hasPendingApprovals: thread.hasPendingApprovals ?? false,
        hasPendingUserInput: thread.hasPendingUserInput ?? false,
      },
      { now },
    )
      ? thread.snoozedUntil
      : null;
  if (action === "snooze") {
    if (snoozedUntil != null) {
      return [{ action: "snooze", snoozedUntil }];
    }
    return [{ action: "unsnooze" }];
  }
  const pin: ThreadUndoStep = {
    action: "pin",
    ...(thread != null ? { orderKey: thread.pinOrderKey ?? null } : {}),
  };
  // Pinning clears snooze on the server; restore it after restoring pin placement.
  const snooze = snoozedUntil != null ? [{ action: "snooze" as const, snoozedUntil }] : [];
  if (action === "unpin") return [pin, ...snooze];
  // Settling clears the pin and the manual active position; a pinned thread keeps both for unpin.
  // The server rejects active reorders while pinned, so the active order goes first.
  const active: ThreadUndoStep[] =
    thread?.activeOrderKey != null
      ? [{ action: "reorderActive", orderKey: thread.activeOrderKey }]
      : [];
  const placement = thread?.pinnedAt != null ? [...active, pin] : active;
  const unsettle: ThreadUndoStep =
    thread == null
      ? { action: "unsettle" }
      : { action: "unsettle", restoreUnsettledAt: thread.unsettledAt ?? null };
  return [unsettle, ...placement, ...snooze];
}

/** True when a snooze restore failed because its prior wake time already elapsed. */
export function isExpiredSnoozeRestoreFailure(error: unknown, snoozedUntil: string): boolean {
  // oxlint-disable-next-line effecttsgo/global-date -- synchronous predicate comparing a wake time with the wall clock
  if (Date.parse(snoozedUntil) <= Date.now()) return true;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "cause" in error
        ? String((error as { readonly cause?: unknown }).cause)
        : String(error);
  return /is not in the future/i.test(message);
}

/**
 * True when a step cancelled a change that was still waiting to sync. The server never applied
 * it, so the rest of the plan has nothing to restore; see `restoresAfterDeviceCancel`.
 */
export function cancelledOnDevice(value: unknown): boolean {
  return typeof value === "object" && value !== null && "cancelledOnDevice" in value;
}

/**
 * Whether a step still runs after the change it undoes was cancelled on the device. Only a
 * snooze can: the cancelled settle replaced a snooze queued on the device, which went with it.
 * `current` is the thread as shown now; a snooze it still holds needs nothing.
 */
export function restoresAfterDeviceCancel(
  step: ThreadUndoStep,
  current: { readonly snoozedUntil?: string | null } | null | undefined,
): boolean {
  return step.action === "snooze" && current?.snoozedUntil !== step.snoozedUntil;
}

/**
 * Sends a plan's snooze step. The server refuses a wake time that has passed, and the thread is
 * then due: `"wake"` when the plan undoes a snooze, which left it asleep until a later time, and
 * `"skip"` for any other plan, whose action already cleared the snooze.
 */
export async function restoreSnooze<Result extends AsyncResult.AsyncResult<unknown, unknown>>(
  plan: ThreadUndoPlan,
  step: Extract<ThreadUndoStep, { readonly action: "snooze" }>,
  send: () => Promise<Result>,
): Promise<Result | "wake" | "skip"> {
  const expired = step === plan[0] ? "wake" : "skip";
  // oxlint-disable-next-line effecttsgo/global-date -- compares a wake time with the wall clock
  if (Date.parse(step.snoozedUntil) <= Date.now()) return expired;
  const result = await send();
  return result._tag === "Failure" &&
    isExpiredSnoozeRestoreFailure(Cause.squash(result.cause), step.snoozedUntil)
    ? expired
    : result;
}

export async function executeThreadUndo<Result>(
  plan: ThreadUndoPlan,
  execute: (step: ThreadUndoStep) => Promise<Result>,
  succeeded: (result: Result) => boolean,
  recoverPlacement?: (failure: Result, restoreSnooze: () => Promise<Result>) => Promise<Result>,
): Promise<Result> {
  let result = await execute(plan[0]);
  if (!succeeded(result)) return result;
  for (const step of plan.slice(1)) {
    if (!succeeded(result)) {
      // After a successful unsettle, the snooze is independent of pin or active placement.
      const snooze = plan.at(-1);
      if (snooze?.action === "snooze" && recoverPlacement) {
        return recoverPlacement(result, () => execute(snooze));
      }
      return result;
    }
    result = await execute(step);
  }
  return result;
}
