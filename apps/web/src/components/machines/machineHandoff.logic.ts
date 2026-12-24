import {
  formatHandoffError as formatError,
  type HandoffSendInput,
  type HandoffSendValidation as SendValidation,
  type MachineHandoffTarget,
  type ResolvedHandoffSessions as HandoffSessions,
  resolveHandoffSessions as resolveSessions,
  sameMachineHandoffPayload,
  validateHandoffDestination,
  validateHandoffDraft,
} from "@t3tools/client-runtime/state/machine-handoff-logic";
import type { AuthAccessSnapshot, MachineHandoff } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export {
  type HandoffSendGuardFailure,
  isUnsupportedHandoffError,
  type MachineHandoffTarget,
} from "@t3tools/client-runtime/state/machine-handoff-logic";
export { MACHINE_HANDOFF_DRAFT_MAX_LENGTH as MACHINE_HANDOFF_MAX_DRAFT_LENGTH } from "@t3tools/contracts";

export type HandoffSendValidation = SendValidation;
export type ResolvedHandoffSessions = HandoffSessions<MachineHandoffTarget>;

export const INBOX_FOCUS_REFRESH_MIN_INTERVAL_MS = 10_000;
export const INBOX_CONNECTION_REFRESH_MIN_INTERVAL_MS = 2_000;

export type InboxRefreshTrigger = "mount" | "focus" | "connection" | "manual";

export interface InboxRefreshDecisionInput {
  readonly trigger: InboxRefreshTrigger;
  readonly connected: boolean;
  readonly canReadOrchestration: boolean;
  readonly visible: boolean;
  readonly inFlight: boolean;
  readonly unsupported: boolean;
  readonly nowMs: number;
  readonly lastAttemptAtMs: number | null;
}

export function resolveHandoffSessions(input: {
  readonly snapshot: AuthAccessSnapshot | null;
  readonly nowMs?: number;
  readonly resolve?: MessageResolver;
}): ResolvedHandoffSessions {
  return resolveSessions(input, input.resolve ?? mSource, {
    preferDesktop: false,
    target: (session, label) => ({ id: session.sessionId, label }),
  });
}

export function validateHandoffSend(
  input: HandoffSendInput<MachineHandoffTarget> & { readonly resolve?: MessageResolver },
): HandoffSendValidation {
  const resolve = input.resolve ?? mSource;
  const destination = validateHandoffDestination(
    input,
    resolve,
    msg("Wait for connected devices to load before sending."),
  );
  return destination.ok ? validateHandoffDraft(input.handoff.draft, resolve) : destination;
}

/** Prevents unauthorized, overlapping, hidden-tab, or rapid repeated inbox requests. */
export function shouldRefreshInbox(input: InboxRefreshDecisionInput): boolean {
  if (!input.connected || !input.canReadOrchestration || input.inFlight) return false;
  if (input.trigger === "manual") return true;
  if (input.unsupported) return false;
  if (input.trigger === "focus") {
    if (!input.visible) return false;
    return (
      input.lastAttemptAtMs === null ||
      input.nowMs - input.lastAttemptAtMs >= INBOX_FOCUS_REFRESH_MIN_INTERVAL_MS
    );
  }
  if (input.trigger === "connection") {
    return (
      input.lastAttemptAtMs === null ||
      input.nowMs - input.lastAttemptAtMs >= INBOX_CONNECTION_REFRESH_MIN_INTERVAL_MS
    );
  }
  return input.lastAttemptAtMs === null;
}

export function formatHandoffError(
  cause: Cause.Cause<unknown>,
  action: "send" | "inbox" | "dismiss",
  resolve: MessageResolver = mSource,
): string {
  return formatError(cause, action, resolve);
}

export function handoffListsEqual(
  left: readonly MachineHandoff[],
  right: readonly MachineHandoff[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.id !== b.id ||
      !sameMachineHandoffPayload(a, b) ||
      a.sinceMs !== b.sinceMs ||
      a.sentAtMs !== b.sentAtMs ||
      a.sourceLabel !== b.sourceLabel
    ) {
      return false;
    }
  }
  return true;
}
