import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const lockedInstanceId = ProviderInstanceId.make("codex-locked");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
  [lockedInstanceId, ["auto-accept-edits", "full-access"]],
  [ProviderInstanceId.make("ask-less"), ["auto-accept-edits", "full-access"]],
]);
const askLessInstanceId = ProviderInstanceId.make("ask-less");
const unreadyInstanceId = ProviderInstanceId.make("codex-unready");
const codexGapInstanceId = ProviderInstanceId.make("codex-gap");
const museInstanceId = ProviderInstanceId.make("muse");
const enforcedInstanceId = ProviderInstanceId.make("claudeAgent");
const designByInstance = new Map<ProviderInstanceId, NonNullable<ServerProvider["design"]>>([
  // An older host sends no protection and means "enforced".
  [providerInstanceId, { available: true }],
  [enforcedInstanceId, { available: true, protection: "enforced" }],
  [lockedInstanceId, { available: true }],
  [unreadyInstanceId, { available: false, detail: "Set up the sandbox first." }],
  [askLessInstanceId, { available: true, protection: "checked" }],
  [
    antigravityInstanceId,
    { available: true, protection: "checked", detail: "Asks before it changes files." },
  ],
  [museInstanceId, { available: true, protection: "checked" }],
  [codexGapInstanceId, { available: true, protection: "checked", detail: "Saved rules can run." }],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: ProviderDriverKind.make(
      instanceId.startsWith("codex") ? "codex" : String(instanceId),
    ),
    snapshot: {
      getSnapshot: Effect.succeed({
        ...(designByInstance.has(instanceId) ? { design: designByInstance.get(instanceId) } : {}),
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = (onLookup?: () => void) =>
  Layer.succeed(
    WorkspaceFolders.WorkspaceFolders,
    WorkspaceFolders.WorkspaceFolders.of({
      forThread(input) {
        onLookup?.();
        return Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace);
      },
      submodules: () => Effect.succeed([]),
      list: () => Effect.succeed({ folders: [] }),
      scan: () =>
        Effect.succeed({
          workspaceRoot: "/project-root",
          isGitRepository: false,
          codeWorkspaceFile: null,
          folders: [],
        }),
    }),
  );

function seededProjectStoreLayer(
  trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }> = [],
) {
  const database = SqlitePersistence.layerMemory;
  const store = ProjectStore.layer.pipe(Layer.provide(database));
  return Layer.effect(
    ProjectStore.ProjectStoreV2,
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make("event:runtime-policy:project"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-06-21T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/project-root",
          defaultModelSelection: null,
          scripts: [],
          trackedFolders: [...trackedFolders],
          createdAt: "2026-06-21T00:00:00.000Z",
          updatedAt: "2026-06-21T00:00:00.000Z",
        },
      });
      return projects;
    }),
  ).pipe(Layer.provide(store), Layer.provideMerge(database), Layer.orDie);
}

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  options?: {
    readonly workspaceFolders?: Layer.Layer<WorkspaceFolders.WorkspaceFolders>;
    readonly agentEnvironment?: Layer.Layer<AgentSourceControlEnvironment.AgentSourceControlEnvironment>;
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly trackedFolders?: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  },
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest(options?.settings ?? {}, policy)),
    Layer.provide(options?.agentEnvironment ?? AgentSourceControlEnvironment.layerNone),
    Layer.provide(options?.workspaceFolders ?? layerWorkspaceFoldersTest()),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(seededProjectStoreLayer(options?.trackedFolders)),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderDb = seededProjectStoreLayer([{ name: "api", path: "/tracked/api" }]);
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(layerTaskFolderDb),
  Layer.provide(NodeServices.layer),
);
const layerRealGitDriver = GitVcsDriver.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "runtime-policy-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);
const layerTaskFolderPolicy = layerWithPolicy(undefined, {
  trackedFolders: [{ name: "api", path: "/tracked/api" }],
  workspaceFolders: WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.mergeAll(layerTaskFolderStore, layerRealGitDriver, layerTaskFolderDb)),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
}).pipe(Layer.provideMerge(layerTaskFolderStore));

