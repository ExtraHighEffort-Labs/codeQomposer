import {
  type AuthAccessSnapshot,
  type AuthClientSession,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  EnvironmentAuthorizationError,
  type MachineHandoff,
  type MachineHandoffInput,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { RpcClientError } from "effect/rpc";
import { describe, expect, it } from "vite-plus/test";
import { receivedPrompt } from "./Harbor.logic";

import {
  formatHandoffError,
  handoffListsEqual,
  INBOX_CONNECTION_REFRESH_MIN_INTERVAL_MS,
  INBOX_FOCUS_REFRESH_MIN_INTERVAL_MS,
  isUnsupportedHandoffError,
  MACHINE_HANDOFF_MAX_DRAFT_LENGTH,
  resolveHandoffSessions,
  shouldRefreshInbox,
  validateHandoffSend,
} from "./machineHandoff.logic";

const NOW_MS = Date.parse("2026-12-18T18:00:00.000Z");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const PEER_SESSION_ID = AuthSessionId.make("sess-peer");
const CURRENT_SESSION_ID = AuthSessionId.make("sess-current");

const makeSession = (overrides: Partial<AuthClientSession> = {}): AuthClientSession => ({
  sessionId: PEER_SESSION_ID,
  subject: "one-time-token",
  scopes: [AuthOrchestrationReadScope],
  method: "browser-session-cookie",
  client: {
    deviceType: "tablet",
    label: "Studio iPad",
    os: "iPadOS",
    browser: "Safari",
  },
  issuedAt: DateTime.makeUnsafe("2026-12-18T17:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2026-12-25T17:00:00.000Z"),
  lastConnectedAt: DateTime.makeUnsafe("2026-12-18T17:30:00.000Z"),
  connected: true,
  current: false,
  ...overrides,
});

const makeHandoffInput = (overrides: Partial<MachineHandoffInput> = {}): MachineHandoffInput => ({
  id: "11111111-1111-4111-8111-111111111111",
  targetSessionId: PEER_SESSION_ID,
  projectId: PROJECT_ID,
  threadId: THREAD_ID,
  tool: "files",
  file: { path: "src/app.ts", line: 12 },
  previewTabId: null,
  draft: "Check this edge case",
  sinceMs: NOW_MS - 60_000,
  ...overrides,
});

const makeHandoff = (overrides: Partial<MachineHandoff> = {}): MachineHandoff => ({
  ...makeHandoffInput(),
  sentAtMs: NOW_MS,
  sourceLabel: "Work laptop",
  ...overrides,
});

describe("resolveHandoffSessions", () => {
  it("preserves the receiving draft and appends a repeated transfer only once", () => {
    const merged = receivedPrompt("Check keyboard access.", "Include ferry times.");
    expect(merged).toBe("Check keyboard access.\n\nInclude ferry times.");
    expect(receivedPrompt(merged, "Include ferry times.")).toBe(merged);
    expect(receivedPrompt(merged, null)).toBe(merged);
    expect(receivedPrompt("", merged)).toBe(merged);
  });

  it("keeps paired sleeping devices and excludes self, service, expired and unauthorized sessions", () => {
    const snapshot: AuthAccessSnapshot = {
      pairingLinks: [],
      clientSessions: [
        makeSession({
          sessionId: CURRENT_SESSION_ID,
          current: true,
          client: { deviceType: "desktop", label: "Work laptop" },
        }),
        makeSession({
          sessionId: AuthSessionId.make("sess-offline"),
          client: { deviceType: "desktop", label: "Office laptop" },
          connected: false,
        }),
        makeSession({ sessionId: AuthSessionId.make("agent"), subject: "mcp-client" }),
        makeSession({
          sessionId: AuthSessionId.make("sess-expired"),
          expiresAt: DateTime.makeUnsafe("2026-12-18T17:59:59.000Z"),
        }),
        makeSession({
          sessionId: AuthSessionId.make("sess-no-read"),
          scopes: [],
          permissions: [],
        }),
        makeSession({
          sessionId: AuthSessionId.make("sess-legacy-parent-denied"),
          scopes: [AuthOrchestrationOperateScope],
          permissions: [AuthOrchestrationOperateScope],
        }),
        makeSession({
          sessionId: AuthSessionId.make("sess-older-live"),
          issuedAt: DateTime.makeUnsafe("2026-12-18T16:00:00.000Z"),
          client: { deviceType: "mobile", label: "token=secret123" },
        }),
        makeSession({
          sessionId: PEER_SESSION_ID,
          issuedAt: DateTime.makeUnsafe("2026-12-18T17:30:00.000Z"),
          client: { deviceType: "tablet", label: "Studio iPad" },
        }),
      ],
    };

    const resolved = resolveHandoffSessions({ snapshot, nowMs: NOW_MS });
    expect(resolved.viewerLabel).toBe("Work laptop");
    expect(resolved.currentSessionId).toBe(CURRENT_SESSION_ID);
    expect(resolved.targetsKnown).toBe(true);
    expect(resolved.targets).toEqual([
      { id: PEER_SESSION_ID, label: "Studio iPad" },
      { id: AuthSessionId.make("sess-older-live"), label: "Phone" },
      { id: AuthSessionId.make("sess-offline"), label: "Office laptop" },
    ]);
    const duplicate = makeSession({ sessionId: AuthSessionId.make("another-ipad") });
    const paired = resolveHandoffSessions({
      snapshot: { ...snapshot, clientSessions: [...snapshot.clientSessions, duplicate] },
      nowMs: NOW_MS,
    }).targets.filter((target) => target.label.startsWith("Studio iPad"));
    expect(paired).toHaveLength(2);
    expect(paired[0]?.label).not.toBe(paired[1]?.label);
    expect(paired.every((target) => !target.label.includes(target.id))).toBe(true);
  });

  it("reports unknown targets when the access snapshot has not loaded", () => {
    expect(resolveHandoffSessions({ snapshot: null })).toEqual({
      viewerLabel: "This device",
      currentSessionId: null,
      targets: [],
      targetsKnown: false,
    });
  });
});

describe("validateHandoffSend", () => {
  const base = {
    handoff: makeHandoffInput(),
    projectId: PROJECT_ID,
    threadId: THREAD_ID,
    connected: true,
    canReadOrchestration: true,
    canReadAccess: true,
    canOperateOrchestration: true,
    targetsKnown: true,
    targets: [{ id: PEER_SESSION_ID, label: "Studio iPad" }],
  };

  it.each([
    [{ ...base, connected: false }, "offline"],
    [{ ...base, canReadOrchestration: false }, "missing-orchestration-read"],
    [{ ...base, canReadAccess: false }, "missing-access-read"],
    [{ ...base, canOperateOrchestration: false }, "missing-orchestration-operate"],
    [{ ...base, projectId: ProjectId.make("other-project") }, "wrong-workspace"],
    [{ ...base, threadId: ThreadId.make("other-thread") }, "wrong-workspace"],
    [{ ...base, handoff: makeHandoffInput({ id: "   " }) }, "missing-request-id"],
    [{ ...base, targetsKnown: false }, "targets-loading"],
    [
      { ...base, handoff: makeHandoffInput({ targetSessionId: CURRENT_SESSION_ID }) },
      "target-unavailable",
    ],
    [
      {
        ...base,
        handoff: makeHandoffInput({ draft: "a".repeat(MACHINE_HANDOFF_MAX_DRAFT_LENGTH + 1) }),
      },
      "draft-too-long",
    ],
  ] as const)("rejects invalid send as %s", (input, reason) => {
    const result = validateHandoffSend(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(reason);
  });

  it("allows a valid handoff at the exact draft limit", () => {
    expect(
      validateHandoffSend({
        ...base,
        handoff: makeHandoffInput({ draft: "a".repeat(MACHINE_HANDOFF_MAX_DRAFT_LENGTH) }),
      }),
    ).toEqual({ ok: true });
  });
});

describe("shouldRefreshInbox", () => {
  const base = {
    trigger: "focus" as const,
    connected: true,
    canReadOrchestration: true,
    visible: true,
    inFlight: false,
    unsupported: false,
    nowMs: NOW_MS,
    lastAttemptAtMs: null as number | null,
  };

  it.each([
    [{ ...base, connected: false }, false],
    [{ ...base, canReadOrchestration: false }, false],
    [{ ...base, inFlight: true }, false],
    [{ ...base, trigger: "focus" as const, visible: false }, false],
    [{ ...base, trigger: "focus" as const, unsupported: true }, false],
    [
      {
        ...base,
        trigger: "focus" as const,
        lastAttemptAtMs: NOW_MS - INBOX_FOCUS_REFRESH_MIN_INTERVAL_MS + 1,
      },
      false,
    ],
    [
      {
        ...base,
        trigger: "focus" as const,
        lastAttemptAtMs: NOW_MS - INBOX_FOCUS_REFRESH_MIN_INTERVAL_MS,
      },
      true,
    ],
    [
      {
        ...base,
        trigger: "connection" as const,
        lastAttemptAtMs: NOW_MS - INBOX_CONNECTION_REFRESH_MIN_INTERVAL_MS + 1,
      },
      false,
    ],
    [
      {
        ...base,
        trigger: "connection" as const,
        lastAttemptAtMs: NOW_MS - INBOX_CONNECTION_REFRESH_MIN_INTERVAL_MS,
      },
      true,
    ],
    [{ ...base, trigger: "mount" as const, lastAttemptAtMs: null }, true],
    [{ ...base, trigger: "mount" as const, lastAttemptAtMs: NOW_MS - 60_000 }, false],
    [
      {
        ...base,
        trigger: "manual" as const,
        unsupported: true,
        visible: false,
        lastAttemptAtMs: NOW_MS,
      },
      true,
    ],
  ] as const)("returns %s", (input, expected) => {
    expect(shouldRefreshInbox(input)).toBe(expected);
  });
});

describe("handoff error classification and equality", () => {
  it("recognizes older-server unknown request tags without hiding auth or generic defects", () => {
    const serverDie = Cause.die("Unknown request tag: machineHandoff.inbox");
    const wrappedDefect = Cause.fail(
      new RpcClientError.RpcClientError({
        reason: new RpcClientError.RpcClientDefect({
          message: "RPC defect",
          cause: "Unknown request tag: machineHandoff.inbox",
        }),
      }),
    );
    const authFailure = Cause.fail(
      new EnvironmentAuthorizationError({
        requiredScope: AuthOrchestrationReadScope,
        message: "Forbidden",
      }),
    );
    const mixed = Cause.combine(serverDie, authFailure);

    expect(isUnsupportedHandoffError(serverDie)).toBe(true);
    expect(isUnsupportedHandoffError(wrappedDefect)).toBe(true);
    expect(isUnsupportedHandoffError(authFailure)).toBe(false);
    expect(isUnsupportedHandoffError(mixed)).toBe(false);
    expect(isUnsupportedHandoffError(Cause.die(new TypeError("boom")))).toBe(false);
    expect(formatHandoffError(serverDie, "send")).toContain("does not support device handoff");
    expect(formatHandoffError(authFailure, "dismiss")).toContain("does not have permission");
  });

  it("treats identical handoff snapshots as equal to avoid churn", () => {
    const first = [makeHandoff()];
    const same = [makeHandoff()];
    const changed = [makeHandoff({ draft: "Updated draft" })];
    expect(handoffListsEqual(first, same)).toBe(true);
    expect(handoffListsEqual(first, changed)).toBe(false);
  });
});
