import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  ProjectId,
  ThreadId,
  type AuthClientSession,
  type AuthEnvironmentScope,
  type MachineHandoffInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as AuthPairingLinks from "../persistence/AuthPairingLinks.ts";
import * as MachineHandoff from "./MachineHandoff.ts";

const SEND_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
];
const READ_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [AuthOrchestrationReadScope];

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const sessionId = (name: string) => AuthSessionId.make(name);
const projectId = ProjectId.make("project-1");
const otherProjectId = ProjectId.make("project-2");
const threadId = ThreadId.make("thread-1");

function makeSessionRecord(input: {
  readonly id: string;
  readonly subject?: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly label?: string;
  readonly browser?: string;
  readonly os?: string;
  readonly expiresAtMs?: number;
  readonly connected?: boolean;
}): AuthClientSession {
  const issuedAt = DateTime.makeUnsafe(0);
  const expiresAt = DateTime.makeUnsafe(input.expiresAtMs ?? 2 * 60 * 60 * 1_000);
  const scopes = input.scopes ?? SEND_SCOPES;
  return {
    sessionId: sessionId(input.id),
    subject: input.subject ?? "one-time-token",
    scopes,
    permissions: scopes,
    method: "dpop-access-token",
    client: {
      ...(input.label === undefined ? {} : { label: input.label }),
      ...(input.browser === undefined ? {} : { browser: input.browser }),
      ...(input.os === undefined ? {} : { os: input.os }),
      deviceType: "desktop",
      ipAddress: "10.0.0.99",
      userAgent: "SensitiveAgent/1.0 token=secret",
    },
    issuedAt,
    expiresAt,
    lastConnectedAt: issuedAt,
    connected: input.connected ?? true,
    current: false,
  };
}

function toCaller(session: AuthClientSession): EnvironmentAuth.AuthenticatedSession {
  return {
    sessionId: session.sessionId,
    subject: session.subject,
    method: session.method,
    scopes: session.scopes,
    expiresAt: session.expiresAt,
  };
}

function makeInput(overrides: Partial<MachineHandoffInput> = {}): MachineHandoffInput {
  return {
    id: uuid(1),
    targetSessionId: sessionId("target"),
    projectId,
    threadId,
    tool: "agent",
    file: { path: "src/app/page.tsx", line: 42 },
    previewTabId: null,
    draft: "sensitive draft text",
    sinceMs: 1_000,
    ...overrides,
  };
}

function makeTestLayer(world: {
  sessions: Array<AuthClientSession>;
  projects?: Set<ProjectId>;
  threads?: Map<ThreadId, { projectId: ProjectId; deletedAt: DateTime.Utc | null }>;
}) {
  const projects = world.projects ?? new Set([projectId, otherProjectId]);
  const threads = world.threads ?? new Map([[threadId, { projectId, deletedAt: null }]]);

  return MachineHandoff.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          listSessions: () => Effect.succeed(world.sessions),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (id) =>
            Effect.succeed(
              projects.has(id)
                ? Option.some({ projectId: id } as unknown as ProjectStore.ProjectRow)
                : Option.none(),
            ),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: (id) =>
            Effect.succeed(
              (threads.get(id) ?? null) as unknown as ReturnType<
                ProjectionStore.ProjectionStoreV2["Service"]["findThread"]
              > extends Effect.Effect<infer A, unknown>
                ? A
                : never,
            ),
        }),
      ),
    ),
  );
}