it.effect("resolves the checkpoint root without walking the workspace until turn start", () => {
  let lookups = 0;
  const workspaceFolders = layerWorkspaceFoldersTest(() => {
    lookups++;
  });
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
    assert.equal(lookups, 0);
    assert.equal(checkpoint.cwd, "/project-root");
    assert.isUndefined(checkpoint.workspace);
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.equal(lookups, 1);
    assert.equal(turn.cwd, checkpoint.cwd);
    assert.deepEqual(turn.workspace, trackedWorkspace);
  }).pipe(Effect.provide(layerWithPolicy(undefined, { workspaceFolders })));
});

it.effect(
  "hands a turn its checkout's forge variables, kept secret until an adapter reads them",
  () => {
    const checkouts: Array<string> = [];
    const agentEnvironment = Layer.succeed(
      AgentSourceControlEnvironment.AgentSourceControlEnvironment,
      AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
        forCheckout: (cwd) =>
          Effect.sync(() => {
            checkouts.push(cwd);
            return { GH_TOKEN: Redacted.make("work-token") };
          }),
      }),
    );
    return Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
      assert.isUndefined(checkpoint.environment);
      const turn = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(checkouts, ["/project-root"]);
      assert.notInclude(JSON.stringify(turn), "work-token");
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(turn), { GH_TOKEN: "work-token" });
    }).pipe(Effect.provide(layerWithPolicy(undefined, { agentEnvironment })));
  },
);

