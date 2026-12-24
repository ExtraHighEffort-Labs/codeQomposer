import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  MACHINE_HANDOFF_SOURCE_LABEL_MAX_LENGTH,
  MachineHandoffError,
  authScopeRequiredResponse,
  type AuthClientMetadata,
  type AuthClientSession,
  type AuthEnvironmentScope,
  type AuthSessionId,
  type MachineHandoff as MachineHandoffRecord,
  type MachineHandoffDismissInput,
  type MachineHandoffErrorReason,
  type MachineHandoffInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as AuthPairingLinks from "../persistence/AuthPairingLinks.ts";

export const MACHINE_HANDOFF_TTL_MS = 60 * 60 * 1_000;
const MACHINE_HANDOFF_MAX_PENDING_TOTAL = 64;
export const MACHINE_HANDOFF_MAX_PENDING_PER_TARGET = 16;
const MACHINE_HANDOFF_MAX_RECEIPTS_TOTAL = 256;

const MCP_CLIENT_SUBJECT = "mcp-client";
const SEND_REQUIRED_SCOPES = [
  AuthOrchestrationOperateScope,
  AuthAccessReadScope,
  AuthOrchestrationReadScope,
] as const;
const READ_REQUIRED_SCOPES = [AuthOrchestrationReadScope] as const;
const encodeFingerprintPayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface PendingEntry {
  readonly handoff: MachineHandoffRecord;
  readonly seq: number;
  readonly expiresAtMs: number;
}

interface HandoffReceipt {
  readonly id: string;
  readonly senderSessionId: AuthSessionId;
  readonly targetSessionId: AuthSessionId;
  readonly fingerprint: string;
  readonly sentAtMs: number;
  readonly sourceLabel: string;
  readonly expiresAtMs: number;
}

export class MachineHandoff extends Context.Service<
  MachineHandoff,
  {
    readonly send: (
      input: MachineHandoffInput,
      caller: EnvironmentAuth.AuthenticatedSession,
    ) => Effect.Effect<MachineHandoffRecord, MachineHandoffError | EnvironmentAuthorizationError>;
    readonly inbox: (
      caller: EnvironmentAuth.AuthenticatedSession,
    ) => Effect.Effect<
      ReadonlyArray<MachineHandoffRecord>,
      MachineHandoffError | EnvironmentAuthorizationError
    >;
    readonly dismiss: (
      input: MachineHandoffDismissInput,
      caller: EnvironmentAuth.AuthenticatedSession,
    ) => Effect.Effect<void, MachineHandoffError | EnvironmentAuthorizationError>;
  }
>()("t3/environment/MachineHandoff") {}

const unavailable =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("Machine handoff check failed", { detail, cause }),
      ),
      Effect.mapError(() => new MachineHandoffError({ reason: "unavailable", detail })),
    );

const failHandoff = (reason: MachineHandoffErrorReason, detail: string) =>
  Effect.fail(new MachineHandoffError({ reason, detail }));

const requireScopes = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  required: ReadonlyArray<AuthEnvironmentScope>,
): Effect.Effect<void, EnvironmentAuthorizationError> => {
  const missing = required.find((scope) => !scopes.includes(scope));
  if (missing === undefined) return Effect.void;
  return Effect.fail(
    new EnvironmentAuthorizationError({
      message: `The authenticated token is missing required scope: ${missing}.`,
      ...authScopeRequiredResponse(missing),
    }),
  );
};

function isEligibleClientSession(session: AuthClientSession, nowMs: number): boolean {
  if (
    session.subject === MCP_CLIENT_SUBJECT ||
    session.subject.startsWith(AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX)
  ) {
    return false;
  }
  return session.expiresAt.epochMilliseconds > nowMs;
}

function sanitizeLabel(value: string): string {
  return value
    .replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, MACHINE_HANDOFF_SOURCE_LABEL_MAX_LENGTH)
    .trim();
}

function formatSourceLabel(client: AuthClientMetadata): string {
  if (client.label !== undefined) {
    const label = sanitizeLabel(client.label);
    if (label.length > 0) return label;
  }
  const parts = [client.browser, client.os]
    .filter((part): part is string => part !== undefined)
    .map(sanitizeLabel)
    .filter((part) => part.length > 0);
  if (parts.length > 0) return sanitizeLabel(parts.join(" on "));
  switch (client.deviceType) {
    case "desktop":
      return "Desktop";
    case "mobile":
      return "Phone";
    case "tablet":
      return "Tablet";
    default:
      return "Paired device";
  }
}

