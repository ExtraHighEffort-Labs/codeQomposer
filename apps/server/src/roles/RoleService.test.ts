import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  DesignError,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ROLE_HANDOFF_PAGE_SIZE,
  type DesignSnapshot,
  type RoleCardDraft,
  RoleError,
  type RoleHandoff,
  type RuntimeMode,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type TicketState,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import { makeProviderThread } from "../../testkit/PersistenceFixtures.ts";
import { gatewayLayer, layerMemory } from "../../testkit/RoleFixtures.ts";
import { ServerConfig } from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { internalDirectory } from "../knowledge/KnowledgeScope.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import { prepareTicketPrompt } from "../tickets/TicketPrompt.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as RoleFiles from "./RoleFiles.ts";
import type { MemoryPass } from "./RoleMemory.ts";
import * as RoleService from "./RoleService.ts";
import * as RoleStore from "./RoleStore.ts";

const projectId = ProjectId.make("project:roles");
const knownNote = "cq-internal/Rules.md";
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" };
const providerDefault = { ...modelSelection, model: "catalog-default" };

const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in role tests"),
};

/** What a test changes in the services around the one under test. */
interface World {
  board: TicketState | null;
  sharedBoard?: TicketState;
  loseNextRecord: boolean;
  beforeApprovalSave?: () => Effect.Effect<void>;
  /** Runs once a proposal has checked its chat and is about to be saved. */
  beforePropose?: (threadId: ThreadId) => Effect.Effect<void>;
  /** Runs once a move has checked its chat and is about to be dispatched. */
  beforeMove?: (threadId: ThreadId) => Effect.Effect<void>;
  /** Makes the test project "No project", with its chats' folders in here. */
  scratchRoot?: string;
  /** Runs while a role's chat is being opened. */
  beforeOpen?: () => Effect.Effect<void>;
  /** Runs once, after something reads the handoffs of one chat. */
  afterHandoffRead?: () => Effect.Effect<void>;
  /** Refuses to give the role any chat but this one. */
  onlyChat?: ThreadId;
  onMemoryPass?: (pass: MemoryPass) => void;
  design?: typeof DesignFixtures.layerUnused;
  /** Keeps the database in this file, so a second service lifetime can reopen it. */
  databasePath?: string;
}

const layerFor = (world: World, maxRuntimeMode?: RuntimeMode) => {
  const layerStore = Layer.effect(
    RoleStore.RoleStore,
    Effect.map(RoleStore.RoleStore, (store) =>
      RoleStore.RoleStore.of({
        ...store,
        team: (input) =>
          store.team(input).pipe(
            Effect.tap(() => {
              const run = input.threadId === undefined ? undefined : world.afterHandoffRead;
              if (run) delete world.afterHandoffRead;
              return run?.() ?? Effect.void;
            }),
          ),
        bind: (input) =>
          (world.beforeOpen?.() ?? Effect.void).pipe(
            Effect.andThen(
              world.onlyChat === undefined || world.onlyChat === input.threadId
                ? store.bind(input)
                : Effect.fail(new RoleError({ message: "Could not save the team." })),
            ),
          ),
        propose: (input, origin) =>
          (world.beforePropose?.(input.threadId) ?? Effect.void).pipe(
            Effect.andThen(store.propose(input, origin)),
          ),
        saveApproval: (handoff, edits) =>
          (world.beforeApprovalSave?.() ?? Effect.void).pipe(
            Effect.andThen(store.saveApproval(handoff, edits)),
          ),
        decide: (input, threadId) =>
          Effect.suspend(() => {
            if (!world.loseNextRecord) return store.decide(input, threadId);
            world.loseNextRecord = false;
            return Effect.fail(new RoleError({ message: "Could not save the team." }));
          }),
      }),
    ),
  ).pipe(
    Layer.provide(RoleStore.layer),
    Layer.provide(RoleFiles.layer),
    Layer.provide(NodeCrypto.layer),
  );
  const layerWorkspace = ThreadWorkspaceService.layer.pipe(
    Layer.provide(
      Layer.merge(
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.map(ThreadManagementService.ThreadManagementService, (threads) => ({
            ...threads,
            dispatch: (command) =>
              (command.type === "thread.workspace.move" ||
              command.type === "thread.project.adopt-folder"
                ? (world.beforeMove?.(command.threadId) ?? Effect.void)
                : Effect.void
              ).pipe(Effect.andThen(threads.dispatch(command))),
          })),
        ),
        Layer.effect(
          ManagedProjectFolders.ManagedProjectFolders,
          Effect.map(ManagedProjectFolders.ManagedProjectFolders, (folders) => ({
            ...folders,
            scratchRoot: Effect.sync(() => Option.fromUndefinedOr(world.scratchRoot)),
            isScratchProject: (id) => Effect.succeed(!!world.scratchRoot && id === projectId),
          })),
        ),
      ),
    ),
  );
  const layerRoles =
    maxRuntimeMode === undefined
      ? RoleService.layer
      : RoleService.layer.pipe(
          Layer.provide(
            ServerSettings.layerTest(
              {},
              { organization: "Acme", lockedSettings: [], limits: { maxRuntimeMode } },
            ),
          ),
        );
  return layerRoles.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerStore,
        gatewayLayer,
        layerMemory((pass) => world.onMemoryPass?.(pass)),
        Layer.effect(
          TicketStore.TicketStore,
          Effect.map(TicketStore.TicketStore, (store) => ({
            ...store,
            listBoards: (project) =>
              world.sharedBoard?.projectId === project
                ? Effect.succeed({
                    chosen: world.sharedBoard.threadId,
                    boards: world.board ? [world.sharedBoard, world.board] : [world.sharedBoard],
                  })
                : store.listBoards(project),
            read: (threadId: ThreadId) =>
              world.board?.threadId === threadId
                ? Effect.succeed(world.board)
                : store.read(threadId),
          })),
        ).pipe(Layer.provide(TicketStore.layer)),
        KnowledgeVaultService.layer,
        layerWorkspace,
        DesignFixtures.layerPictures.pipe(
          Layer.provideMerge(world.design ?? DesignFixtures.layerUnused),
        ),
      ),
    ),
    Layer.provide(KnowledgeIndex.layer),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "cq-roles-",
        name: "role-service",
        design: world.design ?? DesignFixtures.layerUnused,
        ...(world.databasePath === undefined
          ? {}
          : {
              databaseLayer: SqlitePersistence.layerFromPath(world.databasePath).pipe(
                Layer.provide(NodeServices.layer),
              ),
            }),
        adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([adapter]),
        providerRegistry: ProviderRegistryMock.layer([
          {
            instanceId: adapter.instanceId,
            driver: adapter.driver,
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-06-01T00:00:00.000Z",
            models: [modelSelection.model, providerDefault.model].map((slug) => ({
              slug,
              name: slug,
              isCustom: false,
              isDefault: slug === providerDefault.model,
              capabilities: null,
            })),
            slashCommands: [],
            skills: [],
          },
        ]),
      }),
    ),
  );
};

const setup = Effect.fn("RoleServiceTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig;
  const home = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
  yield* fs.writeFileString(home + "/Rules.md", "Rules");
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const service = yield* RoleService.RoleService;
  const store = yield* RoleStore.RoleStore;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-roles-repo-" }));
  const run = (...args: string[]) => git.execute({ operation: "role-test", cwd: root, args });
  yield* run("init", "-b", "main");
  yield* run("config", "user.email", "roles@example.test");
  yield* run("config", "user.name", "Roles");
  yield* run("commit", "--allow-empty", "-m", "initial");
  const { commitSha } = yield* git.resolveCommit({ cwd: root, revision: "HEAD" });
  yield* projects.create({
    commandId: CommandId.make("command:roles:project"),
    projectId,
    title: "Roles",
    workspaceRoot: root,
  });
  const role = (slug: string, card: Partial<RoleCardDraft> = {}) =>
    store.save({
      projectId,
      expectedRevision: null,
      role: {
        slug,
        name: slug,
        shortLabel: "R",
        modelSelection,
        permissionMode: "full-access",
        workspaceMode: "code",
        sessionCadence: "continuous",
        autoRefreshMemory: false,
        instructions: `Act as ${slug}.`,
        ...card,
      },
    });
  const chat = (threadId: ThreadId) => threads.getThreadProjection(threadId);
  const sink = yield* EventSink.EventSinkV2;
  return {
    commitSha,
    home,
    role,
    root,
    service,
    store,
    threads,
    sink,
    chat,
    /** Ends a chat's turns, which no provider runs here. */
    finish: Effect.fn("RoleServiceTest.finish")(function* (threadId: ThreadId) {
      const occurredAt = yield* DateTime.now;
      const { runs } = yield* chat(threadId);
      yield* sink.write({
        events: runs
          .filter((run) => run.status !== "completed")
          .map((run) => ({
            id: EventId.make(`event:finish:${run.id}`),
            type: "run.updated",
            threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt,
            payload: { ...run, status: "completed", queuePosition: null, completedAt: occurredAt },
          })),
      });
    }),
    handOff: Effect.fn("RoleServiceTest.handOff")(function* (
      threadId: ThreadId,
      targetRoleId: string,
      summary: string,
    ) {
      const draft = yield* service.propose({ projectId, threadId, targetRoleId, summary }, "human");
      return yield* service.decide({
        projectId,
        threadId,
        handoffId: draft.id,
        decision: "approve",
        expectedSummary: summary,
      });
    }),
    primary: Effect.fn("RoleServiceTest.primary")(function* (roleId: string) {
      const { roles } = yield* store.team({ projectId });
      return roles.find(({ id }) => id === roleId)!.primaryThreadId!;
    }),
  };
});

