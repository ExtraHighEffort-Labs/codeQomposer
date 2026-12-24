import {
  type AuthAccessSnapshot,
  type AuthClientSession,
  type AuthConnectDevice,
  type AuthPairingLink,
  AuthSessionId,
  EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  type PendingAccessAction,
  partitionAccessSnapshot,
  resolveAccessViewState,
  resolvePairingLinkDisplayName,
  resolveSessionDisplayName,
  resolveStageNodes,
  sanitizeAccessLabel,
  validatePendingAccessActionExecution,
} from "./MachineAccess.logic";

const HOST_A = EnvironmentId.make("env-host-a");
const HOST_B = EnvironmentId.make("env-host-b");
const NOW_MS = Date.parse("2026-12-18T18:00:00.000Z");

const makeSession = (overrides: Partial<AuthClientSession> = {}): AuthClientSession => ({
  sessionId: AuthSessionId.make("sess-peer"),
  subject: "one-time-token",
  scopes: ["orchestration:read"],
  method: "browser-session-cookie",
  client: {
    deviceType: "tablet",
    os: "iPadOS",
    browser: "Safari",
  },
  issuedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2026-12-25T10:00:00.000Z"),
  lastConnectedAt: DateTime.makeUnsafe("2026-12-17T12:00:00.000Z"),
  connected: false,
  current: false,
  ...overrides,
});

const makeLink = (overrides: Partial<AuthPairingLink> = {}): AuthPairingLink => ({
  id: "link-1",
  scopes: ["orchestration:read"],
  subject: "one-time-token",
  createdAt: DateTime.makeUnsafe("2026-12-18T17:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2026-12-20T17:00:00.000Z"),
  ...overrides,
});

const makeDevice = (overrides: Partial<AuthConnectDevice> = {}): AuthConnectDevice => ({
  proofKeyThumbprint: "thumbprint-1",
  verificationCode: "ABCD-2345",
  approvedAt: DateTime.makeUnsafe("2026-12-17T08:00:00.000Z"),
  ...overrides,
});

describe("sanitizeAccessLabel and fallback naming", () => {
  it.each([
    ["Living room iPad", "Living room iPad"],
    ["  Desk\u0007top  ", "Desktop"],
    ["https://host.example/pair#token=abc123", null],
    ["Bearer eyJhbGciOiJIUzI1NiJ9.secret", null],
    ["t3_pair_abcdef123456", null],
    ["a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6", null],
    ["0123456789abcdef0123456789abcdef", null],
    ["", null],
  ] as const)("sanitizes %j", (raw, expected) => {
    expect(sanitizeAccessLabel(raw)).toBe(expected);
  });

  it("never falls back to arbitrary raw subjects or leaked labels", () => {
    const secretLabel = makeSession({
      subject: "opaque-internal-subject",
      client: { deviceType: "unknown", label: "token=supersecret123" },
    });
    expect(resolveSessionDisplayName(secretLabel)).toBe("Unnamed client");
    expect(
      resolveSessionDisplayName(
        makeSession({ subject: "cloud-connect", client: { deviceType: "unknown" } }),
      ),
    ).toBe("T3 Connect device");
    expect(
      resolvePairingLinkDisplayName({
        label: "https://host.example/pair?code=1234",
      }),
    ).toBe("Pairing link");
  });
});

