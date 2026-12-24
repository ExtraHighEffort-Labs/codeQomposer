import {
  resolveDeviceTypeLabel,
  resolveSessionDisplayName as sessionDisplayName,
  sanitizeAccessLabel,
} from "@t3tools/client-runtime/state/machine-handoff-logic";
import {
  type AuthAccessSnapshot,
  type AuthClientMetadataDeviceType,
  type AuthConnectDevice,
  type EnvironmentId,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { ServerClientSessionRecord, ServerPairingLinkRecord } from "~/environments/primary";
import type { MessageResolver } from "~/i18n/messages";
import {
  sortDesktopClientSessions,
  sortDesktopPairingLinks,
  toDesktopClientSessionRecord,
  toDesktopPairingLinkRecord,
} from "../settings/ConnectionsSettings.logic";
import type { MachineArtKind } from "./types";

export {
  CLOUD_CONNECT_SESSION_SUBJECT,
  sanitizeAccessLabel,
} from "@t3tools/client-runtime/state/machine-handoff-logic";

export type AccessTargetSelection =
  | { readonly kind: "session"; readonly sessionId: ServerClientSessionRecord["sessionId"] }
  | { readonly kind: "link"; readonly linkId: string }
  | { readonly kind: "connect-device"; readonly proofKeyThumbprint: string }
  | { readonly kind: "connect-request"; readonly linkId: string };

export type PendingAccessAction =
  | {
      readonly kind: "revoke-client";
      readonly environmentId: EnvironmentId;
      readonly sessionId: ServerClientSessionRecord["sessionId"];
      readonly targetLabel: string;
      readonly targetDetail: string;
      readonly isConnectDevice: boolean;
    }
  | {
      readonly kind: "delete-link";
      readonly environmentId: EnvironmentId;
      readonly linkId: string;
      readonly targetLabel: string;
      readonly targetDetail: string;
    }
  | {
      readonly kind: "revoke-connect-device";
      readonly environmentId: EnvironmentId;
      readonly proofKeyThumbprint: string;
      readonly verificationCode: string;
      readonly targetLabel: string;
      readonly targetDetail: string;
    }
  | {
      readonly kind: "approve-connect-request";
      readonly environmentId: EnvironmentId;
      readonly linkId: string;
      readonly verificationCode: string;
      readonly targetLabel: string;
      readonly targetDetail: string;
    }
  | {
      readonly kind: "deny-connect-request";
      readonly environmentId: EnvironmentId;
      readonly linkId: string;
      readonly targetLabel: string;
      readonly targetDetail: string;
    };

export type AccessViewState =
  | "disabled"
  | "connecting"
  | "offline"
  | "session-loading"
  | "session-error"
  | "unauthorized"
  | "write-only"
  | "loading"
  | "error"
  | "ready";

export interface PartitionedAccessSnapshot {
  readonly clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly activeSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly pastSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly unusedPairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  readonly connectDeviceRequests: ReadonlyArray<ServerPairingLinkRecord>;
  readonly connectDevices: ReadonlyArray<AuthConnectDevice> | null;
}

export type AccessExecutionGuardFailure =
  | "missing-target"
  | "wrong-host"
  | "offline"
  | "unauthorized"
  | "stale-snapshot"
  | "self-revoke"
  | "target-not-found"
  | "verification-mismatch";

export type AccessExecutionValidation =
  | {
      readonly ok: true;
      readonly action: PendingAccessAction;
    }
  | {
      readonly ok: false;
      readonly reason: AccessExecutionGuardFailure;
    };

export function clientDeviceArtKind(
  deviceType: AuthClientMetadataDeviceType,
): MachineArtKind | null {
  switch (deviceType) {
    case "desktop":
      return "desktop";
    case "tablet":
    case "mobile":
      return "ipad";
    case "bot":
      return "server";
    case "unknown":
      return null;
  }
}

export function resolveSessionDisplayName(
  session: Pick<ServerClientSessionRecord, "client" | "subject">,
  resolve: MessageResolver = mSource,
): string {
  return sessionDisplayName(session, resolve);
}

export function resolveSessionMetaParts(
  { client: info }: Pick<ServerClientSessionRecord, "client">,
  resolve: MessageResolver = mSource,
): ReadonlyArray<string> {
  const hasLabel = sanitizeAccessLabel(info.label) !== null;
  const deviceKind = resolveDeviceTypeLabel(info.deviceType, resolve);
  const runsOn = hasLabel
    ? [sanitizeAccessLabel(info.os), sanitizeAccessLabel(info.browser)].filter(
        (value): value is string => value !== null,
      )
    : [];
  const ip = sanitizeAccessLabel(info.ipAddress);
  return [deviceKind, ...runsOn, ip].filter((value): value is string => value !== null);
}

export function resolvePairingLinkDisplayName(
  link: Pick<ServerPairingLinkRecord, "label">,
  resolve: MessageResolver = mSource,
): string {
  return sanitizeAccessLabel(link.label) ?? resolve(msg("Pairing link"));
}

export function resolveAccessViewState(input: {
  readonly enabled: boolean;
  readonly connectionPhase: string;
  readonly sessionPending: boolean;
  readonly sessionError: boolean;
  readonly authenticated: boolean;
  readonly canReadAccess: boolean;
  readonly canWriteAccess: boolean;
  readonly queryPending: boolean;
  readonly queryError: string | null;
  readonly hasSnapshot: boolean;
}): AccessViewState {
  if (!input.enabled && input.connectionPhase !== "unsupported") return "disabled";
  if (input.connectionPhase === "connecting" || input.connectionPhase === "available") {
    return "connecting";
  }
  if (input.connectionPhase !== "connected") return "offline";
  if (input.sessionError && !input.authenticated) return "session-error";
  if (
    input.sessionPending &&
    !input.authenticated &&
    !input.canReadAccess &&
    !input.canWriteAccess
  ) {
    return "session-loading";
  }
  if (!input.canReadAccess && !input.canWriteAccess) return "unauthorized";
  if (!input.canReadAccess && input.canWriteAccess) return "write-only";
  if (input.queryError !== null && !input.hasSnapshot) return "error";
  if (input.queryPending && !input.hasSnapshot) return "loading";
  return "ready";
}

export function partitionAccessSnapshot(
  snapshot: AuthAccessSnapshot | null,
  nowMs: number,
): PartitionedAccessSnapshot {
  if (snapshot === null) {
    return {
      clientSessions: [],
      activeSessions: [],
      pastSessions: [],
      unusedPairingLinks: [],
      connectDeviceRequests: [],
      connectDevices: null,
    };
  }
  const clientSessions = sortDesktopClientSessions(
    snapshot.clientSessions.map((session) => toDesktopClientSessionRecord(session)),
  );
  const allLinks = sortDesktopPairingLinks(
    snapshot.pairingLinks.map((link) => toDesktopPairingLinkRecord(link)),
  );
  const connectDeviceRequests = allLinks.filter((link) => link.connectDeviceRequest !== undefined);
  const unusedPairingLinks = allLinks.filter((link) => {
    if (link.connectDeviceRequest !== undefined) return false;
    const expiresAtMs = Date.parse(link.expiresAt);
    return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
  });
  return {
    clientSessions,
    activeSessions: clientSessions.filter((session) => session.connected || session.current),
    pastSessions: clientSessions.filter((session) => !session.connected && !session.current),
    unusedPairingLinks,
    connectDeviceRequests,
    connectDevices: snapshot.connectDevices ?? null,
  };
}

export function resolveStageNodes(input: {
  readonly clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly unusedPairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  readonly selected: AccessTargetSelection | null;
  readonly pendingAction: PendingAccessAction | null;
}): {
  readonly currentSession: ServerClientSessionRecord | null;
  readonly peerSession: ServerClientSessionRecord | null;
  readonly hiddenSessionCount: number;
  readonly featuredLink: ServerPairingLinkRecord | null;
  readonly extraLinkCount: number;
} {
  const currentSession = input.clientSessions.find((session) => session.current) ?? null;
  const nonCurrent = input.clientSessions.filter((session) => !session.current);
  const focusSessionId =
    input.pendingAction?.kind === "revoke-client"
      ? input.pendingAction.sessionId
      : input.selected?.kind === "session"
        ? input.selected.sessionId
        : null;
  const peerSession =
    (focusSessionId !== null
      ? nonCurrent.find((session) => session.sessionId === focusSessionId)
      : undefined) ??
    nonCurrent[0] ??
    null;
  const shownCount = (currentSession ? 1 : 0) + (peerSession ? 1 : 0);
  const focusLinkId =
    input.pendingAction?.kind === "delete-link"
      ? input.pendingAction.linkId
      : input.selected?.kind === "link"
        ? input.selected.linkId
        : null;
  const featuredLink =
    (focusLinkId !== null
      ? input.unusedPairingLinks.find((link) => link.id === focusLinkId)
      : undefined) ??
    input.unusedPairingLinks[0] ??
    null;
  return {
    currentSession,
    peerSession,
    hiddenSessionCount: Math.max(input.clientSessions.length - shownCount, 0),
    featuredLink,
    extraLinkCount: Math.max(input.unusedPairingLinks.length - (featuredLink ? 1 : 0), 0),
  };
}

/** Re-verifies host identity, live write scope, fresh snapshot, and exact target before mutation. */
export function validatePendingAccessActionExecution(input: {
  readonly pending: PendingAccessAction | null;
  readonly currentEnvironmentId: EnvironmentId;
  readonly connected: boolean;
  readonly canWriteNow: boolean;
  readonly clientsKnown: boolean;
  readonly nowMs?: number;
  readonly clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly unusedPairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  readonly connectDeviceRequests: ReadonlyArray<ServerPairingLinkRecord>;
  readonly connectDevices: ReadonlyArray<AuthConnectDevice> | null;
}): AccessExecutionValidation {
  const { pending } = input;
  if (pending === null) return { ok: false, reason: "missing-target" };
  if (pending.environmentId !== input.currentEnvironmentId) {
    return { ok: false, reason: "wrong-host" };
  }
  if (!input.connected) return { ok: false, reason: "offline" };
  if (!input.canWriteNow) return { ok: false, reason: "unauthorized" };
  if (!input.clientsKnown) return { ok: false, reason: "stale-snapshot" };

  switch (pending.kind) {
    case "revoke-client": {
      const session = input.clientSessions.find(
        (candidate) => candidate.sessionId === pending.sessionId,
      );
      if (!session) return { ok: false, reason: "target-not-found" };
      if (session.current) return { ok: false, reason: "self-revoke" };
      return { ok: true, action: pending };
    }
    case "delete-link": {
      const link = input.unusedPairingLinks.find(
        (candidate) =>
          candidate.id === pending.linkId && candidate.connectDeviceRequest === undefined,
      );
      if (!link) return { ok: false, reason: "target-not-found" };
      if (input.nowMs !== undefined) {
        const expiresAtMs = Date.parse(link.expiresAt);
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= input.nowMs) {
          return { ok: false, reason: "target-not-found" };
        }
      }
      return { ok: true, action: pending };
    }
    case "revoke-connect-device": {
      const device = input.connectDevices?.find(
        (candidate) => candidate.proofKeyThumbprint === pending.proofKeyThumbprint,
      );
      if (!device) return { ok: false, reason: "target-not-found" };
      return { ok: true, action: pending };
    }
    case "approve-connect-request": {
      const request = input.connectDeviceRequests.find(
        (candidate) => candidate.id === pending.linkId,
      );
      if (!request?.connectDeviceRequest) return { ok: false, reason: "target-not-found" };
      if (request.connectDeviceRequest.verificationCode !== pending.verificationCode) {
        return { ok: false, reason: "verification-mismatch" };
      }
      return { ok: true, action: pending };
    }
    case "deny-connect-request": {
      const request = input.connectDeviceRequests.find(
        (candidate) =>
          candidate.id === pending.linkId && candidate.connectDeviceRequest !== undefined,
      );
      if (!request) return { ok: false, reason: "target-not-found" };
      return { ok: true, action: pending };
    }
  }
}