describe("MachineHandoff", () => {
  it.effect(
    "delivers only to the matching paired session, survives reconnect, and hides drafts from others",
    () => {
      const sender = makeSessionRecord({
        id: "sender",
        label: "  Studio\nLaptop  ",
      });
      const target = makeSessionRecord({
        id: "target",
        scopes: READ_SCOPES,
        connected: false,
      });
      const bystander = makeSessionRecord({ id: "bystander", scopes: SEND_SCOPES });
      const world = { sessions: [sender, target, bystander] };

      return Effect.gen(function* () {
        const handoff = yield* MachineHandoff.MachineHandoff;
        const sent = yield* handoff.send(makeInput(), toCaller(sender));

        expect(sent.sentAtMs).toBe(0);
        expect(sent.sourceLabel).toBe("Studio Laptop");
        expect(sent.draft).toBe("sensitive draft text");

        expect(yield* handoff.inbox(toCaller(sender))).toEqual([]);
        expect(yield* handoff.inbox(toCaller(bystander))).toEqual([]);
        expect(yield* handoff.inbox(toCaller(target))).toEqual([sent]);

        expect(
          yield* handoff.dismiss({ id: sent.id }, toCaller(bystander)).pipe(Effect.flip),
        ).toMatchObject({ reason: "not-found" });

        world.sessions = [
          sender,
          makeSessionRecord({ id: "target", scopes: READ_SCOPES, connected: true }),
          bystander,
        ];
        expect(yield* handoff.inbox(toCaller(target))).toEqual([sent]);

        yield* handoff.dismiss({ id: sent.id }, toCaller(target));
        expect(yield* handoff.inbox(toCaller(target))).toEqual([]);
        expect(
          yield* handoff.dismiss({ id: sent.id }, toCaller(target)).pipe(Effect.flip),
        ).toMatchObject({ reason: "not-found" });
      }).pipe(Effect.provide(makeTestLayer(world)));
    },
  );

  it.effect(
    "treats repeated sends as idempotent, rejects conflicts, and avoids resurrecting dismissed handoffs",
    () => {
      const sender = makeSessionRecord({ id: "sender", browser: "Chrome", os: "Windows" });
      const target = makeSessionRecord({ id: "target", scopes: READ_SCOPES });
      const bystander = makeSessionRecord({ id: "bystander", scopes: SEND_SCOPES });

      return Effect.gen(function* () {
        const handoff = yield* MachineHandoff.MachineHandoff;
        const input = makeInput();

        const first = yield* handoff.send(input, toCaller(sender));
        expect(first.sourceLabel).toBe("Chrome on Windows");

        yield* TestClock.adjust("5 seconds");
        const retry = yield* handoff.send(
          { ...input, id: input.id.toUpperCase() },
          toCaller(sender),
        );
        expect(retry).toEqual(first);
        expect(yield* handoff.inbox(toCaller(target))).toHaveLength(1);

        expect(
          yield* handoff
            .send({ ...input, draft: "changed draft" }, toCaller(sender))
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "conflict" });

        expect(yield* handoff.send(input, toCaller(bystander)).pipe(Effect.flip)).toMatchObject({
          reason: "conflict",
        });

        yield* handoff.dismiss({ id: input.id }, toCaller(target));
        const retryAfterDismiss = yield* handoff.send(input, toCaller(sender));
        expect(retryAfterDismiss).toEqual(first);
        expect(yield* handoff.inbox(toCaller(target))).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer({ sessions: [sender, target, bystander] })));
    },
  );

  it.effect("enforces caller scopes, eligible live targets, and project/thread ownership", () => {
    const sender = makeSessionRecord({ id: "sender" });
    const noAccessRead = makeSessionRecord({
      id: "no-access-read",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const noOperate = makeSessionRecord({
      id: "no-operate",
      scopes: [AuthOrchestrationReadScope, AuthAccessReadScope],
    });
    const noReadTarget = makeSessionRecord({
      id: "no-read-target",
      scopes: [AuthAccessReadScope],
    });
    const expiredTarget = makeSessionRecord({
      id: "expired-target",
      scopes: READ_SCOPES,
      connected: true,
      expiresAtMs: 0,
    });
    const mcpTarget = makeSessionRecord({
      id: "mcp-target",
      subject: "mcp-client",
      scopes: READ_SCOPES,
    });
    const peerTarget = makeSessionRecord({
      id: "peer-target",
      subject: `${AuthPairingLinks.PEER_LINK_PAIRING_SUBJECT_PREFIX}auto`,
      scopes: READ_SCOPES,
    });
    const deletedThreadId = ThreadId.make("deleted-thread");
    const wrongProjectThreadId = ThreadId.make("other-project-thread");

    return Effect.gen(function* () {
      const handoff = yield* MachineHandoff.MachineHandoff;

      expect(
        yield* handoff.send(makeInput(), toCaller(noAccessRead)).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthAccessReadScope });
      expect(yield* handoff.send(makeInput(), toCaller(noOperate)).pipe(Effect.flip)).toMatchObject(
        { requiredPermission: AuthOrchestrationOperateScope },
      );

      expect(
        yield* handoff
          .send(makeInput({ targetSessionId: sender.sessionId }), toCaller(sender))
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "invalid-input" });

      for (const badTarget of [
        sessionId("missing"),
        noReadTarget.sessionId,
        expiredTarget.sessionId,
        mcpTarget.sessionId,
        peerTarget.sessionId,
      ]) {
        expect(
          yield* handoff
            .send(makeInput({ targetSessionId: badTarget }), toCaller(sender))
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "target-unavailable" });
      }

      for (const badRef of [
        { projectId: ProjectId.make("missing-project"), threadId },
        { projectId, threadId: deletedThreadId },
        { projectId, threadId: wrongProjectThreadId },
      ]) {
        expect(
          yield* handoff
            .send(makeInput({ ...badRef, targetSessionId: sessionId("target") }), toCaller(sender))
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "not-found" });
      }
    }).pipe(
      Effect.provide(
        makeTestLayer({
          sessions: [
            sender,
            makeSessionRecord({ id: "target", scopes: READ_SCOPES }),
            noAccessRead,
            noOperate,
            noReadTarget,
            expiredTarget,
            mcpTarget,
            peerTarget,
          ],
          projects: new Set([projectId, otherProjectId]),
          threads: new Map([
            [threadId, { projectId, deletedAt: null }],
            [deletedThreadId, { projectId, deletedAt: DateTime.makeUnsafe(1) }],
            [wrongProjectThreadId, { projectId: otherProjectId, deletedAt: null }],
          ]),
        }),
      ),
    );
  });

  it.effect(
    "rejects revoked callers on inbox and dismiss and omits private client metadata from sourceLabel",
    () => {
      const sender = makeSessionRecord({ id: "sender" });
      const target = makeSessionRecord({ id: "target", scopes: READ_SCOPES });
      const world = { sessions: [sender, target] };

      return Effect.gen(function* () {
        const handoff = yield* MachineHandoff.MachineHandoff;
        const sent = yield* handoff.send(makeInput(), toCaller(sender));
        expect(sent.sourceLabel).toBe("Desktop");
        expect(sent.sourceLabel).not.toContain("10.0.0.99");
        expect(sent.sourceLabel).not.toContain("SensitiveAgent");

        world.sessions = [sender];
        expect(yield* handoff.inbox(toCaller(target)).pipe(Effect.flip)).toMatchObject({
          reason: "unavailable",
        });
        expect(
          yield* handoff.dismiss({ id: sent.id }, toCaller(target)).pipe(Effect.flip),
        ).toMatchObject({ reason: "unavailable" });
      }).pipe(Effect.provide(makeTestLayer(world)));
    },
  );

  it.effect("expires handoffs and enforces bounded per-target and host capacity", () => {
    const sender = makeSessionRecord({ id: "sender" });
    const targets = Array.from({ length: 5 }, (_, index) =>
      makeSessionRecord({ id: `target-${index}`, scopes: READ_SCOPES }),
    );

    return Effect.gen(function* () {
      const handoff = yield* MachineHandoff.MachineHandoff;
      const firstTarget = targets[0]!;

      for (let i = 0; i < MachineHandoff.MACHINE_HANDOFF_MAX_PENDING_PER_TARGET; i++) {
        yield* handoff.send(
          makeInput({ id: uuid(100 + i), targetSessionId: firstTarget.sessionId }),
          toCaller(sender),
        );
      }

      expect(
        yield* handoff
          .send(
            makeInput({ id: uuid(999), targetSessionId: firstTarget.sessionId }),
            toCaller(sender),
          )
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "capacity-exceeded" });

      // Idempotent retry still succeeds even when the target inbox is full.
      yield* handoff.send(
        makeInput({ id: uuid(100), targetSessionId: firstTarget.sessionId }),
        toCaller(sender),
      );

      let nextId = 200;
      for (let t = 1; t < 4; t++) {
        for (let i = 0; i < MachineHandoff.MACHINE_HANDOFF_MAX_PENDING_PER_TARGET; i++) {
          yield* handoff.send(
            makeInput({ id: uuid(nextId++), targetSessionId: targets[t]!.sessionId }),
            toCaller(sender),
          );
        }
      }

      expect(
        yield* handoff
          .send(
            makeInput({ id: uuid(998), targetSessionId: targets[4]!.sessionId }),
            toCaller(sender),
          )
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "capacity-exceeded" });

      yield* TestClock.adjust(`${MachineHandoff.MACHINE_HANDOFF_TTL_MS} millis`);
      expect(yield* handoff.inbox(toCaller(firstTarget))).toEqual([]);
      const sentAfterExpiry = yield* handoff.send(
        makeInput({ id: uuid(100), targetSessionId: firstTarget.sessionId }),
        toCaller(sender),
      );
      expect(sentAfterExpiry.sentAtMs).toBe(MachineHandoff.MACHINE_HANDOFF_TTL_MS);
    }).pipe(Effect.provide(makeTestLayer({ sessions: [sender, ...targets] })));
  });
});