describe("resolveAccessViewState", () => {
  const base = {
    enabled: true,
    connectionPhase: "connected",
    sessionPending: false,
    sessionError: false,
    authenticated: true,
    canReadAccess: true,
    canWriteAccess: true,
    queryPending: false,
    queryError: null,
    hasSnapshot: true,
  };

  it.each([
    [{ ...base, enabled: false }, "disabled"],
    [{ ...base, connectionPhase: "connecting" }, "connecting"],
    [{ ...base, connectionPhase: "offline" }, "offline"],
    [{ ...base, canReadAccess: false, canWriteAccess: false }, "unauthorized"],
    [{ ...base, canReadAccess: false, canWriteAccess: true }, "write-only"],
    [{ ...base, hasSnapshot: false, queryError: "boom" }, "error"],
    [{ ...base, hasSnapshot: false, queryPending: true }, "loading"],
    [
      {
        ...base,
        authenticated: false,
        canReadAccess: false,
        canWriteAccess: false,
        sessionPending: true,
      },
      "session-loading",
    ],
    [{ ...base, authenticated: false, sessionError: true }, "session-error"],
    [base, "ready"],
  ] as const)("maps state to %s", (input, expected) => {
    expect(resolveAccessViewState(input)).toBe(expected);
  });
});

describe("partitionAccessSnapshot", () => {
  it("separates active sessions, past sessions, unexpired unused links, and connect requests", () => {
    const snapshot: AuthAccessSnapshot = {
      clientSessions: [
        makeSession({
          sessionId: AuthSessionId.make("sess-past"),
          connected: false,
          current: false,
        }),
        makeSession({ sessionId: AuthSessionId.make("sess-cur"), connected: true, current: true }),
        makeSession({
          sessionId: AuthSessionId.make("sess-live"),
          connected: true,
          current: false,
        }),
      ],
      pairingLinks: [
        makeLink({ id: "link-unused" }),
        makeLink({
          id: "link-expired",
          expiresAt: DateTime.makeUnsafe("2026-12-18T17:59:59.000Z"),
        }),
        makeLink({
          id: "link-connect-req",
          connectDeviceRequest: { verificationCode: "WXYZ-6789" },
        }),
      ],
    };

    const result = partitionAccessSnapshot(snapshot, NOW_MS);
    expect(result.clientSessions.map((s) => s.sessionId)).toEqual([
      "sess-cur",
      "sess-live",
      "sess-past",
    ]);
    expect(result.activeSessions.map((s) => s.sessionId)).toEqual(["sess-cur", "sess-live"]);
    expect(result.pastSessions.map((s) => s.sessionId)).toEqual(["sess-past"]);
    expect(result.unusedPairingLinks.map((l) => l.id)).toEqual(["link-unused"]);
    expect(result.connectDeviceRequests.map((l) => l.id)).toEqual(["link-connect-req"]);
    expect(result.connectDevices).toBeNull();
  });
});

describe("resolveStageNodes", () => {
  it("keeps current session distinct from the reviewed peer and counts hidden entries", () => {
    const partitioned = partitionAccessSnapshot(
      {
        clientSessions: [
          makeSession({
            sessionId: AuthSessionId.make("sess-cur"),
            current: true,
            connected: true,
          }),
          makeSession({ sessionId: AuthSessionId.make("sess-a"), connected: true }),
          makeSession({ sessionId: AuthSessionId.make("sess-b"), connected: false }),
        ],
        pairingLinks: [makeLink({ id: "link-a" }), makeLink({ id: "link-b" })],
      },
      NOW_MS,
    );

    const nodes = resolveStageNodes({
      clientSessions: partitioned.clientSessions,
      unusedPairingLinks: partitioned.unusedPairingLinks,
      selected: null,
      pendingAction: {
        kind: "revoke-client",
        environmentId: HOST_A,
        sessionId: AuthSessionId.make("sess-b"),
        targetLabel: "iPad",
        targetDetail: "Safari",
        isConnectDevice: false,
      },
    });

    expect(nodes.currentSession?.sessionId).toBe("sess-cur");
    expect(nodes.peerSession?.sessionId).toBe("sess-b");
    expect(nodes.hiddenSessionCount).toBe(1);
    expect(nodes.featuredLink?.id).toBe("link-a");
    expect(nodes.extraLinkCount).toBe(1);
  });
});