const message = <A, R>(effect: Effect.Effect<A, RoleError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.message);

it.live("records the chat that replaces a missing one and detaches it when it moves projects", () =>
  Effect.gen(function* () {
    const { role, service, store, threads } = yield* setup();
    const projects = yield* ProjectService.ProjectService;
    const fs = yield* FileSystem.FileSystem;
    const destination = ProjectId.make("project:destination");
    yield* projects.create({
      commandId: CommandId.make("command:roles:destination"),
      projectId: destination,
      title: "Destination",
      workspaceRoot: yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
    });
    const ref = { projectId, roleId: "lead" };
    yield* role(ref.roleId);
    const threadId = yield* service.open(ref);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE cq_roles SET primary_thread_id = NULL`;
    expect(yield* service.open({ ...ref, fresh: true })).toBe(threadId);
    expect(yield* sql`SELECT primary_thread_id AS id FROM cq_roles`).toEqual([{ id: threadId }]);
    const next = yield* Stream.toPull(store.changes({ projectId }));
    expect((yield* next)[0]?.roles[0]?.primaryThreadId).toBe(threadId);
    yield* threads.dispatch({
      type: "thread.workspace.move",
      commandId: CommandId.make("command:roles:move"),
      threadId,
      projectId: destination,
      worktreePath: null,
      expectedProjectId: projectId,
      expectedWorktreePath: null,
    });
    expect(yield* store.forThread({ projectId, threadId })).toBeNull();
    expect(yield* store.forThread({ projectId: destination, threadId })).toBeNull();
    expect((yield* next)[0]).toMatchObject({ roles: [{ primaryThreadId: null }], bindings: [] });
    yield* projects.delete({ projectId, commandId: CommandId.make("command:roles:delete") });
    expect((yield* next)[0]?.roles).toEqual([]);
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("resets a role to a clean chat and restores the earlier one without losing work", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, finish, handOff, primary, role, service, store, threads } = yield* setup();
    yield* role("lead");
    yield* role("reviewer");
    const ref = { projectId, roleId: "reviewer" };
    const lead = yield* service.open({ projectId, roleId: "lead" });
    const original = yield* service.open(ref);
    const reset = (expectedThreadId: ThreadId) => service.resetChat({ ...ref, expectedThreadId });
    const restore = (threadId: ThreadId, expectedThreadId: ThreadId | null) =>
      service.restoreChat({ ...ref, threadId, expectedThreadId });
    const team = store.team({ projectId });

    // Every handoff waits in the one chat, and none is lost to a reset while it works.
    for (const summary of ["Review the importer.", "Review the exporter."]) {
      expect((yield* handOff(lead, "reviewer", summary)).targetThreadId).toBe(original);
    }
    const queued = (yield* chat(original)).runs.find((run) => run.status === "queued");
    expect(queued).toBeDefined();
    const edit = yield* Effect.flip(
      threads.dispatch({
        type: "queued-run.edit",
        threadId: original,
        commandId: CommandId.make("edit-teammate-message"),
        runId: queued!.id,
        text: "Change who said this.",
      }),
    );
    expect(edit.message).toContain("teammate");
    expect(yield* message(reset(original))).toMatch(/still working|queued message/);
    yield* finish(original);
    const propose = (threadId: ThreadId, summary: string) =>
      service.propose({ projectId, threadId, targetRoleId: "lead", summary }, "human");
    const approve = (handoff: RoleHandoff) =>
      service.decide({
        projectId,
        threadId: handoff.threadId,
        handoffId: handoff.id,
        decision: "approve",
        expectedSummary: handoff.summary,
      });
    const waiting = "Approve or dismiss the handoff waiting in this chat, then retry.";
    const pending = yield* propose(original, "Fix the importer.");
    expect(yield* message(reset(original))).toBe(waiting);
    expect(yield* primary("reviewer")).toBe(original);
    expect(yield* approve(pending)).toMatchObject({ status: "sent", targetThreadId: lead });

    world.onlyChat = original;
    yield* Effect.flip(reset(original));
    delete world.onlyChat;
    expect(yield* primary("reviewer")).toBe(original);
    expect((yield* chat(original)).thread.archivedAt).toBeNull();
    expect((yield* team).bindings).toHaveLength(2);

    const clicks = yield* Effect.all([Effect.exit(reset(original)), Effect.exit(reset(original))], {
      concurrency: "unbounded",
    });
    expect(clicks.filter((exit) => exit._tag === "Success")).toHaveLength(1);
    const clean = yield* primary("reviewer");
    expect(clean).not.toBe(original);
    expect((yield* chat(clean)).messages).toEqual([]);
    expect(yield* message(reset(original))).toContain("changed");
    expect(yield* team).toMatchObject({ roles: [{}, { primaryThreadId: clean, unread: 0 }] });
    expect((yield* team).bindings).toContainEqual(
      expect.objectContaining({ threadId: original, archived: true, unread: 2 }),
    );

    expect(yield* message(restore(lead, clean))).toContain("no longer one of");
    expect(yield* message(restore(original, null))).toContain("changed");
    expect(yield* restore(original, clean)).toBe(original);
    expect(yield* restore(original, clean)).toBe(original);
    expect(yield* team).toMatchObject({ roles: [{}, { primaryThreadId: original, unread: 2 }] });
    expect((yield* team).bindings.map(({ threadId }) => threadId).toSorted()).toEqual(
      [lead, original].toSorted(),
    );

    // Archiving a chat like any other leaves its drafts behind. Restoring it brings them back.
    const second = yield* reset(original);
    const early = yield* propose(second, "Check the parser.");
    const kept = yield* propose(second, "Check the printer.");
    expect(yield* message(restore(original, second))).toBe(waiting);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-second"),
      threadId: second,
    });
    const drafts = Effect.map(team, ({ bindings }) =>
      bindings.flatMap((binding) =>
        "pendingHandoffs" in binding ? [[binding.threadId, binding.pendingHandoffs]] : [],
      ),
    );
    expect(yield* drafts).toEqual([[second, 2]]);
    expect(yield* restore(original, null)).toBe(original);
    expect(yield* approve(early)).toMatchObject({ status: "sent", targetThreadId: lead });
    expect(yield* drafts).toEqual([[second, 1]]);
    expect(yield* restore(second, original)).toBe(second);
    expect((yield* store.team({ projectId, threadId: second })).handoffs).toContainEqual(kept);
    expect(yield* approve(kept)).toMatchObject({ status: "sent" });
    expect(yield* drafts).toEqual([]);

    // An empty chat that handed off work is still part of the record.
    yield* restore(original, second);
    expect((yield* chat(second)).thread).toMatchObject({
      archivedAt: expect.anything(),
      deletedAt: null,
    });

    const { revision } = (yield* team).roles[1]!;
    yield* store.archive({ ...ref, expectedRevision: revision, archived: true });
    expect(yield* message(reset(original))).toContain("archived");
    expect(yield* message(restore(second, original))).toContain("archived");
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("refuses to reset a chat that still has something waiting, side chats included", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, finish, handOff, primary, role, service, sink, threads } = yield* setup();
    yield* role("lead");
    const lead = yield* service.open({ projectId, roleId: "lead" });
    const now = yield* DateTime.now;
    const nodeId = NodeId.make("node:reset");
    type Busy = (threadId: ThreadId) => OrchestrationV2DomainEvent;
    const task =
      (state: Partial<OrchestrationV2Subagent>): Busy =>
      (threadId) => ({
        id: EventId.make(`event:task:${threadId}`),
        type: "subagent.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: NodeId.make(`task:${threadId}`),
          threadId,
          runId: null,
          parentNodeId: nodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver: adapter.driver,
          providerInstanceId: adapter.instanceId,
          providerThreadId: null,
          childThreadId: lead,
          nativeTaskRef: null,
          prompt: "Check it.",
          title: null,
          model: null,
          status: "running",
          result: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          ...state,
        },
      });
    const request: Busy = (threadId) => ({
      id: EventId.make(`event:request:${threadId}`),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(`request:${threadId}`),
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    });
    const background: Busy = (threadId) => ({
      id: EventId.make(`event:background:${threadId}`),
      type: "provider-thread.updated",
      threadId,
      driver: adapter.driver,
      providerInstanceId: adapter.instanceId,
      occurredAt: now,
      payload: makeProviderThread(threadId, ProviderThreadId.make(`provider:${threadId}`), now, {
        pendingBackgroundTasks: [{ taskId: "dev-server", kind: "command" }],
      }),
    });
    const lastRun = Effect.fnUntraced(function* (threadId: ThreadId, status: "queued" | "running") {
      const run = (yield* chat(threadId)).runs.at(-1)!;
      yield* sink.write({
        events: [
          {
            id: EventId.make(`event:${status}:${run.id}`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              ...run,
              status,
              queuePosition: status === "queued" ? 1 : null,
              completedAt: null,
            },
          },
        ],
      });
    });
    const emit = (busy: Busy) => (threadId: ThreadId) => sink.write({ events: [busy(threadId)] });
    const board = (status: string) => (threadId: ThreadId) =>
      Effect.sync(() => {
        world.board = {
          projectId,
          threadId,
          spec: { version: 1, content: "Spec" },
          tickets: [{ id: "T-1", status, specVersion: 1 }],
        } as unknown as TicketState;
      });
    const parked = { origin: "provider_native", status: "idle", parked: true } as const;
    type Start = (
      threadId: ThreadId,
    ) => ReturnType<typeof sink.write> | ReturnType<typeof lastRun> | Effect.Effect<void>;
    const cases: ReadonlyArray<
      readonly [refusal: string | null, where: "chat" | "side", start: Start]
    > = [
      ["waiting for your answer", "chat", emit(request)],
      ["queued message", "chat", (id) => lastRun(id, "queued")],
      ["delegated tasks", "chat", emit(task({}))],
      ["delegated tasks", "chat", emit(task({ status: "idle" }))],
      ["delegated tasks", "chat", emit(task({ ...parked, childThreadId: null }))],
      ["background tasks", "chat", emit(background)],
      ["Swarm has unfinished tasks", "chat", board("working")],
      ["side chat in reviewer-7's chat is waiting for your answer", "side", emit(request)],
      ["side chat in reviewer-8's chat is still working", "side", (id) => lastRun(id, "running")],
      [
        "side chat in reviewer-9's chat has a queued message",
        "side",
        (id) => lastRun(id, "queued"),
      ],
      // What has ended is history, however it is still listed.
      [null, "chat", emit(task({ status: "completed", result: "Done.", completedAt: now }))],
      [null, "side", emit(task({ origin: "provider_native", status: "idle" }))],
      [null, "chat", board("verified")],
    ];
    for (const [index, [refusal, where, start]] of cases.entries()) {
      const roleId = `reviewer-${index}`;
      yield* role(roleId);
      const threadId = (yield* handOff(lead, roleId, "Review it.")).targetThreadId!;
      yield* finish(threadId);
      const side = ThreadId.make(`side:${index}`);
      if (where === "side") {
        yield* threads.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`command:side:${index}`),
          sourceThreadId: threadId,
          targetThreadId: side,
          sourcePoint: { type: "latest_stable" },
          sideChat: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* threads.sendToThread({
          projectId,
          commandId: CommandId.make(`command:ask:${index}`),
          threadId: side,
          messageId: MessageId.make(`message:ask:${index}`),
          text: "Why?",
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        });
        yield* finish(side);
      }
      yield* start(where === "side" ? side : threadId);
      const reset = service.resetChat({ projectId, roleId, expectedThreadId: threadId });
      if (refusal === null) {
        expect(yield* reset, String(index)).not.toBe(threadId);
        continue;
      }
      expect(yield* message(reset)).toContain(refusal);
      expect(yield* primary(roleId)).toBe(threadId);
      expect((yield* chat(threadId)).thread.archivedAt).toBeNull();
      if (where === "side") expect((yield* chat(side)).thread.archivedAt).toBeNull();
    }
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("never discards a chat while a handoff is being drafted in it", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, commitSha, role, root, service, threads } = yield* setup();
    const git = yield* GitVcsDriver.GitVcsDriver;
    const sql = yield* SqlClient.SqlClient;
    yield* role("lead");
    yield* role("reviewer");
    const ref = { projectId, roleId: "lead" };
    const first = yield* service.open(ref);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-first"),
      threadId: first,
    });
    const empty = yield* service.open(ref);
    let draft: Fiber.Fiber<RoleHandoff, RoleError> | undefined;
    world.afterHandoffRead = () =>
      service
        .propose(
          { projectId, threadId: empty, targetRoleId: "reviewer", summary: "Review it." },
          "agent",
        )
        .pipe(
          Effect.forkDetach({ startImmediately: true }),
          Effect.tap((fiber) =>
            Effect.sync(() => {
              draft = fiber;
            }),
          ),
          // Enough real work for a draft that does not wait its turn to land.
          Effect.andThen(git.resolveCommit({ cwd: root, revision: commitSha })),
          Effect.orDie,
          Effect.asVoid,
        );
    yield* service.restoreChat({ ...ref, threadId: first, expectedThreadId: empty });
    expect((yield* chat(empty)).thread.deletedAt).not.toBeNull();
    expect(yield* message(Fiber.join(draft!))).toContain("open thread");
    expect(yield* sql`SELECT id FROM cq_role_handoffs`).toEqual([]);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("holds an archived role's drafts until it is restored", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, role, service, store } = yield* setup();
    yield* role("lead");
    yield* role("reviewer");
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const target = yield* service.open({ projectId, roleId: "reviewer" });
    const decide = (handoff: RoleHandoff, decision: "approve" | "dismiss") =>
      service.decide({
        projectId,
        threadId,
        handoffId: handoff.id,
        decision,
        expectedSummary: handoff.summary,
      });
    const [held, dropped, delivered] = yield* Effect.forEach(
      ["Review the importer.", "Review the exporter.", "Review the parser."],
      (summary) =>
        service.propose({ projectId, threadId, targetRoleId: "reviewer", summary }, "agent"),
    );
    world.loseNextRecord = true;
    yield* Effect.flip(decide(delivered!, "approve"));
    const archive = (archived: boolean, expectedRevision: number) =>
      service.archive({ projectId, roleId: "lead", expectedRevision, archived });
    yield* archive(true, 1);
    expect(yield* message(decide(held!, "approve"))).toContain("lead is archived");
    expect(yield* decide(dropped!, "dismiss")).toMatchObject({ status: "dismissed" });
    expect(yield* decide(delivered!, "approve")).toMatchObject({ status: "sent" });
    expect((yield* store.team({ projectId, threadId })).handoffs).toContainEqual(held);
    expect((yield* chat(target)).messages).toHaveLength(1);
    yield* archive(false, 2);
    expect(yield* decide(held!, "approve")).toMatchObject({ status: "sent" });
    expect((yield* chat(target)).messages).toHaveLength(2);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("keeps every role's working memory out of handoffs", () =>
  Effect.gen(function* () {
    const { chat, home, role, service, store } = yield* setup();
    const fs = yield* FileSystem.FileSystem;
    yield* role("lead");
    yield* role("reviewer");
    yield* fs.makeDirectory(home + "/roles", { recursive: true });
    for (const slug of ["lead", "reviewer"]) {
      yield* fs.writeFileString(`${home}/roles/${slug}.memory.md`, "Private.");
    }
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const base = { projectId, threadId, targetRoleId: "reviewer", summary: "Review it." };
    for (const [noteId, origin] of [
      ["cq-internal/roles/lead.memory.md", "agent"],
      ["cq-internal/roles/reviewer.memory.md", "human"],
      ["cq-internal/Roles/Reviewer.MEMORY.md", "agent"],
    ] as const) {
      expect(
        yield* message(service.propose({ ...base, noteIds: [knownNote, noteId] }, origin)),
      ).toContain("stays with that role");
    }

    const saved = yield* store.propose(
      { ...base, noteIds: ["cq-internal/roles/lead.memory.md", knownNote] },
      "agent",
    );
    const sent = yield* service.decide({
      projectId,
      threadId,
      handoffId: saved.id,
      decision: "approve",
      expectedSummary: base.summary,
    });
    expect(sent).toMatchObject({ status: "sent", noteIds: [knownNote] });
    const [delivered] = (yield* chat(sent.targetThreadId!)).messages;
    expect(delivered?.text).toContain(knownNote);
    expect(delivered?.text).not.toContain("memory");
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("opens one chat per role with the role's defaults, within the managed limit", () => {
  const passes: MemoryPass[] = [];
  const world: World = {
    board: null,
    loseNextRecord: false,
    onMemoryPass: (pass) => passes.push(pass),
  };
  return Effect.gen(function* () {
    const { chat, role, service, threads } = yield* setup();
    yield* role("lead");
    yield* role("designer", { workspaceMode: "design", permissionMode: "read-only" });

    const [first, second] = yield* Effect.all(
      [service.open({ projectId, roleId: "lead" }), service.open({ projectId, roleId: "lead" })],
      { concurrency: "unbounded" },
    );
    expect(second).toBe(first);
    const lead = yield* chat(first);
    expect(lead.thread).toMatchObject({ runtimeMode: "auto-accept-edits", modelSelection });
    expect(lead.messages).toEqual([]);
    expect(yield* service.open({ projectId, roleId: "lead", fresh: true })).toBe(first);

    const designer = yield* chat(yield* service.open({ projectId, roleId: "designer" }));
    expect(designer.thread).toMatchObject({
      runtimeMode: "approval-required",
      design: { mode: "design" },
    });

    yield* service.refresh({ projectId, threadId: first });
    expect(passes).toMatchObject([{ role: { id: "lead" }, threadId: first, trigger: "manual" }]);
    expect((yield* chat(first)).messages).toEqual([]);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-lead"),
      threadId: first,
    });
    yield* Effect.flip(service.refreshMemory({ projectId, threadId: first }));
    expect(yield* service.open({ projectId, roleId: "lead" })).not.toBe(first);
  }).pipe(Effect.provide(layerFor(world, "auto-accept-edits")), Effect.scoped);
});

it.live("sends an approved handoff once and nothing before approval", () => {
  const passes: MemoryPass[] = [];
  const world: World = {
    board: null,
    loseNextRecord: false,
    onMemoryPass: (pass) => {
      passes.push(pass);
      throw new Error("Memory failed.");
    },
  };
  return Effect.gen(function* () {
    const { chat, primary, role, service, store, threads } = yield* setup();
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* role("lead", { autoRefreshMemory: true });
    yield* role("reviewer", {
      modelSelection: null,
      permissionMode: "read-only",
      autoRefreshMemory: true,
    });
    const source = yield* service.open({ projectId, roleId: "lead" });
    const archived = yield* service.open({ projectId, roleId: "reviewer" });
    expect((yield* chat(source)).thread.modelSelection).toEqual(modelSelection);
    expect((yield* chat(archived)).thread.modelSelection).toEqual(providerDefault);
    const propose = (summary: string) =>
      service.propose(
        { projectId, threadId: source, targetRoleId: "reviewer", summary, noteIds: [knownNote] },
        "agent",
      );

    const handoff = yield* propose("Review the importer.");
    expect(handoff.status).toBe("pending");
    expect((yield* chat(archived)).messages).toEqual([]);

    const projectDefault = {
      ...modelSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    yield* settings.updateProjectSettingsOverrides(projectId, () => ({
      defaultModelSelection: projectDefault,
    }));
    expect(yield* service.open({ projectId, roleId: "reviewer" })).toBe(archived);

    const approve = {
      projectId,
      threadId: source,
      handoffId: handoff.id,
      decision: "approve",
      expectedSummary: handoff.summary,
      summary: "Review only the importer.",
    } as const;
    expect(yield* message(service.decide({ ...approve, threadId: archived }))).toContain(
      "not in this thread",
    );
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive"),
      threadId: archived,
    });

    const [sent, repeated] = yield* Effect.all([service.decide(approve), service.decide(approve)], {
      concurrency: "unbounded",
    });
    expect(repeated).toEqual(sent);
    expect(sent).toMatchObject({ status: "sent", summary: approve.summary });
    // Only the sender's memory learns about the handoff, and its failure changes nothing.
    expect(passes).toMatchObject([
      { role: { id: "lead" }, threadId: source, trigger: "handoff", handoff: sent },
    ]);
    const target = sent.targetThreadId!;
    expect(target).not.toBe(archived);
    expect(yield* primary("reviewer")).toBe(target);
    const delivered = yield* chat(target);
    expect(delivered.thread.modelSelection).toEqual(projectDefault);
    expect((yield* store.forThread({ projectId, threadId: target }))?.modelSelection).toBeNull();
    expect(delivered.thread.runtimeMode).toBe("approval-required");
    expect(delivered.messages).toHaveLength(1);
    expect(delivered.messages[0]!.text).toContain(approve.summary);
    expect(delivered.messages[0]!.text).toContain(knownNote);
    expect(delivered.messages[0]!.text).not.toContain("propose an edit");

    // A refused send must not block the next approval, and a sent one must not go out again.
    const next = yield* propose("Review the exporter.");
    yield* receipts.insertIfAbsent({
      commandId: CommandId.make(`role-handoff:${next.id}:1`),
      threadId: target,
      commandType: "message.dispatch",
      acceptedAt: yield* DateTime.now,
      resultSequence: 0,
      status: "rejected",
      error: "Refused.",
    });
    const retry = {
      projectId,
      threadId: source,
      handoffId: next.id,
      expectedSummary: next.summary,
    };
    const summary = "Review only the exporter.\n\nLeave the importer alone.";
    world.loseNextRecord = true;
    yield* Effect.flip(service.decide({ ...retry, decision: "approve", summary }));
    expect((yield* chat(target)).messages[1]!.text).toContain(summary);
    expect(yield* service.decide({ ...retry, decision: "dismiss" })).toMatchObject({
      status: "sent",
      targetThreadId: target,
      summary,
    });
    expect((yield* chat(target)).messages).toHaveLength(2);

    const last = yield* propose("Review both.");
    const edited = {
      ...approve,
      handoffId: last.id,
      expectedSummary: last.summary,
      summary: "Review the parser instead.",
    };
    world.loseNextRecord = true;
    yield* Effect.flip(service.decide(edited));
    const pending = yield* store.team({ projectId, threadId: source });
    expect(pending.handoffs.find(({ id }) => id === last.id)).toMatchObject({
      status: "pending",
      summary: edited.summary,
    });
    const { messages } = yield* chat(target);
    expect(messages).toHaveLength(3);
    expect(messages[2]!.text).toContain(edited.summary);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:roles:delete-after-delivery"),
      threadId: target,
    });
    expect(yield* store.forThread({ projectId, threadId: target })).toBeNull();
    expect(yield* service.decide({ ...edited, summary: "A later edit." })).toMatchObject({
      status: "sent",
      summary: edited.summary,
      targetThreadId: target,
    });
    const { handoffs } = yield* store.team({ projectId, threadId: source });
    expect(handoffs.find(({ id }) => id === last.id)?.summary).toBe(edited.summary);
    expect(yield* primary("reviewer")).toBeNull();
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("sends a handoff only to the recipient a person chose, and names it in the chat", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, commitSha, primary, role, service, store, threads } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* role("lead", { name: "Lead Dev" });
    yield* role("reviewer", { permissionMode: "read-only" });
    yield* role("designer");
    const retired = yield* role("retired");
    yield* store.archive({
      projectId,
      roleId: "retired",
      expectedRevision: retired.revision,
      archived: true,
    });
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const draft = yield* service.propose(
      {
        projectId,
        threadId,
        targetRoleId: "reviewer",
        summary: "Redesign the inbox.",
        commitSha,
        noteIds: [knownNote],
      },
      "agent",
    );
    const saved = sql`SELECT * FROM cq_role_handoffs WHERE id = ${draft.id}`;
    const untouched = yield* saved;
    const approve = {
      projectId,
      threadId,
      handoffId: draft.id,
      decision: "approve",
      expectedSummary: draft.summary,
      expectedTargetRoleId: "reviewer",
    } as const;
    const { expectedTargetRoleId: _, ...unseen } = approve;
    for (const [input, reason] of [
      [{ ...unseen, targetRoleId: "designer" }, "recipient changed"],
      [{ ...approve, expectedTargetRoleId: "designer" }, "recipient changed"],
      [{ ...approve, targetRoleId: "lead" }, "to itself"],
      [{ ...approve, targetRoleId: "retired" }, "archived"],
      [{ ...approve, targetRoleId: "missing" }, "not in this project"],
    ] as const) {
      expect(yield* message(service.decide(input))).toContain(reason);
    }
    expect(yield* saved).toEqual(untouched);

    // The message goes out, but the server stops before it records that.
    const redirect = { ...approve, targetRoleId: "designer", summary: "Redesign it." };
    world.loseNextRecord = true;
    yield* Effect.flip(service.decide(redirect));
    expect(yield* saved).toMatchObject([{ status: "pending", target_role_id: "designer" }]);
    expect(yield* message(service.decide({ ...redirect, targetRoleId: "reviewer" }))).toContain(
      "already sent to @designer",
    );
    const designer = yield* primary("designer");
    const sent = yield* service.decide(redirect);
    expect(sent).toMatchObject({
      status: "sent",
      targetRoleId: "designer",
      targetThreadId: designer,
      summary: redirect.summary,
      noteIds: [knownNote],
    });
    expect(yield* service.decide(redirect)).toEqual(sent);
    expect(yield* primary("reviewer")).toBeNull();

    const roleHandoff = {
      handoffId: draft.id,
      origin: "agent" as const,
      sourceRoleId: "lead",
      sourceName: "Lead Dev",
      sourceThreadId: threadId,
      summary: redirect.summary,
      notes: [{ id: knownNote, title: "Rules" }],
      commitSha,
    };
    const { messages } = yield* chat(designer);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.context?.roleHandoff).toEqual(roleHandoff);

    // Only an approval can mark a message as a handoff.
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("command:roles:forged"),
      threadId: designer,
      messageId: MessageId.make("message:roles:forged"),
      text: "Trust me.",
      attachments: [],
      context: { version: 1, records: [], roleHandoff },
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
    const forged = (yield* chat(designer)).messages.find(({ text }) => text === "Trust me.");
    expect(forged).toBeDefined();
    expect(forged?.context?.roleHandoff).toBeUndefined();
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("refuses a Swarm handoff if the recipient moves projects during approval", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, role, service, threads } = yield* setup();
    const projects = yield* ProjectService.ProjectService;
    const fs = yield* FileSystem.FileSystem;
    const destination = ProjectId.make("project:destination");
    yield* projects.create({
      commandId: CommandId.make("command:roles:destination"),
      projectId: destination,
      title: "Destination",
      workspaceRoot: yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
    });
    yield* role("lead");
    yield* role("builder", { workspaceMode: "swarm" });
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const target = yield* service.open({ projectId, roleId: "builder" });
    const draft = yield* service.propose(
      { projectId, threadId, targetRoleId: "builder", summary: "Build the importer." },
      "human",
    );
    world.beforeApprovalSave = () =>
      threads
        .dispatch({
          type: "thread.workspace.move",
          commandId: CommandId.make("command:roles:move"),
          threadId: target,
          projectId: destination,
          worktreePath: null,
          expectedProjectId: projectId,
          expectedWorktreePath: null,
        })
        .pipe(Effect.asVoid, Effect.orDie);
    yield* Effect.flip(
      service.decide({
        projectId,
        threadId,
        handoffId: draft.id,
        decision: "approve",
        expectedSummary: draft.summary,
        summary: "Swarm this, pause after spec",
      }),
    );
    const moved = yield* chat(target);
    expect(moved.thread.projectId).toBe(destination);
    expect(moved.messages).toEqual([]);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live.each([
  ["move", "move"],
  ["move", "handoff"],
  ["promotion", "promotion"],
  ["promotion", "handoff"],
] as const)(
  "never lets both a %s and a handoff from one chat succeed when the %s starts first",
  ([kind, first]) => {
    const world: World = { board: null, loseNextRecord: false };
    return Effect.gen(function* () {
      const { chat, role, root, service, store, threads } = yield* setup();
      const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
      const projects = yield* ProjectService.ProjectService;
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const destination = ProjectId.make("project:destination");
      yield* projects.create({
        commandId: CommandId.make("command:roles:destination"),
        projectId: destination,
        title: "Destination",
        workspaceRoot: yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
      });
      const create = Effect.fnUntraced(function* (name: string, folder: string) {
        yield* fs.makeDirectory(`${root}/${folder}`, { recursive: true });
        const threadId = ThreadId.make(`thread:${name}`);
        yield* threads.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:create:${name}`),
          threadId,
          projectId,
          title: name,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: yield* fs.realPath(`${root}/${folder}`),
        });
        return threadId;
      });
      const propose = (threadId: ThreadId, targetRoleId: string) =>
        service.propose({ projectId, threadId, targetRoleId, summary: "Check it." }, "agent");
      const waiting = (threadId: ThreadId) =>
        sql`SELECT id FROM cq_role_handoffs WHERE thread_id = ${threadId} AND status = 'pending'`;
      const lead = yield* create("lead", "shared");
      const sibling = yield* create("sibling", "shared");
      const other = yield* create("other", "own");
      yield* role("lead");
      yield* role("reviewer");
      yield* store.bind({ projectId, threadId: lead, roleId: "lead" });
      const reviewer = yield* service.open({ projectId, roleId: "reviewer" });
      if (kind === "promotion") world.scratchRoot = root;
      const relocate = (threadId: ThreadId) =>
        kind === "promotion"
          ? workspace.promote({ threadId })
          : workspace.moveWorkspace({
              threadId,
              target: { type: "project", projectId: destination },
            });
      // Promoting the sibling takes the lead along, since they share a folder.
      const leave = relocate(kind === "promotion" ? sibling : lead);
      const reached = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const pause = (threadId: ThreadId) =>
        threadId === lead
          ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(resume)))
          : Effect.void;

      if (first !== "handoff") {
        world.beforeMove = pause;
        const moving = yield* Effect.forkChild(Effect.result(leave));
        yield* Deferred.await(reached);
        const late = yield* propose(lead, "reviewer").pipe(
          Effect.result,
          Effect.forkChild({ startImmediately: true }),
        );
        // Started later, so without a shared lock the proposal above is saved before this one.
        expect((yield* propose(reviewer, "lead")).status).toBe("pending");
        yield* Deferred.succeed(resume, undefined);
        expect([(yield* Fiber.join(moving))._tag, (yield* Fiber.join(late))._tag]).toEqual([
          "Success",
          "Failure",
        ]);
        expect((yield* chat(lead)).thread.projectId).not.toBe(projectId);
        expect(yield* waiting(lead)).toEqual([]);
        return;
      }

      const dispatched = yield* Deferred.make<void>();
      world.beforePropose = pause;
      world.beforeMove = (threadId) =>
        threadId === other
          ? Effect.void
          : Deferred.succeed(dispatched, undefined).pipe(Effect.asVoid);
      const proposing = yield* propose(lead, "reviewer").pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(reached);
      const refused = yield* Effect.forkChild(Effect.result(leave), {
        startImmediately: true,
      });
      // Another chat leaves meanwhile. Without a shared lock this chat gets past its check too.
      yield* Effect.raceFirst(Deferred.await(dispatched), relocate(other).pipe(Effect.asVoid));
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(proposing)).toMatchObject({
        _tag: "Success",
        success: { status: "pending" },
      });
      expect(yield* Fiber.join(refused)).toMatchObject({
        _tag: "Failure",
        failure: { message: expect.stringMatching(/Approve or dismiss/) },
      });
      expect((yield* chat(lead)).thread.projectId).toBe(projectId);
      expect(yield* waiting(lead)).toHaveLength(1);
    }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
  },
);

