import {
  type AuthAccessSnapshot,
  type AuthClientMetadataDeviceType,
  type AuthClientSession,
  AuthOrchestrationReadScope,
  type AuthSessionId,
  EnvironmentAuthorizationError,
  MACHINE_HANDOFF_DRAFT_MAX_LENGTH,
  type MachineHandoffInput,
  type ProjectId,
  sessionGrantsScope,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { RpcClientError } from "effect/rpc";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";

export const CLOUD_CONNECT_SESSION_SUBJECT = "cloud-connect";

const DEVICE_TYPE_LABELS: Readonly<Record<AuthClientMetadataDeviceType, string | Msg | null>> = {
  desktop: msg({ context: "kind of device" })`Desktop`,
  mobile: msg({ context: "kind of device" })`Phone`,
  tablet: msg({ context: "kind of device" })`Tablet`,
  bot: msg({ context: "kind of device" })`Bot`,
  unknown: null,
};

const SECRET_TEXT_PATTERN =
  /(?:^|[\s?&/#;:])(?:token|access_token|refresh_token|id_token|pairing_?code|pairing_?token|secret|password|apikey|api_key|code)\s*=|\bbearer\s+\S+|\bt3_pair_[a-z0-9_-]+|\bsk-[a-z0-9_-]{12,}/iu;
const OPAQUE_SECRET_PATTERN = /^(?=.*\d)(?=.*[a-zA-Z])[A-Za-z0-9_+/=-]{28,}$/u;
const HEX_SECRET_PATTERN = /^[a-f0-9]{28,}$/iu;
const URL_WITH_QUERY_OR_HASH_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S*[?#]\S+/iu;

/** Removes control characters and rejects credential-bearing strings before displaying labels. */
export function sanitizeAccessLabel(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  let cleaned = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) cleaned += ch;
  }
  const trimmed = cleaned.trim();
  if (trimmed.length === 0) return null;
  if (
    SECRET_TEXT_PATTERN.test(trimmed) ||
    URL_WITH_QUERY_OR_HASH_PATTERN.test(trimmed) ||
    OPAQUE_SECRET_PATTERN.test(trimmed) ||
    HEX_SECRET_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function resolveDeviceTypeLabel(
  deviceType: AuthClientMetadataDeviceType,
  resolve: M,
): string | null {
  const key = DEVICE_TYPE_LABELS[deviceType];
  return key === null ? null : resolve(key);
}

export function resolveSessionDisplayName(
  { client: info, subject }: Pick<AuthClientSession, "client" | "subject">,
  resolve: M,
): string {
  const label = sanitizeAccessLabel(info.label);
  if (label !== null) return label;
  const runsOn = [sanitizeAccessLabel(info.os), sanitizeAccessLabel(info.browser)].filter(
    (value): value is string => value !== null,
  );
  if (runsOn.length > 0) return runsOn.join(", ");
  const deviceKind = resolveDeviceTypeLabel(info.deviceType, resolve);
  if (deviceKind !== null) return deviceKind;
  if (subject === CLOUD_CONNECT_SESSION_SUBJECT) {
    return resolve(msg("T3 Connect device"));
  }
  return resolve(msg("Unnamed client"));
}

export interface MachineHandoffTarget {
  readonly id: AuthSessionId;
  readonly label: string;
}

export interface ResolvedHandoffSessions<Target extends MachineHandoffTarget> {
  readonly viewerLabel: string;
  readonly currentSessionId: AuthSessionId | null;
  readonly targets: readonly Target[];
  readonly targetsKnown: boolean;
}

function canSessionReceiveHandoff(
  { current, subject, scopes, permissions, expiresAt }: AuthClientSession,
  nowMs: number | undefined,
): boolean {
  if (current || subject === "mcp-client" || subject.startsWith("mcp-approval:")) {
    return false;
  }
  if (
    !sessionGrantsScope({ authenticated: true, scopes, permissions }, AuthOrchestrationReadScope)
  ) {
    return false;
  }
  if (nowMs !== undefined) {
    const expiresAtMs = DateTime.toEpochMillis(expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return false;
  }
  return true;
}

export function resolveHandoffSessions<Target extends MachineHandoffTarget>(
  { snapshot, nowMs }: { readonly snapshot: AuthAccessSnapshot | null; readonly nowMs?: number },
  resolve: M,
  options: {
    readonly preferDesktop: boolean;
    readonly target: (session: AuthClientSession, label: string) => Target;
  },
): ResolvedHandoffSessions<Target> {
  const sessions = snapshot?.clientSessions ?? [];
  const current = sessions.find((session) => session.current);
  const eligible = sessions.filter((session) => canSessionReceiveHandoff(session, nowMs));
  eligible.sort(
    (
      { client: left, connected: leftConnected, issuedAt: leftIssuedAt },
      { client: right, connected: rightConnected, issuedAt: rightIssuedAt },
    ) => {
      if (leftConnected !== rightConnected) return leftConnected ? -1 : 1;
      if (options.preferDesktop) {
        const leftDesktop = left.deviceType === "desktop";
        const rightDesktop = right.deviceType === "desktop";
        if (leftDesktop !== rightDesktop) return leftDesktop ? -1 : 1;
      }
      return DateTime.toEpochMillis(rightIssuedAt) - DateTime.toEpochMillis(leftIssuedAt);
    },
  );

  const labelCounts = new Map<string, number>();
  const labels = eligible.map((session) => {
    const label = resolveSessionDisplayName(session, resolve);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    return label;
  });

  return {
    viewerLabel: current
      ? resolveSessionDisplayName(current, resolve)
      : resolve(msg("This device")),
    currentSessionId: current?.sessionId ?? null,
    targets: eligible.map((session, index) => {
      const label = labels[index]!;
      if (labelCounts.get(label) === 1) return options.target(session, label);
      const paired = DateTime.toDateUtc(session.issuedAt).toLocaleString([], {
        dateStyle: "short",
        timeStyle: "medium",
      });
      return options.target(session, resolve(msg`${{ label }} · paired ${{ paired }}`));
    }),
    targetsKnown: snapshot !== null,
  };
}

const DESTINATION_ERRORS = {
  offline: msg("Reconnect to this machine before sending."),
  "missing-orchestration-read": msg("This connection needs orchestration read permission to send."),
  "missing-access-read": msg("This connection needs access read permission to send."),
  "missing-orchestration-operate": msg(
    "This connection does not have permission to send to another device.",
  ),
  "wrong-workspace": msg(
    "The active project or thread changed. Review the transfer and try again.",
  ),
  "missing-request-id": msg("Transfer request id is missing."),
  "target-unavailable": msg("The selected device is no longer paired or eligible."),
};

type DestinationFailure = keyof typeof DESTINATION_ERRORS | "targets-loading";
export type HandoffSendGuardFailure = DestinationFailure | "draft-too-long";

export type HandoffSendValidation<Reason extends string = HandoffSendGuardFailure> =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: Reason;
      readonly message: string;
    };

type Recipient = Pick<MachineHandoffTarget, "id">;

export interface HandoffSendInput<Target extends Recipient = Recipient> {
  readonly handoff: MachineHandoffInput;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly connected: boolean;
  readonly canReadOrchestration: boolean;
  readonly canReadAccess: boolean;
  readonly canOperateOrchestration: boolean;
  readonly targetsKnown: boolean;
  readonly targets: readonly Target[];
}

export function validateHandoffDestination(
  input: HandoffSendInput,
  resolve: M,
  loadingMessage: string,
): HandoffSendValidation<DestinationFailure> {
  const reject = (reason: DestinationFailure): HandoffSendValidation<DestinationFailure> => ({
    ok: false,
    reason,
    message: resolve(reason === "targets-loading" ? loadingMessage : DESTINATION_ERRORS[reason]),
  });
  if (!input.connected) return reject("offline");
  if (!input.canReadOrchestration) return reject("missing-orchestration-read");
  if (!input.canReadAccess) return reject("missing-access-read");
  if (!input.canOperateOrchestration) return reject("missing-orchestration-operate");
  if (input.handoff.projectId !== input.projectId || input.handoff.threadId !== input.threadId) {
    return reject("wrong-workspace");
  }
  if (input.handoff.id.trim().length === 0) return reject("missing-request-id");
  if (!input.targetsKnown) return reject("targets-loading");
  if (!input.targets.some((target) => target.id === input.handoff.targetSessionId)) {
    return reject("target-unavailable");
  }
  return { ok: true };
}

export function validateHandoffDraft(
  draft: string | null,
  resolve: M,
): HandoffSendValidation<"draft-too-long"> {
  if (draft !== null && draft.length > MACHINE_HANDOFF_DRAFT_MAX_LENGTH) {
    return {
      ok: false,
      reason: "draft-too-long",
      message: resolve(msg("Draft text exceeds the 32,000 character limit.")),
    };
  }
  return { ok: true };
}

// Mobile retries and inbox snapshots ignore timeline changes. Web retries compare them separately.
export function sameMachineHandoffPayload(
  previous: MachineHandoffInput | null,
  next: Omit<MachineHandoffInput, "id" | "sinceMs">,
): boolean {
  if (previous === null) return false;
  return (
    previous.targetSessionId === next.targetSessionId &&
    previous.projectId === next.projectId &&
    previous.threadId === next.threadId &&
    previous.tool === next.tool &&
    (previous.file?.path ?? null) === (next.file?.path ?? null) &&
    (previous.file?.line ?? null) === (next.file?.line ?? null) &&
    previous.previewTabId === next.previewTabId &&
    previous.draft === next.draft
  );
}

const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isRpcClientError = Schema.is(RpcClientError.RpcClientError);

const UNSUPPORTED_RPC_METHOD_PATTERN =
  /\b(?:unknown (?:request )?tag|unknown (?:rpc )?method|unsupported (?:rpc )?method|method not found)\b/iu;

function isUnsupportedReasonValue(value: unknown): boolean {
  if (isEnvironmentAuthorizationError(value)) return false;
  const seen = new Set<object>();
  while (typeof value === "object" && value !== null && !seen.has(value)) {
    seen.add(value);
    const detail: object =
      isRpcClientError(value) && value.reason._tag === "RpcClientDefect" ? value.reason : value;
    if (
      "message" in detail &&
      typeof detail.message === "string" &&
      UNSUPPORTED_RPC_METHOD_PATTERN.test(detail.message)
    ) {
      return true;
    }
    value = "cause" in detail ? detail.cause : null;
  }
  return typeof value === "string" && UNSUPPORTED_RPC_METHOD_PATTERN.test(value);
}

/** Matches Effect RpcServer's unknown-tag defects from older servers without swallowing auth or network failures. */
export function isUnsupportedHandoffError(cause: Cause.Cause<unknown>): boolean {
  const nonInterruptReasons = cause.reasons.filter((reason) => reason._tag !== "Interrupt");
  if (nonInterruptReasons.length === 0) return false;
  return nonInterruptReasons.every((reason) => {
    if (reason._tag === "Fail") return isUnsupportedReasonValue(reason.error);
    if (reason._tag === "Die") return isUnsupportedReasonValue(reason.defect);
    return false;
  });
}

function isAuthorizationHandoffError(cause: Cause.Cause<unknown>): boolean {
  return cause.reasons.some(
    (reason) => reason._tag === "Fail" && isEnvironmentAuthorizationError(reason.error),
  );
}

export function formatHandoffError(
  cause: Cause.Cause<unknown>,
  action: "send" | "inbox" | "dismiss",
  resolve: M,
): string {
  if (isUnsupportedHandoffError(cause)) {
    return resolve(
      msg("This server does not support device handoff yet. Update it to transfer work."),
    );
  }
  if (isAuthorizationHandoffError(cause)) {
    switch (action) {
      case "send":
        return resolve(DESTINATION_ERRORS["missing-orchestration-operate"]);
      case "dismiss":
        return resolve(msg("This connection does not have permission to dismiss transfers."));
      case "inbox":
        return resolve(msg("This connection does not have permission to read transfers."));
    }
  }
  const display = errorDisplayMessage(Cause.squash(cause), resolve);
  if (display !== null) return display;
  switch (action) {
    case "send":
      return resolve(msg("Could not send to the other device."));
    case "dismiss":
      return resolve(msg("Could not dismiss the transfer."));
    case "inbox":
      return resolve(msg("Could not check incoming transfers."));
  }
}