export function isDestructiveAccessAction(action: PendingAccessAction): boolean {
  return action.kind !== "approve-connect-request";
}

export function accessGuardFailureMessage(
  reason: AccessExecutionGuardFailure,
  resolve: MessageResolver = mSource,
): string {
  switch (reason) {
    case "missing-target":
      return resolve(msg("Select an item to confirm."));
    case "wrong-host":
      return resolve(msg("The selected machine changed. Review access again before continuing."));
    case "offline":
      return resolve(msg("This machine is offline. Reconnect before changing access."));
    case "unauthorized":
      return resolve(msg("This connection no longer has permission to change access here."));
    case "stale-snapshot":
      return resolve(msg("Access data is not current. Refresh and try again."));
    case "self-revoke":
      return resolve(msg("You cannot revoke the device you are currently using."));
    case "target-not-found":
      return resolve(msg("That item changed or was already removed."));
    case "verification-mismatch":
      return resolve(msg("The verification code changed. Review the request again."));
  }
}

export function sessionDeviceType({
  client: info,
}: Pick<ServerClientSessionRecord, "client">): AuthClientMetadataDeviceType {
  return info.deviceType;
}

function describeSafeConnectClient(
  client:
    | {
        readonly label?: string;
        readonly os?: string;
        readonly browser?: string;
        readonly ipAddress?: string;
        readonly deviceType: AuthClientMetadataDeviceType;
      }
    | undefined,
  resolve: MessageResolver = mSource,
): string {
  if (!client) return resolve(msg("Unknown device"));
  const parts = [
    sanitizeAccessLabel(client.label),
    sanitizeAccessLabel(client.os),
    sanitizeAccessLabel(client.browser),
    sanitizeAccessLabel(client.ipAddress),
  ].filter((value): value is string => value !== null);
  if (parts.length > 0) return [...new Set(parts)].join(", ");
  return resolveDeviceTypeLabel(client.deviceType, resolve) ?? resolve(msg("Unknown device"));
}