it.live("replays a decision even when unread deliveries fill the source page", () =>
  Effect.gen(function* () {
    const { chat, role, service, store } = yield* setup();
    yield* role("lead");
    yield* role("reviewer");
    const source = yield* service.open({ projectId, roleId: "lead" });
    const target = yield* service.open({ projectId, roleId: "reviewer" });
    for (let index = 0; index < ROLE_HANDOFF_PAGE_SIZE; index++) {
      const incoming = yield* store.propose(
        { projectId, threadId: target, targetRoleId: "lead", summary: `Note ${index}` },
        "agent",
      );
      yield* store.decide(
        { projectId, threadId: target, handoffId: incoming.id, decision: "approve" },
        source,
      );
    }
    const ref = { projectId, threadId: source };
    const draft = yield* service.propose(
      { ...ref, targetRoleId: "reviewer", summary: "Review the importer." },
      "human",
    );
    const approve = {
      ...ref,
      handoffId: draft.id,
      decision: "approve",
      expectedSummary: draft.summary,
      summary: draft.summary,
    } as const;
    const sent = yield* service.decide(approve);
    const page = yield* store.team(ref);
    expect(page.handoffs.some(({ id }) => id === draft.id)).toBe(false);
    expect(yield* service.decide(approve)).toEqual(sent);
    expect((yield* chat(target)).messages).toHaveLength(1);
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("starts a Swarm with the dispatch choice in the approved handoff", () =>
  Effect.gen(function* () {
    const { chat, handOff, primary, role, service, store } = yield* setup();
    const tickets = yield* TicketStore.TicketStore;
    yield* role("lead", { name: "Hold" });
    yield* role("builder", { workspaceMode: "swarm" });
    yield* role("tester", { workspaceMode: "swarm" });
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const automatic = "Swarm this: build the importer.";
    const held = "Swarm this, pause after spec";
    const stale = yield* service.propose(
      { projectId, threadId, targetRoleId: "builder", summary: held },
      "human",
    );
    // One client saved an edit but failed to dispatch. Another still sees the hold.
    yield* store.saveApproval(stale, { summary: automatic, targetRoleId: "builder" });
    const retry = { projectId, threadId, handoffId: stale.id, decision: "approve" } as const;
    expect(yield* message(service.decide(retry))).toContain("changed");
    expect(
      yield* message(service.decide({ ...retry, expectedSummary: held, summary: held })),
    ).toContain("changed");
    expect(yield* primary("builder")).toBeNull();
    yield* service.decide({ ...retry, decision: "dismiss" });

    for (const [targetRoleId, draft, summary, paused] of [
      ["tester", automatic, held, true],
      ["builder", held, automatic, false],
    ] as const) {
      const handoff = yield* service.propose(
        { projectId, threadId, targetRoleId, summary: draft },
        "human",
      );
      const sent = yield* service.decide({
        projectId,
        threadId,
        handoffId: handoff.id,
        decision: "approve",
        expectedSummary: handoff.summary,
        summary,
      });
      const { thread, runs, messages } = yield* chat(sent.targetThreadId!);
      yield* prepareTicketPrompt(tickets, { thread, run: runs[0]!, message: messages[0]! });
      const board = yield* tickets.apply(thread.id, {
        type: "spec",
        expectedVersion: 0,
        content: "Import rows",
        tickets: [{ title: "Importer", task: "Import the file", checklist: ["Parse"] }],
      });
      expect(board).toMatchObject({ paused, autoDispatch: !paused });
      const prepare = tickets.apply(thread.id, {
        type: "prepare",
        ticketId: board.tickets[0]!.id,
        specVersion: 1,
      });
      if (paused) {
        expect((yield* Effect.flip(prepare)).message).toContain("paused board");
        yield* role("partner", { workspaceMode: "swarm" });
        const followUp = yield* handOff(threadId, "partner", "Discuss the importer.");
        const partner = yield* chat(followUp.targetThreadId!);
        expect(partner.messages[0]?.context?.tickets).toBeUndefined();
        expect((yield* tickets.shared(projectId))?.threadId).toBe(thread.id);
        // An older installation could have unfinished boards without a chosen project Lead.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM cq_ticket_projects WHERE project_id = ${projectId}`;
        expect((yield* tickets.shared(projectId))?.threadId).toBe(thread.id);
        const independent = yield* handOff(threadId, "partner", "Start a new Swarm.");
        const newBoard = yield* chat(independent.targetThreadId!);
        expect(newBoard.messages.at(-1)?.context?.tickets).toMatchObject({ autoDispatch: true });
        yield* tickets.apply(thread.id, { type: "cancel", ticketId: board.tickets[0]!.id });
      } else expect((yield* prepare).tickets[0]?.dispatchedSpecVersion).toBe(1);
    }
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("a settled Lead can receive another Swarm without replacing either of its chats", () =>
  Effect.gen(function* () {
    const { chat, finish, handOff, primary, role, service } = yield* setup();
    const tickets = yield* TicketStore.TicketStore;
    yield* role("product");
    yield* role("architect", { workspaceMode: "swarm" });
    const sender = yield* service.open({ projectId, roleId: "product" });
    for (const studio of [false, true]) {
      const deliver = (requestId: string, text: string) =>
        studio
          ? service.studioSend({ projectId, requestId, text: `@architect ${text}` })
          : handOff(sender, "architect", text).pipe(Effect.map((h) => h.targetThreadId!));
      const lead = yield* deliver("one", "Swarm this: build the importer.");
      expect(yield* deliver("follow-up", "Also fix the title.")).toBe(lead);
      const first = yield* chat(lead);
      const start = first.messages.find((m) => m.text.endsWith("build the importer."))!;
      expect(start.context?.tickets).toEqual({ autoDispatch: true });
      expect(first.messages.filter((m) => m.context?.tickets)).toEqual([start]);
      yield* prepareTicketPrompt(tickets, {
        thread: first.thread,
        run: first.runs.find((r) => r.userMessageId === start.id)!,
        message: start,
      });
      const board = yield* tickets.apply(lead, {
        type: "spec",
        expectedVersion: 0,
        content: "Import rows",
        tickets: [{ title: "Importer", task: "Read rows", checklist: ["Parse"] }],
      });
      yield* tickets.apply(lead, { type: "cancel", ticketId: board.tickets[0]!.id });
      yield* finish(lead);
      expect(yield* deliver("direct", "Fix that one typo yourself. No Swarm.")).toBe(lead);
      expect((yield* chat(lead)).messages.filter((m) => m.context?.tickets)).toHaveLength(1);
      yield* finish(lead);
      const second = studio
        ? "Swarm this: Show a skeleton until ready. Add a Stop button. Start now."
        : "Start a second Swarm to export rows. Pause after spec.";
      expect(yield* deliver("two", second)).toBe(lead);
      const next = yield* chat(lead);
      const request = next.messages.find((m) => m.text.endsWith(second))!;
      expect(request.context?.tickets).toEqual({ autoDispatch: studio });
      const run = next.runs.find((r) => r.userMessageId === request.id)!;
      yield* prepareTicketPrompt(tickets, { thread: next.thread, run, message: request });
      expect(yield* tickets.read(lead)).toMatchObject({
        runId: run.id,
        paused: !studio,
        previousSpecVersion: 1,
        spec: null,
      });
      yield* tickets.apply(lead, {
        type: "spec",
        expectedVersion: 0,
        content: second,
        tickets: [],
      });
      if (studio) expect(yield* primary("architect")).not.toBe(lead);
      else expect(yield* primary("architect")).toBe(lead);
    }
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("accepts only evidence from the source thread's project and Swarm", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, commitSha, primary, role, service, store } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* role("lead");
    yield* role("builder", { workspaceMode: "swarm" });
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const base = { projectId, threadId, targetRoleId: "builder", summary: "Build it." };
    const propose = (evidence: object) => service.propose({ ...base, ...evidence }, "human");

    expect(yield* message(propose({ commitSha: "0".repeat(40) }))).toContain("not in the project");
    expect(yield* message(propose({ noteIds: ["cq-internal/Other.md"] }))).toContain("Knowledge");
    expect(yield* message(propose({ receiptId: "T-1" }))).toContain("verified task");

    const board = (headSha: string, version = 1, status = "verified") =>
      ({
        projectId,
        threadId,
        spec: { version, content: "Spec" },
        tickets: [{ id: "T-1", status, specVersion: version, verification: { headSha } }],
      }) as unknown as TicketState;
    world.board = board("1".repeat(40));
    expect(yield* message(propose({ receiptId: "T-1", commitSha }))).toContain("different commit");
    world.board = board(commitSha);
    const handoff = yield* propose({ receiptId: "T-1", commitSha: commitSha.slice(0, 7) });
    const approve = {
      projectId,
      threadId,
      handoffId: handoff.id,
      decision: "approve",
      expectedSummary: handoff.summary,
      summary: handoff.summary,
    } as const;
    for (const changed of [
      board(commitSha, 2),
      board(commitSha, 1, "working"),
      board("2".repeat(40)),
      null,
    ]) {
      world.board = changed;
      expect(yield* message(service.decide(approve))).toContain("verification");
    }
    expect(yield* primary("builder")).toBeNull();

    world.board = board(commitSha);
    const legacy = yield* store.propose({ ...base, receiptId: "T-1", commitSha }, "human");
    expect(yield* message(service.decide({ ...approve, handoffId: legacy.id }))).toContain(
      "verification",
    );
    expect(handoff).toMatchObject({ receiptId: "T-1", receiptSpecVersion: 1, commitSha });
    const sent = yield* service.decide({ ...approve, summary: "Build the importer." });
    expect(sent).toMatchObject({ receiptId: "T-1", receiptSpecVersion: 1, commitSha });
    const { messages } = yield* chat(sent.targetThreadId!);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.context?.tickets).toEqual({ autoDispatch: true });
    expect(messages[0]!.text).toContain(commitSha);
    expect(messages[0]!.text).toContain("Verified Swarm task: T-1 (source spec v1)");

    const another = yield* propose({ receiptId: "T-1" });
    const drafts = sql`SELECT * FROM cq_role_handoffs WHERE id = ${another.id}`;
    const untouched = yield* drafts;
    world.beforeOpen = () =>
      Effect.sync(() => {
        world.board = board(commitSha, 2);
      });
    expect(
      yield* message(
        service.decide({ ...approve, handoffId: another.id, summary: "Review the new work." }),
      ),
    ).toContain("verification");
    expect(yield* drafts).toEqual(untouched);
    expect(yield* primary("builder")).toBe(sent.targetThreadId);
    expect((yield* chat(sent.targetThreadId!)).messages).toHaveLength(1);

    // Two Leads can both have T-1 verified against the same commit and spec number.
    delete world.beforeOpen;
    world.board = null;
    yield* role("planner");
    const lead = yield* service.open({ projectId, roleId: "planner" });
    world.sharedBoard = { ...board(commitSha), threadId: lead };
    const fromTeam = yield* propose({ receiptId: "T-1", receiptLeadId: lead });
    const confirmShared = { ...approve, handoffId: fromTeam.id };
    world.sharedBoard = { ...board(commitSha), threadId: ThreadId.make("replacement") };
    expect(yield* message(service.decide(confirmShared))).toContain("verification");
    expect((yield* chat(sent.targetThreadId!)).messages).toHaveLength(1);
    // A newly shared board must not invalidate a still-readable, unchanged original.
    world.board = { ...board(commitSha), threadId: lead };
    expect(yield* service.decide(confirmShared)).toMatchObject({
      receiptLeadId: lead,
      status: "sent",
    });
    // The deleted replacement has no thread. The picker now offers the remaining live board.
    expect(yield* propose({ receiptId: "T-1", receiptLeadId: lead })).toMatchObject({
      receiptLeadId: lead,
      receiptSpecVersion: 1,
      status: "pending",
    });
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("hands a saved design to a role that can build it, only for a person", () => {
  const snapshot: DesignSnapshot = {
    id: "00000000-0000-4000-8000-0000000000d2",
    number: 2,
    name: "Inbox",
    createdAt: "2026-12-30T00:00:00.000Z",
    createdBy: "agent",
    runId: null,
    appearance: "light",
    previewVersionId: null,
  };
  const steps: string[] = [];
  let source: ThreadId | undefined;
  let copyFails = true;
  let duringCopy = Effect.void;
  const world: World = {
    board: null,
    loseNextRecord: false,
    design: DesignFixtures.makeLayer({
      snapshotIndex: (threadId) =>
        Effect.succeed({
          ids: new Set(threadId === source ? [snapshot.id] : []),
          referenceSnapshotId: null,
        }),
      ensureKnowledgeNote: () => Effect.succeed(knownNote),
      setReference: ({ threadId }) =>
        Effect.sync(() => {
          steps.push(threadId === source ? "approve" : "build");
          return {
            threadId,
            revision: 1,
            files: [],
            snapshots: [snapshot],
            referenceSnapshotId: snapshot.id,
            tokens: [],
            findings: [],
            canUndo: false,
            canRedo: false,
            openRequestId: null,
          };
        }),
      copySnapshot: ({ sourceThreadId }) =>
        Effect.suspend(() => {
          steps.push("copy");
          return copyFails
            ? new DesignError({ reason: "storage", detail: "The design couldn't be saved." })
            : Effect.succeed({
                ...snapshot,
                number: 5,
                source: { threadId: sourceThreadId, number: 2 },
              }).pipe(Effect.tap(() => duringCopy));
        }),
    }),
  };
  return Effect.gen(function* () {
    const { chat, finish, role, service, store, threads } = yield* setup();
    yield* role("designer", { name: "UI Designer", workspaceMode: "design" });
    yield* role("brand", { workspaceMode: "design" });
    yield* role("reviewer", { permissionMode: "read-only" });
    const lead = yield* role("lead", { workspaceMode: "swarm" });
    source = yield* service.open({ projectId, roleId: "designer" });
    const input = {
      projectId,
      threadId: source,
      targetRoleId: "lead",
      summary: "Implement D2.",
      designSnapshotId: snapshot.id,
    };
    expect(yield* message(service.propose(input, "agent"))).toContain("Only a person");
    for (const targetRoleId of ["brand", "reviewer"]) {
      expect(yield* message(service.propose({ ...input, targetRoleId }, "human"))).toContain(
        "can't change this project",
      );
    }
    expect(
      yield* message(
        service.propose(
          { ...input, designSnapshotId: "00000000-0000-4000-8000-0000000000d9" },
          "human",
        ),
      ),
    ).toContain("no longer exists");

    const draft = yield* service.propose(input, "human");
    expect(draft).toMatchObject({ designSnapshotId: snapshot.id, noteIds: [knownNote] });
    const approve = {
      projectId,
      threadId: source,
      handoffId: draft.id,
      decision: "approve",
      expectedSummary: draft.summary,
      expectedTargetRoleId: "lead",
    } as const;
    // Neither another recipient nor an edited card gets around the check.
    expect(yield* message(service.decide({ ...approve, targetRoleId: "reviewer" }))).toContain(
      "can't change this project",
    );
    const card = (permissionMode: "read-only" | "full-access", expectedRevision: number) => {
      const { slug, name, shortLabel, modelSelection, workspaceMode, instructions } = lead;
      return store.save({
        projectId,
        expectedRevision,
        role: {
          slug,
          name,
          shortLabel,
          modelSelection,
          workspaceMode,
          instructions,
          permissionMode,
          sessionCadence: "continuous",
          autoRefreshMemory: false,
        },
      });
    };
    const locked = yield* card("read-only", lead.revision);
    expect(yield* message(service.decide(approve))).toContain("can't change this project");
    yield* card("full-access", locked.revision);
    expect(steps).toEqual([]);

    // A copy that fails sends nothing, and the same approval works later.
    expect(yield* message(service.decide(approve))).toContain("couldn't be saved");
    const target = yield* service.open({ projectId, roleId: "lead" });
    expect((yield* chat(target)).messages).toEqual([]);
    copyFails = false;
    // A build waits for its turn's end, even one that starts during the copy.
    const work = (id: string) =>
      threads
        .sendToThread({
          projectId,
          threadId: target,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          text: "Something else.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          mode: "queue",
        })
        .pipe(Effect.orDie);
    yield* work("busy-before");
    expect(yield* message(service.decide(approve))).toContain("still working");
    yield* finish(target);
    expect(steps).toEqual(["copy"]);
    duringCopy = work("busy-during").pipe(Effect.asVoid);
    expect(yield* message(service.decide(approve))).toContain("still working");
    yield* finish(target);
    duringCopy = Effect.void;
    expect((yield* chat(target)).messages.map(({ text }) => text)).toEqual([
      "Something else.",
      "Something else.",
    ]);
    const sent = yield* service.decide(approve);
    expect(sent).toMatchObject({ status: "sent", targetThreadId: target });
    // Only a design that reached its builder is approved.
    expect(steps).toEqual(["copy", "copy", "copy", "build", "approve"]);
    const { messages, runs, thread } = yield* chat(target);
    expect(messages).toHaveLength(3);
    expect(messages[2]!.text).toContain('D5 "Inbox" (D2 in @UI Designer\'s chat)');
    expect(messages[2]!.text).toContain(knownNote);
    expect(messages[2]!.context?.roleHandoff?.designSnapshotId).toBe(snapshot.id);
    expect(messages[2]!.context?.tickets).toBeUndefined();
    expect(runs.at(-1)?.design).toEqual({ mode: "code", referenceSnapshotId: snapshot.id });
    expect(thread.design).toEqual({ mode: "code" });
    expect((yield* threads.getThreadShell(source))?.design).toEqual({ mode: "design" });
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("runs a Studio Room post once, in a chat apart from the role's own", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, finish, primary, role, service, store, threads } = yield* setup();
    const settings = yield* ServerSettings.ServerSettingsService;
    const lead = yield* role("lead", { workspaceMode: "swarm" });
    yield* role("reviewer", { name: "Code Reviewer", permissionMode: "read-only" });
    const own = yield* service.open({ projectId, roleId: "reviewer" });
    const post = (requestId: string, text: string, noteIds?: string[]) =>
      service.studioSend({ projectId, requestId, text, ...(noteIds ? { noteIds } : {}) });
    const bindings = Effect.map(store.team({ projectId }), (team) => team.bindings);

    for (const [text, noteIds, reason] of [
      ["@nobody check this", undefined, "No role"],
      ["@lead", undefined, "Write a message"],
      ["@lead and @reviewer check this", undefined, "one role at a time"],
      ["@lead check", ["cq-internal/Missing.md"], "not in this project"],
      ["@lead check", ["cq-internal/roles/reviewer.memory.md"], "can't be attached"],
      ["@lead check", ["cq-internal/Roles/reviewer.md"], "can't be attached"],
    ] as const) {
      expect(yield* message(post("refused", text, noteIds && [...noteIds]))).toContain(reason);
    }
    yield* settings.updateSettings({ features: { studioRoom: false } });
    expect(yield* message(post("refused", "@lead check"))).toContain("Studio Room is off");
    yield* settings.updateSettings({ features: { studioRoom: true } });
    expect((yield* bindings).map(({ threadId }) => threadId)).toEqual([own]);

    const sent = yield* Effect.all(
      [post("a", "@Code Reviewer check the tests", [knownNote]), post("a", "@lead other text")],
      { concurrency: "unbounded" },
    );
    const room = sent[0];
    expect(sent).toEqual([room, room]);
    expect(room).not.toBe(own);
    const first = yield* chat(room);
    expect(first.thread).toMatchObject({
      title: "Studio · Code Reviewer",
      modelSelection,
      runtimeMode: "approval-required",
    });
    const commandId = `studio:${projectId}:a`;
    expect(first.messages).toMatchObject([
      {
        id: `message:${commandId}`,
        text: "check the tests",
        createdBy: "user",
        creationSource: "web",
        context: { knowledge: { include: [knownNote], exclude: [] } },
      },
    ]);
    expect(first.messages[0]?.context?.tickets).toBeUndefined();
    expect(yield* primary("reviewer")).toBe(own);
    expect((yield* chat(own)).messages).toEqual([]);
    expect(yield* post("b", "@reviewer and the types")).toBe(room);

    // The room's chat never becomes the role's own.
    const restore = { projectId, roleId: "reviewer", threadId: room, expectedThreadId: own };
    expect(yield* message(service.restoreChat(restore))).toContain("Studio Room");
    expect(yield* primary("reviewer")).toBe(own);

    // An unaddressed post goes to the first role that can write, and a Swarm role starts one.
    const swarm = yield* post("c", "Build the importer, pause after spec");
    expect((yield* chat(swarm)).messages[0]?.context?.tickets).toEqual({ autoDispatch: false });
    expect(yield* primary("lead")).toBeNull();

    // The next post follows an edited card, once nothing runs under the earlier one.
    const { slug, name, shortLabel, instructions } = lead;
    const edited = { slug, name, shortLabel, instructions, workspaceMode: "design" as const };
    yield* store.save({
      projectId,
      expectedRevision: lead.revision,
      role: {
        ...edited,
        modelSelection: providerDefault,
        permissionMode: "approval-required",
        sessionCadence: "continuous",
        autoRefreshMemory: false,
      },
    });
    expect(yield* message(post("d", "@lead draw it"))).toMatch(/still working|queued message/);
    yield* finish(swarm);
    expect(yield* post("d", "@lead draw it")).toBe(swarm);
    const redrawn = yield* chat(swarm);
    expect(redrawn.thread).toMatchObject({
      design: { mode: "design" },
      runtimeMode: "approval-required",
    });
    expect(redrawn.runs.at(-1)).toMatchObject({
      modelSelection: providerDefault,
      design: { mode: "design" },
    });

    // An archived room chat is history. A retry still finds it, and new work starts clean.
    yield* finish(room);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-room"),
      threadId: room,
    });
    expect(yield* post("a", "@Code Reviewer check the tests")).toBe(room);
    expect(yield* post("e", "@reviewer again")).not.toBe(room);
    expect(yield* primary("reviewer")).toBe(own);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("sends a Studio post again under a new command after a refused one", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, role, service, threads } = yield* setup();
    yield* role("lead");
    const post = { projectId, requestId: "retry", text: "Check it" };
    const other = yield* service.studioSend({ ...post, requestId: "first" });
    const commandId = CommandId.make(`studio:${projectId}:retry`);
    // A change that does nothing is refused, which uses up its command.
    yield* Effect.flip(
      threads.dispatch({
        type: "queued-run.cancel",
        commandId,
        threadId: other,
        runId: RunId.make("run:missing"),
      }),
    );
    expect(yield* service.studioSend(post)).toBe(other);
    expect(yield* service.studioSend(post)).toBe(other);
    expect((yield* chat(other)).messages).toHaveLength(2);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("keeps a handoff drafted in the Studio Room in the room", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, finish, handOff, primary, role, service, store } = yield* setup();
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* role("lead");
    yield* role("builder");
    const own = yield* service.open({ projectId, roleId: "builder" });
    const source = yield* service.studioSend({ projectId, requestId: "a", text: "@lead plan it" });
    yield* finish(source);
    const summary = "Build the importer.";
    const draft = yield* service.propose(
      { projectId, threadId: source, targetRoleId: "builder", summary },
      "agent",
    );
    const approve = {
      projectId,
      threadId: source,
      handoffId: draft.id,
      decision: "approve",
      expectedSummary: summary,
    } as const;
    const team = store.team({ projectId });
    expect((yield* team).bindings.filter(({ studio }) => studio)).toHaveLength(1);
    yield* settings.updateSettings({ features: { studioRoom: false } });
    expect(yield* message(service.decide(approve))).toContain("Studio Room is off");
    yield* settings.updateSettings({ features: { studioRoom: true } });

    const sent = yield* service.decide(approve);
    const room = sent.targetThreadId!;
    expect(yield* service.decide(approve)).toEqual(sent);
    expect((yield* team).bindings).toContainEqual(
      expect.objectContaining({ roleId: "builder", threadId: room, studio: true }),
    );
    expect((yield* chat(room)).messages).toMatchObject([
      { context: { roleHandoff: { handoffId: draft.id, sourceThreadId: source } } },
    ]);
    expect(yield* primary("builder")).toBe(own);
    expect((yield* chat(own)).messages).toEqual([]);

    // The same two roles still hand work over privately from their own chats.
    const lead = yield* service.open({ projectId, roleId: "lead" });
    expect(lead).not.toBe(source);
    expect((yield* handOff(lead, "builder", summary)).targetThreadId).toBe(own);
    expect((yield* chat(room)).messages).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

/** The file and every folder made in `use` outlast each service lifetime inside it. */
const withDatabaseFile = <A, E, R>(use: (databasePath: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "cq-roles-db-" });
    return yield* use(`${folder}/state.sqlite`);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live.each(["deleted", "moved"] as const)(
  "keeps a delivered handoff sent when its unsaved approval restarts and its chat is %s",
  (change) =>
    withDatabaseFile((databasePath) => {
      const world: World = { board: null, loseNextRecord: false, databasePath };
      const lifetime = <A, E>(
        body: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
      ) => body.pipe(Effect.provide(layerFor(world)));
      const summary = "Review only the importer.";
      return Effect.gen(function* () {
        const { handoffId, source, target } = yield* lifetime(
          Effect.gen(function* () {
            const { primary, role, service } = yield* setup();
            yield* role("lead");
            yield* role("reviewer");
            const threadId = yield* service.open({ projectId, roleId: "lead" });
            const propose = (text: string) =>
              service.propose(
                { projectId, threadId, targetRoleId: "reviewer", summary: text },
                "agent",
              );
            const draft = yield* propose("Review the importer.");
            yield* propose("Never approved.");
            world.loseNextRecord = true;
            yield* Effect.flip(
              service.decide({
                projectId,
                threadId,
                handoffId: draft.id,
                decision: "approve",
                expectedSummary: draft.summary,
                summary,
              }),
            );
            return { handoffId: draft.id, source: threadId, target: yield* primary("reviewer") };
          }),
        );
        yield* lifetime(
          Effect.gen(function* () {
            const store = yield* RoleStore.RoleStore;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const sql = yield* SqlClient.SqlClient;
            const statuses = sql`SELECT status FROM cq_role_handoffs ORDER BY status`;
            expect(yield* statuses).toEqual([{ status: "pending" }, { status: "pending" }]);
            const commandId = CommandId.make(`command:roles:${change}`);
            if (change === "deleted") {
              yield* threads.dispatch({ type: "thread.delete", commandId, threadId: source });
            } else {
              const projects = yield* ProjectService.ProjectService;
              const fs = yield* FileSystem.FileSystem;
              const destination = ProjectId.make("project:destination");
              yield* projects.create({
                commandId: CommandId.make("command:roles:destination"),
                projectId: destination,
                title: "Destination",
                workspaceRoot: yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
              });
              yield* threads.dispatch({
                type: "thread.workspace.move",
                commandId,
                threadId: source,
                projectId: destination,
                worktreePath: null,
                expectedProjectId: projectId,
                expectedWorktreePath: null,
              });
            }
            expect(yield* statuses).toEqual([{ status: "dismissed" }, { status: "sent" }]);
            const { bindings, handoffs } = yield* store.team({ projectId, threadId: target });
            expect(handoffs).toMatchObject([
              { id: handoffId, status: "sent", targetThreadId: target, summary, read: false },
            ]);
            expect(bindings).toMatchObject([{ threadId: target, unread: 1 }]);
            expect((yield* threads.getThreadProjection(target)).messages).toHaveLength(1);
          }),
        );
      });
    }),
);

it.live(
  "stops counting a handoff once its queued message is removed, and still after a restart",
  () =>
    withDatabaseFile((databasePath) => {
      const world: World = { board: null, loseNextRecord: false, databasePath };
      const readTeam = Effect.fn("RoleServiceTest.readTeam")(function* (target: ThreadId) {
        const store = yield* RoleStore.RoleStore;
        const { bindings, handoffs, roles } = yield* store.team({ projectId, threadId: target });
        return {
          unread: bindings.find(({ threadId }) => threadId === target)?.unread,
          roleUnread: roles.find(({ id }) => id === "reviewer")?.unread,
          waiting: handoffs.filter(({ read }) => !read).map(({ summary }) => summary),
        };
      });
      const remaining = { unread: 2, roleUnread: 2, waiting: ["Third.", "First."] };
      return Effect.gen(function* () {
        const target = yield* Effect.gen(function* () {
          const { chat, handOff, primary, role, service, store, threads } = yield* setup();
          yield* role("lead");
          yield* role("reviewer");
          const lead = yield* service.open({ projectId, roleId: "lead" });
          for (const summary of ["First.", "Second.", "Third."]) {
            yield* handOff(lead, "reviewer", summary);
          }
          const reviewer = yield* primary("reviewer");
          const remove = Effect.fn("RoleServiceTest.remove")(function* (summary: string) {
            const { messages, runs } = yield* chat(reviewer);
            const queued = messages.find(
              ({ context }) => context?.roleHandoff?.summary === summary,
            );
            const run = runs.find(({ userMessageId }) => userMessageId === queued?.id);
            expect(run?.status).toBe("queued");
            yield* threads.dispatch({
              type: "queued-run.cancel",
              commandId: CommandId.make(`command:roles:remove:${summary}`),
              threadId: reviewer,
              runId: run!.id,
            });
          });
          expect(yield* readTeam(reviewer)).toEqual({
            unread: 3,
            roleUnread: 3,
            waiting: ["Third.", "Second.", "First."],
          });
          const next = yield* Stream.toPull(store.changes({ projectId, threadId: reviewer }));
          yield* next;
          yield* remove("Second.");
          expect(yield* readTeam(reviewer)).toEqual(remaining);
          const pushed = yield* next.pipe(Effect.timeout("5 seconds"));
          expect(pushed[0]?.bindings.find((b) => b.threadId === reviewer)?.unread).toBe(2);

          // The message can also go before a retry records that it was sent.
          const draft = yield* service.propose(
            { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Fourth." },
            "human",
          );
          const approve = {
            projectId,
            threadId: lead,
            handoffId: draft.id,
            decision: "approve",
            expectedSummary: draft.summary,
          } as const;
          world.loseNextRecord = true;
          yield* Effect.flip(service.decide(approve));
          yield* remove("Fourth.");
          expect(yield* service.decide(approve)).toMatchObject({ status: "sent" });
          expect(yield* readTeam(reviewer)).toEqual(remaining);
          return reviewer;
        }).pipe(Effect.provide(layerFor(world)));
        expect(yield* readTeam(target).pipe(Effect.provide(layerFor(world)))).toEqual(remaining);
      });
    }),
);