function copyFile(file: MachineHandoffInput["file"]): MachineHandoffInput["file"] {
  return file === null ? null : { path: file.path, line: file.line };
}

function buildHandoffRecord(
  input: MachineHandoffInput,
  metadata: { readonly id: string; readonly sentAtMs: number; readonly sourceLabel: string },
): MachineHandoffRecord {
  return {
    id: metadata.id,
    targetSessionId: input.targetSessionId,
    projectId: input.projectId,
    threadId: input.threadId,
    tool: input.tool,
    file: copyFile(input.file),
    previewTabId: input.previewTabId,
    draft: input.draft,
    sinceMs: input.sinceMs,
    ...(input.timeline
      ? {
          timeline: {
            rowId: input.timeline.rowId,
            atEnd: input.timeline.atEnd,
            offsetWithinRow: input.timeline.offsetWithinRow,
            scrollOffset: input.timeline.scrollOffset,
          },
        }
      : {}),
    sentAtMs: metadata.sentAtMs,
    sourceLabel: metadata.sourceLabel,
  };
}

const make = Effect.gen(function* () {
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const mac = yield* Mac.Mac;
  const lock = yield* Semaphore.make(1);
  // Keyed HMAC prevents offline confirmation of dismissed drafts without keeping draft text in memory.
  const fingerprintKey = yield* mac.generateKey(Mac.hmacSha256).pipe(Effect.orDie);
  const textEncoder = new TextEncoder();

  const entries = new Map<string, PendingEntry>();
  const receipts = new Map<string, HandoffReceipt>();
  let nextSeq = 0;

  const pruneExpired = (nowMs: number) => {
    for (const [key, entry] of entries) {
      if (entry.expiresAtMs <= nowMs) entries.delete(key);
    }
    for (const [key, receipt] of receipts) {
      if (receipt.expiresAtMs <= nowMs) receipts.delete(key);
    }
  };

  const listLiveSessions = () =>
    serverAuth.listSessions().pipe(unavailable("Unable to verify paired sessions."));

  const requireCallerSession = Effect.fnUntraced(function* (
    caller: EnvironmentAuth.AuthenticatedSession,
    liveSessions: ReadonlyArray<AuthClientSession>,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
    nowMs: number,
  ) {
    yield* requireScopes(caller.scopes, requiredScopes);
    const record = liveSessions.find((session) => session.sessionId === caller.sessionId);
    if (record === undefined || !isEligibleClientSession(record, nowMs)) {
      return yield* failHandoff("unavailable", "Your session is no longer active.");
    }
    yield* requireScopes(record.scopes, requiredScopes);
    return record;
  });

  const computeFingerprint = Effect.fnUntraced(function* (input: MachineHandoffInput) {
    const payload = encodeFingerprintPayload([
      input.targetSessionId,
      input.projectId,
      input.threadId,
      input.tool,
      input.file === null ? null : [input.file.path, input.file.line],
      input.previewTabId,
      input.draft,
      input.sinceMs,
      input.timeline
        ? [
            input.timeline.rowId,
            input.timeline.atEnd,
            input.timeline.offsetWithinRow,
            input.timeline.scrollOffset,
          ]
        : null,
    ]);
    return Hex.encode(
      yield* mac.sign(fingerprintKey, textEncoder.encode(payload)).pipe(Effect.orDie),
    );
  });

  const send: MachineHandoff["Service"]["send"] = Effect.fn("MachineHandoff.send")(function* (
    input,
    caller,
  ) {
    yield* requireScopes(caller.scopes, SEND_REQUIRED_SCOPES);
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpired(nowMs);
    const liveSessions = yield* listLiveSessions();
    const callerRecord = yield* requireCallerSession(
      caller,
      liveSessions,
      SEND_REQUIRED_SCOPES,
      nowMs,
    );
    if (input.targetSessionId === caller.sessionId) {
      return yield* failHandoff("invalid-input", "Choose a different paired session.");
    }

    const requestKey = input.id.toLowerCase();
    const fingerprint = yield* computeFingerprint(input);
    const existing = receipts.get(requestKey);
    if (existing !== undefined) {
      if (existing.senderSessionId !== caller.sessionId) {
        return yield* failHandoff("conflict", "This handoff request ID is already in use.");
      }
      if (existing.fingerprint !== fingerprint) {
        return yield* failHandoff(
          "conflict",
          "This handoff request ID was already used with different details.",
        );
      }
      const pending = entries.get(requestKey);
      return pending !== undefined
        ? pending.handoff
        : buildHandoffRecord(input, {
            id: existing.id,
            sentAtMs: existing.sentAtMs,
            sourceLabel: existing.sourceLabel,
          });
    }

    const targetRecord = liveSessions.find(
      (session) => session.sessionId === input.targetSessionId,
    );
    if (
      targetRecord === undefined ||
      !isEligibleClientSession(targetRecord, nowMs) ||
      !targetRecord.scopes.includes(AuthOrchestrationReadScope)
    ) {
      return yield* failHandoff(
        "target-unavailable",
        "The selected session is no longer available to receive handoffs.",
      );
    }

    const project = yield* projectStore
      .get(input.projectId)
      .pipe(unavailable("Unable to verify the selected project."));
    if (Option.isNone(project)) {
      return yield* failHandoff("not-found", "The selected project no longer exists.");
    }

    const thread = yield* projectionStore
      .findThread(input.threadId)
      .pipe(unavailable("Unable to verify the selected conversation."));
    if (thread === null || thread.deletedAt !== null) {
      return yield* failHandoff("not-found", "The selected conversation no longer exists.");
    }
    if (thread.projectId !== input.projectId) {
      return yield* failHandoff(
        "not-found",
        "The selected conversation does not belong to this project.",
      );
    }

    let targetPendingCount = 0;
    for (const entry of entries.values()) {
      if (entry.handoff.targetSessionId === input.targetSessionId) targetPendingCount++;
    }
    if (
      entries.size >= MACHINE_HANDOFF_MAX_PENDING_TOTAL ||
      targetPendingCount >= MACHINE_HANDOFF_MAX_PENDING_PER_TARGET ||
      receipts.size >= MACHINE_HANDOFF_MAX_RECEIPTS_TOTAL
    ) {
      return yield* failHandoff(
        "capacity-exceeded",
        "Too many pending handoffs. Dismiss older ones or try again later.",
      );
    }

    const handoff = buildHandoffRecord(input, {
      id: input.id,
      sentAtMs: nowMs,
      sourceLabel: formatSourceLabel(callerRecord.client),
    });
    const expiresAtMs = nowMs + MACHINE_HANDOFF_TTL_MS;
    entries.set(requestKey, { handoff, seq: nextSeq++, expiresAtMs });
    receipts.set(requestKey, {
      id: input.id,
      senderSessionId: caller.sessionId,
      targetSessionId: input.targetSessionId,
      fingerprint,
      sentAtMs: nowMs,
      sourceLabel: handoff.sourceLabel,
      expiresAtMs,
    });
    return handoff;
  }, lock.withPermits(1));

  const inbox: MachineHandoff["Service"]["inbox"] = Effect.fn("MachineHandoff.inbox")(function* (
    caller,
  ) {
    yield* requireScopes(caller.scopes, READ_REQUIRED_SCOPES);
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpired(nowMs);
    const liveSessions = yield* listLiveSessions();
    yield* requireCallerSession(caller, liveSessions, READ_REQUIRED_SCOPES, nowMs);

    const matching: Array<PendingEntry> = [];
    for (const entry of entries.values()) {
      if (entry.handoff.targetSessionId === caller.sessionId) matching.push(entry);
    }
    matching.sort((a, b) => b.handoff.sentAtMs - a.handoff.sentAtMs || b.seq - a.seq);
    return matching.map((entry) => entry.handoff);
  }, lock.withPermits(1));

  const dismiss: MachineHandoff["Service"]["dismiss"] = Effect.fn("MachineHandoff.dismiss")(
    function* (input, caller) {
      yield* requireScopes(caller.scopes, READ_REQUIRED_SCOPES);
      const nowMs = yield* Clock.currentTimeMillis;
      pruneExpired(nowMs);
      const liveSessions = yield* listLiveSessions();
      yield* requireCallerSession(caller, liveSessions, READ_REQUIRED_SCOPES, nowMs);

      const requestKey = input.id.toLowerCase();
      const entry = entries.get(requestKey);
      if (entry === undefined || entry.handoff.targetSessionId !== caller.sessionId) {
        return yield* failHandoff("not-found", "Handoff not found.");
      }
      entries.delete(requestKey);
    },
    lock.withPermits(1),
  );

  return MachineHandoff.of({ send, inbox, dismiss });
});

export const layer = Layer.effect(MachineHandoff, make);