function safeConnectDeviceName(
  client:
    | {
        readonly label?: string;
        readonly os?: string;
        readonly browser?: string;
        readonly deviceType: AuthClientMetadataDeviceType;
      }
    | undefined,
  resolve: MessageResolver = mSource,
): string {
  if (!client) return resolve(msg("this device"));
  return (
    sanitizeAccessLabel(client.label) ??
    sanitizeAccessLabel(client.os) ??
    sanitizeAccessLabel(client.browser) ??
    resolveDeviceTypeLabel(client.deviceType, resolve) ??
    resolve(msg("this device"))
  );
}

export function describeSafeConnectEntry(
  {
    client: info,
  }: {
    readonly client?:
      | {
          readonly label?: string;
          readonly os?: string;
          readonly browser?: string;
          readonly ipAddress?: string;
          readonly deviceType: AuthClientMetadataDeviceType;
        }
      | undefined;
  },
  resolve: MessageResolver = mSource,
): string {
  return describeSafeConnectClient(info, resolve);
}

export function safeConnectEntryName(
  {
    client: info,
  }: {
    readonly client?:
      | {
          readonly label?: string;
          readonly os?: string;
          readonly browser?: string;
          readonly deviceType: AuthClientMetadataDeviceType;
        }
      | undefined;
  },
  resolve: MessageResolver = mSource,
): string {
  return safeConnectDeviceName(info, resolve);
}