describe("validatePendingAccessActionExecution", () => {
  const partitioned = partitionAccessSnapshot(
    {
      clientSessions: [
        makeSession({ sessionId: AuthSessionId.make("sess-cur"), current: true, connected: true }),
        makeSession({
          sessionId: AuthSessionId.make("sess-peer"),
          current: false,
          connected: true,
        }),
      ],
      pairingLinks: [
        makeLink({ id: "link-unused" }),
        makeLink({
          id: "link-req",
          connectDeviceRequest: { verificationCode: "ABCD-2345" },
        }),
      ],
      connectDevices: [makeDevice({ proofKeyThumbprint: "tp-1", verificationCode: "ABCD-2345" })],
    },
    NOW_MS,
  );

  const baseInput = {
    currentEnvironmentId: HOST_A,
    connected: true,
    canWriteNow: true,
    clientsKnown: true,
    nowMs: NOW_MS,
    clientSessions: partitioned.clientSessions,
    unusedPairingLinks: partitioned.unusedPairingLinks,
    connectDeviceRequests: partitioned.connectDeviceRequests,
    connectDevices: partitioned.connectDevices,
  };

  const revokePeer: PendingAccessAction = {
    kind: "revoke-client",
    environmentId: HOST_A,
    sessionId: AuthSessionId.make("sess-peer"),
    targetLabel: "iPad",
    targetDetail: "Safari",
    isConnectDevice: false,
  };

  it("allows matching host, live write permission, fresh snapshot, and non-current target", () => {
    expect(validatePendingAccessActionExecution({ ...baseInput, pending: revokePeer })).toEqual({
      ok: true,
      action: revokePeer,
    });
  });

  it("refuses wrong host, offline, missing permission, stale snapshot, self-revoke, and vanished target", () => {
    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        currentEnvironmentId: HOST_B,
        pending: revokePeer,
      }),
    ).toEqual({ ok: false, reason: "wrong-host" });

    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        connected: false,
        pending: revokePeer,
      }),
    ).toEqual({ ok: false, reason: "offline" });

    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        canWriteNow: false,
        pending: revokePeer,
      }),
    ).toEqual({ ok: false, reason: "unauthorized" });

    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        clientsKnown: false,
        pending: revokePeer,
      }),
    ).toEqual({ ok: false, reason: "stale-snapshot" });

    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        pending: { ...revokePeer, sessionId: AuthSessionId.make("sess-cur") },
      }),
    ).toEqual({ ok: false, reason: "self-revoke" });

    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        pending: { ...revokePeer, sessionId: AuthSessionId.make("sess-missing") },
      }),
    ).toEqual({ ok: false, reason: "target-not-found" });
  });

  it("keeps link deletion distinct from connect requests, checks expiry, and checks verification codes", () => {
    const deleteLink: PendingAccessAction = {
      kind: "delete-link",
      environmentId: HOST_A,
      linkId: "link-unused",
      targetLabel: "Pairing link",
      targetDetail: "Created now",
    };
    expect(validatePendingAccessActionExecution({ ...baseInput, pending: deleteLink }).ok).toBe(
      true,
    );
    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        nowMs: Date.parse("2026-12-21T00:00:00.000Z"),
        pending: deleteLink,
      }),
    ).toEqual({ ok: false, reason: "target-not-found" });
    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        pending: { ...deleteLink, linkId: "link-req" },
      }),
    ).toEqual({ ok: false, reason: "target-not-found" });

    const approveReq: PendingAccessAction = {
      kind: "approve-connect-request",
      environmentId: HOST_A,
      linkId: "link-req",
      verificationCode: "WRONG-0000",
      targetLabel: "Phone",
      targetDetail: "Phone",
    };
    expect(validatePendingAccessActionExecution({ ...baseInput, pending: approveReq })).toEqual({
      ok: false,
      reason: "verification-mismatch",
    });
    expect(
      validatePendingAccessActionExecution({
        ...baseInput,
        pending: { ...approveReq, verificationCode: "ABCD-2345" },
      }).ok,
    ).toBe(true);
  });
});