it.effect("leaves a provider instance's own GitHub token in charge of its agents", () =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.isUndefined(turn.environment);
  }).pipe(
    Effect.provide(
      layerWithPolicy(undefined, {
        agentEnvironment: Layer.succeed(
          AgentSourceControlEnvironment.AgentSourceControlEnvironment,
          AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
            forCheckout: Effect.fn("test.forCheckout")(function* () {
              return yield* Effect.succeed({ GH_TOKEN: Redacted.make("work-token") });
            }),
          }),
        ),
        settings: {
          providerInstances: {
            [modelSelection.instanceId]: {
              driver: "codex",
              environment: [{ name: "GH_TOKEN", value: "instance-token", sensitive: true }],
            },
          },
        },
      }),
    ),
  ),
);

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(antigravityInstanceId, "auto"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );
  it.effect("runs an execution turn in exactly the thread's mode, with no native override", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      for (const runtimeMode of [
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ] as const) {
        // An approvalPolicy or sandboxPolicy here would outrank the mode and be a stale setting.
        assert.deepEqual(
          yield* policy.resolve({
            thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
            modelSelection,
          }),
          { runtimeMode, interactionMode: "default", cwd: "/work" },
        );
      }
    }),
  );

  it.effect("designs read-only with nothing to approve, whatever the thread's own mode", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      for (const runtimeMode of [
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ] as const) {
        assert.deepEqual(
          yield* policy.resolve({
            thread: {
              ...makeThread({ now, worktreePath: "/work", runtimeMode }),
              interactionMode: "plan",
            },
            modelSelection,
            design: { mode: "design" },
          }),
          {
            runtimeMode: "approval-required",
            interactionMode: "default",
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly", networkAccess: false },
            cwd: "/work",
          },
        );
      }
    }),
  );

  it.effect(
    "pins Swarm reviewers to read-only access without connectors even on a resumed thread",
    () =>
      Effect.gen(function* () {
        const policy = yield* RuntimePolicy.RuntimePolicyV2;
        const thread = makeThread({
          now: yield* DateTime.now,
          worktreePath: "/work",
          runtimeMode: "full-access",
        });
        const reviewer = { ...thread, lineage: { ...thread.lineage, swarmReview: true as const } };
        const resolved = yield* policy.resolve({ thread: reviewer, modelSelection });
        assert.deepEqual(resolved, {
          ...RuntimePolicy.DESIGN_ACCESS,
          allowExternalConnectors: false,
          cwd: "/work",
        });
        for (const input of [
          {},
          { role: { permissionMode: "read-only" } },
          { role: { permissionMode: "full-access" } },
          { role: { permissionMode: "read-only" }, design: { mode: "design" } },
        ] as const) {
          for (const instanceId of [antigravityInstanceId, museInstanceId]) {
            const soft = yield* policy
              .resolve({
                ...input,
                thread: reviewer,
                modelSelection: { instanceId, model: "test-model" },
              })
              .pipe(Effect.flip);
            assert.equal(soft._tag, "RuntimePolicyDesignUnsupportedError");
          }
        }
      }),
  );

  it.effect("holds a read-only role read-only and refuses agents that can't", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({
        now: yield* DateTime.now,
        worktreePath: "/work",
        runtimeMode: "full-access",
      });
      const role = { permissionMode: "read-only" } as const;
      for (const instanceId of [providerInstanceId, enforcedInstanceId]) {
        const selection = { instanceId, model: "test-model" };
        assert.deepEqual(yield* policy.resolve({ thread, modelSelection: selection, role }), {
          ...RuntimePolicy.DESIGN_ACCESS,
          allowExternalConnectors: false,
          cwd: "/work",
        });
        // Design is already read-only and keeps the design tools.
        const designing = yield* policy.resolve({
          thread,
          modelSelection: selection,
          role,
          design: { mode: "design" },
        });
        assert.deepEqual(designing.sandboxPolicy, { type: "readOnly", networkAccess: false });
        assert.isUndefined(designing.allowExternalConnectors);
      }
      for (const design of [undefined, { mode: "design" }] as const) {
        for (const instanceId of [
          grokInstanceId,
          antigravityInstanceId,
          museInstanceId,
          codexGapInstanceId,
          askLessInstanceId,
          lockedInstanceId,
          unreadyInstanceId,
        ]) {
          const refused = yield* policy
            .resolve({ thread, modelSelection: { instanceId, model: "test-model" }, role, design })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "RuntimePolicyDesignUnsupportedError", instanceId);
          // The agent's own words alone would not say why the role can't run.
          assert.include(refused.message, "which this role needs", instanceId);
          const detail = designByInstance.get(instanceId)?.detail;
          if (detail) assert.include(refused.message, detail);
        }
      }
      // Stricter permissions win in either direction for a stale thread.
      const staleChat = yield* policy.resolve({
        thread,
        modelSelection,
        role: { permissionMode: "approval-required" },
      });
      assert.equal(staleChat.runtimeMode, "approval-required");
      const supervised = yield* policy.resolve({
        thread: { ...thread, runtimeMode: "approval-required" },
        modelSelection,
        role: { permissionMode: "full-access" },
      });
      assert.equal(supervised.runtimeMode, "approval-required");
    }),
  );

  it.effect("lets only a bound, eligible read-only role reach the handoff tools", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: "/work" });
      const role = {
        id: "critic",
        projectId,
        archived: false,
        permissionMode: "read-only",
      } as const;
      const resolve = (input: Partial<Parameters<typeof policy.resolve>[0]>) =>
        policy.resolve({ thread, modelSelection, role, ...input });
      assert.deepEqual(yield* resolve({}), {
        ...RuntimePolicy.DESIGN_ACCESS,
        allowExternalConnectors: false,
        roleHandoff: true,
        cwd: "/work",
      });
      const lineage = { ...thread.lineage, parentThreadId: thread.id };
      for (const [name, input] of Object.entries({
        "no role": { role: null },
        "an unbound permission": { role: { permissionMode: "read-only" } },
        archived: { role: { ...role, archived: true } },
        "another project": { role: { ...role, projectId: ProjectId.make("project:other") } },
        "a writable role": { role: { ...role, permissionMode: "full-access" } },
        "a Design turn": { design: { mode: "design" } },
        "Plan mode": { thread: { ...thread, interactionMode: "plan" } },
        "a Swarm reviewer": {
          thread: { ...thread, lineage: { ...thread.lineage, swarmReview: true } },
        },
        "a delegated worker": {
          thread: { ...thread, lineage: { ...lineage, relationshipToParent: "subagent" } },
        },
      } satisfies Record<string, Partial<Parameters<typeof policy.resolve>[0]>>)) {
        assert.notProperty(yield* resolve(input), "roleHandoff", name);
      }
      // A Design turn is read-only too, and an active role may read its teammates in one.
      const design = { mode: "design" } as const;
      assert.isTrue((yield* resolve({ design })).teamReads);
      for (const [name, input] of Object.entries({
        "no role": { design, role: null },
        archived: { design, role: { ...role, archived: true } },
        "a Code turn": { role: { ...role, permissionMode: "full-access" } },
        "a Swarm reviewer": {
          design,
          thread: { ...thread, lineage: { ...thread.lineage, swarmReview: true } },
        },
      } satisfies Record<string, Partial<Parameters<typeof policy.resolve>[0]>>)) {
        assert.notProperty(yield* resolve(input), "teamReads", name);
      }
    }).pipe(
      // Built apart from the suite's shared layer, which would keep its own settings.
      Effect.provide(layerWithPolicy(undefined, { settings: { features: { roles: true } } }), {
        local: true,
      }),
    ),
  );

  it.effect("keeps the handoff tools away while Agent Team is off", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: "/work" });
      const role = {
        id: "critic",
        projectId,
        archived: false,
        permissionMode: "read-only",
      } as const;
      assert.notProperty(yield* policy.resolve({ thread, modelSelection, role }), "roleHandoff");
    }).pipe(
      // Built apart from the suite's shared layer, which would keep its own settings.
      Effect.provide(layerWithPolicy(undefined, { settings: { features: { roles: false } } }), {
        local: true,
      }),
    ),
  );

  it.effect("fails a Design turn on a provider that offers none", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: "/work" });
      for (const [instanceId, reason] of [
        [grokInstanceId, "can't keep the project read-only"],
        [unreadyInstanceId, "Set up the sandbox first."],
        [lockedInstanceId, "can't keep the project read-only"],
      ] as const) {
        const selection = { instanceId, model: "test-model" };
        const refused = yield* policy
          .resolve({ thread, modelSelection: selection, design: { mode: "design" } })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "RuntimePolicyDesignUnsupportedError");
        assert.include(refused.message, reason);
        const implementing = yield* policy.resolve({
          thread,
          modelSelection: selection,
          design: { mode: "code", referenceSnapshotId: "00000000-0000-4000-8000-0000000000d2" },
        });
        assert.isUndefined(implementing.sandboxPolicy);
      }
      // An agent whose project is checked afterwards needs no asking mode to design.
      for (const instanceId of [askLessInstanceId, antigravityInstanceId]) {
        for (const role of [null, { permissionMode: "full-access" }] as const) {
          const checked = yield* policy.resolve({
            thread,
            modelSelection: { instanceId, model: "test-model" },
            role,
            design: { mode: "design" },
          });
          assert.deepEqual(checked.sandboxPolicy, { type: "readOnly", networkAccess: false });
        }
      }
    }),
  );

  it.effect("plans read-only, asking to inspect only where the thread's own mode would ask", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const plan = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        RuntimePolicy.resolvePlanning(policy, {
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection: { instanceId, model: "test-model" },
        });

      for (const [instanceId, runtimeMode, planInspection] of [
        [providerInstanceId, "approval-required", "ask"],
        [providerInstanceId, "auto-accept-edits", "unprompted"],
        [providerInstanceId, "auto", "unprompted"],
        [providerInstanceId, "full-access", "unprompted"],
        // A mode this provider does not offer runs Supervised, and so does planning in it.
        [grokInstanceId, "auto-accept-edits", "ask"],
      ] as const) {
        assert.deepEqual(yield* plan(instanceId, runtimeMode), {
          runtimeMode: "approval-required",
          interactionMode: "plan",
          cwd: "/work",
          planInspection,
        });
      }
    }),
  );
});

