import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  type ProjectRole,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { draft, layerStore } from "../../testkit/RoleFixtures.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import { assertTargetWithinLimits, loadCaller, readThread } from "./threadAccess.ts";

const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
const claudeCode: McpInvocationContext.McpClientCaller = {
  sessionId: "thread-access",
  label: "Claude Code",
  access: "full-access",
};
const client: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:thread-access"),
  requestNamespace: "client:thread-access",
  thread: undefined,
  client: claudeCode,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const linksHint =
  "Thread ids belong to one environment: for a thread on a linked one, find it with `t3_environment_links` and pass its `environmentId` to a tool that takes one.";

const makeThreadsLayer = () => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerOrchestrator = Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "thread-access" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
  return ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
  );
};

const readBare = (
  existing: ReadonlyArray<ThreadId>,
  scope: McpInvocationContext.McpInvocationScope = client,
  threadId: ThreadId = bareId,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const [index, id] of existing.entries()) {
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${index}:${id}`),
        threadId: id,
        projectId: ProjectId.make("project:thread-access"),
        title: id,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }
    return yield* readThread(threadId).pipe(Effect.flip);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(makeThreadsLayer()),
  );

it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
  Effect.gen(function* () {
    const error = yield* readBare([ThreadId.make(`mcp:${bareId}`)]);

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`mcp:${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("points an attached thread's thread_ context id at the thread it names", () =>
  Effect.gen(function* () {
    const error = yield* readBare([bareId], client, ThreadId.make(`thread_${bareId}`));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("identifies the target and effective caller ceiling when a thread write is refused", () =>
  Effect.gen(function* () {
    for (const [runtimeMode, interactionMode, code] of [
      ["approval-required", "default", "runtime_mode_escalation_denied"],
      ["full-access", "plan", "interaction_mode_escalation_denied"],
      ["approval-required", "plan", "runtime_mode_escalation_denied"],
    ] as const) {
      const target = liveThreadShell(bareId, { runtimeMode: "full-access" });
      const error = yield* assertTargetWithinLimits({ runtimeMode, interactionMode }, target).pipe(
        Effect.flip,
      );

      expect(error.code).toBe(code);
      expect(error.message).toContain(bareId);
      expect(error.message).toContain("full-access/default");
      expect(error.message).toContain(`${runtimeMode}/${interactionMode}`);
      expect(error.message).not.toMatch(/child|parent mode/i);
    }
  }),
);

it.effect("tells callers when an environmentId was passed as threadId", () =>
  Effect.gen(function* () {
    const error = yield* readBare([], client, ThreadId.make(client.environmentId));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain("this environment's id, not a thread id");
    expect(error.message).toContain("t3-thread://v2/<environmentId>/<threadId>");
    expect(error.message).not.toContain("t3_environment_links");
  }),
);

const supervisedOrFull = ProviderInstanceId.make("supervised-or-full");
const provider: ServerProvider = {
  instanceId: supervisedOrFull,
  driver: ProviderDriverKind.make("muse"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  supportedRuntimeModes: ["approval-required", "full-access"],
};

interface LimitCase {
  readonly card?: ProjectRole["permissionMode"];
  readonly stored: RuntimeMode;
  readonly depth?: number;
  readonly chatProvider?: ProviderInstanceId;
  readonly callerProvider?: ProviderInstanceId;
  /** Damaged lineage: the chat names its own last task as its parent. */
  readonly loop?: true;
}

/** What a caller may hand on, `depth` delegations below a chat bound to a role with this card. */
const limitUnder = Effect.fnUntraced(function* (input: LimitCase) {
  const store = yield* RoleStore;
  const sink = yield* EventSink.EventSinkV2;
  const projectId = ProjectId.make("project:role-limit");
  const codex = ProviderInstanceId.make("codex");
  const depth = input.depth ?? 0;
  const at = (level: number) => ThreadId.make(`thread:role-limit-${level}`);
  for (let level = 0; level <= depth; level++) {
    const instanceId = (level === depth ? input.callerProvider : input.chatProvider) ?? codex;
    const parent = level > 0 ? at(level - 1) : input.loop ? at(depth) : null;
    yield* sink.write({
      events: [
        threadCreatedEvent(
          `role-limit:${level}`,
          makeThread(at(level), DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"), {
            projectId,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "test" },
            runtimeMode: level === depth ? input.stored : "full-access",
            lineage: {
              rootThreadId: at(0),
              parentThreadId: parent,
              relationshipToParent: parent === null ? null : "subagent",
            },
          }),
        ),
      ],
    });
  }
  if (input.card !== undefined) {
    yield* store.save({
      projectId,
      role: { ...draft("builder"), permissionMode: input.card },
      expectedRevision: null,
    });
    yield* store.bind({ projectId, threadId: at(0), roleId: "builder" });
  }
  const { limits } = yield* loadCaller().pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      ...client,
      client: undefined,
      thread: {
        threadId: at(depth),
        providerSessionId: "thread-access",
        providerInstanceId: input.callerProvider ?? codex,
      },
    }),
  );
  return limits.runtimeMode;
});

const makeRolesLayer = () =>
  layerStore.pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        name: "role-limit",
        providerRegistry: ProviderRegistryMock.layer([provider]),
      }),
    ),
  );

it.effect.each([
  ["an unbound chat keeps its own", { stored: "full-access" }, "full-access"],
  [
    "a card lowers a stale chat",
    { card: "approval-required", stored: "full-access" },
    "approval-required",
  ],
  ["a read-only card", { card: "read-only", stored: "full-access" }, "approval-required"],
  [
    "a stricter chat stays",
    { card: "full-access", stored: "approval-required" },
    "approval-required",
  ],
  [
    "Auto the chat's provider lacks",
    {
      card: "auto",
      stored: "full-access",
      chatProvider: supervisedOrFull,
      callerProvider: supervisedOrFull,
    },
    "approval-required",
  ],
  [
    "a nested task of a stale chat",
    { card: "auto-accept-edits", stored: "full-access", depth: 2 },
    "auto-accept-edits",
  ],
  [
    "a nested task when the role's provider lacks Auto",
    { card: "auto", stored: "full-access", depth: 2, chatProvider: supervisedOrFull },
    "approval-required",
  ],
  [
    "a task whose own provider lacks the card's Auto",
    { card: "auto", stored: "auto-accept-edits", depth: 1, callerProvider: supervisedOrFull },
    "auto-accept-edits",
  ],
  ["a nested task under no role", { stored: "full-access", depth: 2 }, "full-access"],
  ["parents that loop", { stored: "full-access", depth: 2, loop: true }, "full-access"],
] as const)("limits a caller to its role's card: %s", ([, input, expected]) =>
  Effect.gen(function* () {
    expect(yield* limitUnder(input)).toBe(expected);
  }).pipe(Effect.provide(makeRolesLayer())),
);