it.layer(layerTaskFolderPolicy)("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const designing = yield* policy
        .resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode: "full-access" }),
          modelSelection,
          design: { mode: "design" },
        })
        .pipe(Effect.flip);
      assert.equal(designing._tag, "RuntimePolicyAboveCeilingError");
      const readOnly = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection: { instanceId: enforcedInstanceId, model: "test-model" },
          role: { permissionMode: "read-only" },
        });
      assert.equal(
        (yield* readOnly("full-access").pipe(Effect.flip))._tag,
        "RuntimePolicyAboveCeilingError",
      );
      assert.equal((yield* readOnly("approval-required")).maxRuntimeMode, "auto-accept-edits");
      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );

  it.effect("never lets a mode above the ceiling loosen planning", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const inspection = (runtimeMode: RuntimeMode) =>
        RuntimePolicy.resolvePlanning(policy, {
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        }).pipe(Effect.map((resolved) => resolved.planInspection));

      assert.equal(yield* inspection("full-access"), "ask");
      assert.equal(yield* inspection("auto-accept-edits"), "unprompted");
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "approval-required" },
  }),
)("RuntimePolicyV2 under a Supervised ceiling", (it) => {
  it.effect("asks for every planning command", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      for (const runtimeMode of ["approval-required", "full-access"] as const) {
        const resolved = yield* RuntimePolicy.resolvePlanning(policy, {
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });
        assert.equal(resolved.planInspection, "ask");
        assert.equal(resolved.maxRuntimeMode, "approval-required");
      }
    }),
  );
});
