import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type ChatAttachment,
  ChatAttachmentId,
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
  ProviderSessionId,
  ProviderThreadId,
  ROLE_HANDOFF_PAGE_SIZE,
  type DesignSnapshot,
  type RoleCardDraft,
  RoleError,
  type RoleHandoff,
  type RuntimeMode,
  RunId,
  RuntimeRequestId,
  type ServerProvider,
  type StudioSendInput,
  ThreadId,
  type TicketState,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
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
import { makeProviderSession, makeProviderThread } from "../../testkit/PersistenceFixtures.ts";
import { gatewayLayer, layerMemory } from "../../testkit/RoleFixtures.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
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
import * as DocumentText from "../provider/DocumentText.ts";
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
/** On an agent that asks before it changes files, but can't be locked out of them. */
const checkedSelection = { ...modelSelection, instanceId: ProviderInstanceId.make("checked") };

const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in role tests"),
};

const provider: ServerProvider = {
  instanceId: adapter.instanceId,
  driver: adapter.driver,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-01T00:00:00.000Z",
  design: { available: true, protection: "enforced" },
  models: [modelSelection.model, providerDefault.model].map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    isDefault: slug === providerDefault.model,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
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
  /** What the provider offers. Every mode when absent. */
  supportedRuntimeModes?: readonly RuntimeMode[];
  /** Adds the agent of `checkedSelection`. */
  checkedProvider?: boolean;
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
        propose: (input, ...rest) =>
          (world.beforePropose?.(input.threadId) ?? Effect.void).pipe(
            Effect.andThen(store.propose(input, ...rest)),
          ),
        proposeFromRun: (input, ...rest) =>
          (world.beforePropose?.(input.threadId) ?? Effect.void).pipe(
            Effect.andThen(store.proposeFromRun(input, ...rest)),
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
        DocumentText.layer,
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
        adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
          adapter,
          ...(world.checkedProvider
            ? [{ ...adapter, instanceId: checkedSelection.instanceId }]
            : []),
        ]),
        providerRegistry: ProviderRegistryMock.layer([
          {
            ...provider,
            ...(world.supportedRuntimeModes && {
              supportedRuntimeModes: world.supportedRuntimeModes,
            }),
          },
          ...(world.checkedProvider
            ? [
                {
                  ...provider,
                  instanceId: checkedSelection.instanceId,
                  design: { available: true, protection: "checked" as const },
                },
              ]
            : []),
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

/** An upload no chat has taken yet, as a composer leaves it. */
const stageUpload = Effect.fn("RoleServiceTest.stageUpload")(function* (
  file: Pick<ChatAttachment, "type" | "name" | "mimeType">,
) {
  const fs = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig;
  const attachment: ChatAttachment = {
    ...file,
    id: ChatAttachmentId.make(createPendingAttachmentId()),
    sizeBytes: file.name.length,
  };
  const path = resolveAttachmentPath({ attachmentsDir, attachment })!;
  yield* fs.makeDirectory(attachmentsDir, { recursive: true });
  yield* fs.writeFileString(path, file.name);
  return { attachment, path };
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
        service.propose({ projectId, threadId, targetRoleId: "reviewer", summary }, "human"),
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

it.live("keeps every role's instructions and working memory out of handoffs", () =>
  Effect.gen(function* () {
    const { chat, home, role, service, store } = yield* setup();
    const fs = yield* FileSystem.FileSystem;
    yield* role("lead");
    yield* role("reviewer");
    yield* fs.makeDirectory(home + "/roles", { recursive: true });
    for (const slug of ["lead", "reviewer"]) {
      yield* fs.writeFileString(`${home}/roles/${slug}.memory.md`, "Private.");
    }
    const minutes = "cq-internal/roles/Meeting.md";
    yield* fs.writeFileString(`${home}/roles/Meeting.md`, "Minutes");
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const base = { projectId, threadId, targetRoleId: "reviewer", summary: "Review it." };
    for (const [noteId, origin] of [
      ["cq-internal/roles/lead.memory.md", "agent"],
      ["cq-internal/roles/reviewer.memory.md", "human"],
      ["cq-internal/Roles/Reviewer.MEMORY.md", "agent"],
      ["cq-internal/roles/lead.md", "agent"],
      ["cq-internal/roles/reviewer.md", "agent"],
      ["cq-internal/roles/reviewer.md", "human"],
    ] as const) {
      expect(
        yield* message(service.propose({ ...base, noteIds: [knownNote, noteId] }, origin)),
      ).toContain("with that role");
    }

    // A draft saved by an earlier version can still cite them.
    const saved = yield* store.propose(
      {
        ...base,
        noteIds: [
          "cq-internal/roles/lead.memory.md",
          "cq-internal/roles/lead.md",
          "cq-internal/Roles/Reviewer.md",
          minutes,
          knownNote,
        ],
      },
      "agent",
    );
    const waiting = (yield* store.team({ projectId, threadId })).handoffs;
    expect(waiting.map(({ noteIds }) => noteIds)).toEqual([[minutes, knownNote]]);
    const sent = yield* service.decide({
      projectId,
      threadId,
      handoffId: saved.id,
      decision: "approve",
      expectedSummary: base.summary,
    });
    expect(sent).toMatchObject({ status: "sent", noteIds: [minutes, knownNote] });
    const [delivered] = (yield* chat(sent.targetThreadId!)).messages;
    expect(delivered?.text).toContain(knownNote);
    expect(delivered?.text).not.toMatch(/memory|roles\/(?:lead|reviewer)/i);
    expect(delivered?.context?.roleHandoff?.notes.map(({ id }) => id)).toEqual([
      minutes,
      knownNote,
    ]);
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

/** Saves an edit the way a client does, with the whole role and the revision it was shown. */
const editRole = Effect.fn("RoleServiceTest.editRole")(function* (
  roleId: string,
  card: Partial<RoleCardDraft>,
) {
  const service = yield* RoleService.RoleService;
  const store = yield* RoleStore.RoleStore;
  const saved = (yield* store.team({ projectId })).roles.find(({ id }) => id === roleId)!;
  return yield* service.save({
    projectId,
    expectedRevision: saved.revision,
    role: { ...saved, ...card },
  });
});

it.live("moves the role's chat to a chosen permission, and leaves it alone on other edits", () =>
  Effect.gen(function* () {
    const { chat, role, service, threads } = yield* setup();
    const first = yield* role("builder", { permissionMode: "read-only" });
    const threadId = yield* service.open({ projectId, roleId: "builder" });
    const mode = Effect.map(chat(threadId), ({ thread }) => thread.runtimeMode);
    const edit = (card: Partial<RoleCardDraft>) => editRole("builder", card);
    const choose = (runtimeMode: RuntimeMode) =>
      threads.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`command:roles:choose:${runtimeMode}`),
        threadId,
        runtimeMode,
      });
    expect(yield* mode).toBe("approval-required");

    yield* edit({ permissionMode: "full-access" });
    expect(yield* mode).toBe("full-access");
    yield* edit({ permissionMode: "auto" });
    expect(yield* mode).toBe("auto");

    yield* choose("approval-required");
    yield* edit({ name: "Builder" });
    expect(yield* mode).toBe("approval-required");
    // Choosing the permission the role already has still applies it to the chat.
    yield* edit({});
    expect(yield* mode).toBe("auto");

    const stale = { ...first, permissionMode: "full-access" } as const;
    expect(
      yield* message(service.save({ projectId, expectedRevision: first.revision, role: stale })),
    ).toContain("This role changed");
    expect(yield* mode).toBe("auto");

    yield* edit({ permissionMode: "full-access" });
    expect(yield* mode).toBe("full-access");
    yield* edit({ permissionMode: "read-only" });
    expect(yield* mode).toBe("approval-required");
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("changes neither the role nor its chat when a permission can't reach both", () =>
  Effect.gen(function* () {
    const { chat, finish, role, service, sink, store } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* role("builder", { permissionMode: "auto" });
    const threadId = yield* service.studioSend({ projectId, requestId: "a", text: "Build it" });
    const modes = Effect.gen(function* () {
      const { roles } = yield* store.team({ projectId });
      return [roles[0]!.permissionMode, (yield* chat(threadId)).thread.runtimeMode];
    });

    // A provider that opens each session in one mode can't change it under a running turn.
    const now = yield* DateTime.now;
    const run = (yield* chat(threadId)).runs[0]!;
    const { capabilities, ...session } = makeProviderSession(
      ProviderSessionId.make("session:builder"),
      now,
      { providerInstanceId: modelSelection.instanceId },
    );
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:session"),
          type: "provider-session.attached",
          threadId,
          occurredAt: now,
          payload: {
            ...session,
            capabilities: {
              ...capabilities,
              sessions: { ...capabilities.sessions, supportsRuntimeModeSwitchInSession: false },
            },
          },
        },
        {
          id: EventId.make("event:working"),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "running", startedAt: now },
        },
      ],
    });
    for (const permissionMode of ["full-access", "approval-required"] as const) {
      expect(yield* message(editRole("builder", { permissionMode }))).toContain("still working");
      expect(yield* modes).toEqual(["auto", "auto"]);
    }
    yield* editRole("builder", { name: "Builder" });
    // Every turn start enforces read-only, so locking a role never waits for its chat.
    yield* editRole("builder", { permissionMode: "read-only" });
    expect(yield* modes).toEqual(["read-only", "auto"]);

    yield* finish(threadId);
    yield* editRole("builder", { permissionMode: "approval-required" });
    expect(yield* modes).toEqual(["approval-required", "approval-required"]);
    yield* editRole("builder", { permissionMode: "auto" });
    expect(yield* modes).toEqual(["auto", "auto"]);
    yield* sql`
      CREATE TRIGGER reject_edit BEFORE UPDATE OF card_json ON cq_roles
      BEGIN SELECT RAISE(ABORT, 'update failed'); END
    `;
    for (const permissionMode of ["full-access", "approval-required"] as const) {
      expect(yield* message(editRole("builder", { permissionMode }))).toContain("Could not save");
      expect(yield* modes).toEqual(["auto", "auto"]);
    }
    yield* sql`DROP TRIGGER reject_edit`;
    yield* editRole("builder", { permissionMode: "full-access" });
    expect(yield* modes).toEqual(["full-access", "full-access"]);
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("never brings a chat or role back with more access than the role has now", () =>
  Effect.gen(function* () {
    const { chat, finish, role, service, store, threads } = yield* setup();
    const ref = { projectId, roleId: "builder" };
    yield* role("builder");
    const earlier = yield* service.open(ref);
    const mode = Effect.map(chat(earlier), ({ thread }) => thread.runtimeMode);
    const dispatch = (
      name: string,
      command:
        | { readonly type: "thread.archive" | "thread.unarchive" }
        | { readonly type: "thread.runtime-mode.set"; readonly runtimeMode: RuntimeMode },
    ) =>
      threads.dispatch({
        ...command,
        commandId: CommandId.make(`command:roles:${name}`),
        threadId: earlier,
      });
    const raise = (name: string) =>
      dispatch(name, { type: "thread.runtime-mode.set", runtimeMode: "full-access" });
    // The chat needs a message, or replacing it would discard it.
    yield* service.studioSend({ projectId, requestId: "a", text: "Build it" });
    yield* finish(earlier);
    yield* dispatch("archive", { type: "thread.archive" });
    const current = yield* service.open(ref);
    expect(current).not.toBe(earlier);
    yield* editRole("builder", { permissionMode: "approval-required" });
    expect(yield* mode).toBe("full-access");

    yield* service.restoreChat({ ...ref, threadId: earlier, expectedThreadId: current });
    expect(yield* mode).toBe("approval-required");

    // The chat list can restore a chat too, without going through its role.
    yield* dispatch("archive-again", { type: "thread.archive" });
    yield* raise("raise-archived");
    yield* dispatch("unarchive", { type: "thread.unarchive" });
    expect(yield* service.open(ref)).toBe(earlier);
    expect(yield* mode).toBe("approval-required");

    const setArchived = Effect.fnUntraced(function* (archived: boolean) {
      const { revision } = (yield* store.team({ projectId })).roles[0]!;
      return yield* service.archive({ ...ref, expectedRevision: revision, archived });
    });
    yield* setArchived(true);
    yield* raise("raise-role-archived");
    yield* setArchived(false);
    expect(yield* mode).toBe("approval-required");
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("starts and updates a role in a mode its provider and the managed limit both allow", () => {
  const world: World = {
    board: null,
    loseNextRecord: false,
    supportedRuntimeModes: ["approval-required", "full-access"],
  };
  const use = Effect.gen(function* () {
    const { chat, role, service } = yield* setup();
    yield* role("builder", { permissionMode: "auto" });
    const threadId = yield* service.open({ projectId, roleId: "builder" });
    const mode = Effect.map(chat(threadId), ({ thread }) => thread.runtimeMode);
    const opened = yield* mode;
    yield* editRole("builder", { permissionMode: "full-access" });
    const raised = yield* mode;
    yield* editRole("builder", { permissionMode: "auto" });
    const lowered = yield* mode;
    yield* service.studioSend({ projectId, requestId: "a", text: "Build it" });
    return [opened, raised, lowered, yield* mode];
  }).pipe(Effect.scoped);
  return Effect.gen(function* () {
    const asks = "approval-required";
    expect(yield* use.pipe(Effect.provide(layerFor(world)))).toEqual([
      asks,
      "full-access",
      asks,
      asks,
    ]);
    // The limit alone would leave Auto, which this provider doesn't have either.
    expect(yield* use.pipe(Effect.provide(layerFor(world, "auto")))).toEqual(
      Array.from({ length: 4 }, () => asks),
    );
  });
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

it.live("the first message after a Swarm that never began starts one", () =>
  Effect.gen(function* () {
    const { chat, handOff, role, service, sink } = yield* setup();
    const tickets = yield* TicketStore.TicketStore;
    yield* role("product");
    const sender = yield* service.open({ projectId, roleId: "product" });
    for (const [target, studio, text] of [
      ["builder", true, "Implement the importer."],
      ["architect", false, "Swarm this: plan the importer."],
    ] as const) {
      yield* role(target, { workspaceMode: "swarm" });
      const deliver = (requestId: string, body: string) =>
        studio
          ? service.studioSend({ projectId, requestId, text: `@${target} ${body}` })
          : handOff(sender, target, body).pipe(Effect.map((h) => h.targetThreadId!));
      const lead = yield* deliver(`${target}-one`, "Swarm this: build the importer.");
      const settle = Effect.fn("test.settle")(function* (startedAt: DateTime.Utc | null) {
        const run = (yield* chat(lead)).runs.at(-1)!;
        const occurredAt = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make(`event:settle:${run.id}`),
              type: "run.updated",
              threadId: lead,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt,
              payload: { ...run, status: "failed", startedAt, completedAt: occurredAt },
            },
          ],
        });
        return run;
      });
      const requested = Effect.map(chat(lead), ({ messages }) => messages.at(-1)?.context?.tickets);
      const stuck = yield* settle(null);
      yield* tickets.start({ threadId: lead, projectId, runId: stuck.id, autoDispatch: true });
      expect(yield* deliver(`${target}-two`, text)).toBe(lead);
      expect(yield* requested).toEqual({ autoDispatch: true });
      expect(yield* tickets.read(lead)).toBeNull();

      // A Lead that began and still has questions keeps its board and takes the reply.
      const asked = yield* settle(yield* DateTime.now);
      const board = yield* tickets.start({
        threadId: lead,
        projectId,
        runId: asked.id,
        autoDispatch: true,
      });
      yield* deliver(`${target}-three`, "Use CSV.");
      expect(yield* requested).toBeUndefined();
      expect(yield* tickets.read(lead)).toEqual(board);
      yield* tickets.abandon({ threadId: lead, runId: asked.id });
    }
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("a settled Lead can receive another Swarm in the same chat", () =>
  Effect.gen(function* () {
    const { chat, finish, handOff, primary, role, service } = yield* setup();
    const tickets = yield* TicketStore.TicketStore;
    yield* role("product");
    const sender = yield* service.open({ projectId, roleId: "product" });
    for (const studio of [false, true]) {
      const target = studio ? "builder" : "architect";
      yield* role(target, { workspaceMode: "swarm" });
      const deliver = (requestId: string, text: string) =>
        studio
          ? service.studioSend({ projectId, requestId, text: `@${target} ${text}` })
          : handOff(sender, target, text).pipe(Effect.map((h) => h.targetThreadId!));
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
      expect(yield* primary(target)).toBe(lead);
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

    // A Swarm is a person's choice. It is refused, never sent as a direct build instead.
    yield* finish(target);
    yield* role("coder");
    const swarmInput = { ...input, designSwarm: "pause-after-spec" } as const;
    expect(
      yield* message(service.propose({ ...swarmInput, targetRoleId: "coder" }, "human")),
    ).toContain("can't lead a Swarm");
    const swarmDraft = yield* service.propose(swarmInput, "human");
    expect(swarmDraft.designSwarm).toBe("pause-after-spec");
    const approveSwarm = { ...approve, handoffId: swarmDraft.id };
    expect(yield* message(service.decide({ ...approveSwarm, targetRoleId: "coder" }))).toContain(
      "can't lead a Swarm",
    );
    world.board = {
      projectId,
      threadId: target,
      spec: { version: 1, content: "Spec" },
      tickets: [{ id: "T-1", status: "queued" }],
    } as unknown as TicketState;
    expect(yield* message(service.decide(approveSwarm))).toContain("unfinished Swarm");
    world.board = null;
    expect(steps).toHaveLength(5);
    expect((yield* chat(target)).messages).toHaveLength(3);

    yield* service.decide(approveSwarm);
    const led = yield* chat(target);
    const request = led.messages.at(-1)!;
    const run = led.runs.at(-1)!;
    expect(request.context).toMatchObject({
      tickets: { autoDispatch: false },
      roleHandoff: { designSnapshotId: snapshot.id },
    });
    expect(run.design).toEqual({
      mode: "code",
      referenceSnapshotId: snapshot.id,
      swarm: true,
    });
    const tickets = yield* TicketStore.TicketStore;
    const turn = { thread: led.thread, run, message: request };
    expect((yield* prepareTicketPrompt(tickets, turn)).text).toContain("Pause after spec");
    expect(yield* tickets.read(target)).toMatchObject({ runId: run.id, paused: true });
    // A resumed turn keeps the design and leads on. A direct build beside the board does not.
    const { context: _, ...resume } = request;
    const later = (design: typeof run.design) =>
      prepareTicketPrompt(tickets, { ...turn, run: { ...run, design }, message: resume });
    expect((yield* later(run.design)).text).toContain("Pause after spec");
    expect((yield* later({ mode: "code", referenceSnapshotId: snapshot.id })).text).toBe("");
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("runs a Studio Room post once, in the role's one chat", () => {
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
    expect(sent).toEqual([own, own]);
    const first = yield* chat(own);
    expect(first.thread).toMatchObject({
      title: "Code Reviewer",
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
    expect(yield* post("b", "@reviewer and the types")).toBe(own);
    expect(yield* service.open({ projectId, roleId: "reviewer" })).toBe(own);

    // An unaddressed post goes to the first role that can write, and a Swarm role starts one.
    const swarm = yield* post("c", "Build the importer, pause after spec");
    expect((yield* chat(swarm)).messages[0]?.context?.tickets).toEqual({ autoDispatch: false });
    expect(yield* primary("lead")).toBe(swarm);
    expect(yield* service.open({ projectId, roleId: "lead" })).toBe(swarm);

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

    // An archived chat is history. A retry still finds it, and new work starts clean.
    yield* finish(own);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-room"),
      threadId: own,
    });
    expect(yield* post("a", "@Code Reviewer check the tests")).toBe(own);
    const clean = yield* post("e", "@reviewer again");
    expect(clean).not.toBe(own);
    expect(yield* primary("reviewer")).toBe(clean);
    expect(yield* bindings).toHaveLength(3);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("queues or steers a Studio post while its role works, whatever its card says since", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, role, service, sink, store } = yield* setup();
    const lead = yield* role("lead", { permissionMode: "auto" });
    const post = (requestId: string, text: string, more: Partial<StudioSendInput> = {}) =>
      service.studioSend({ projectId, requestId, text, ...more });
    const room = yield* post("a", "Build the importer");
    const now = yield* DateTime.now;
    const run = (yield* chat(room)).runs[0]!;
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:busy"),
          type: "run.updated",
          threadId: room,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "running", startedAt: now },
        },
      ],
    });

    // More access and another mode wait for the work under way. The message does not.
    const { revision } = yield* store.save({
      projectId,
      expectedRevision: lead.revision,
      role: { ...lead, permissionMode: "full-access", workspaceMode: "design" },
    });
    expect(yield* post("b", "Then draw it")).toBe(room);
    const queued = yield* chat(room);
    expect(queued.runs.map(({ status }) => status)).toEqual(["running", "queued"]);
    expect(queued.runs.at(-1)?.design).toEqual({ mode: "design" });
    expect(queued.thread.runtimeMode).toBe("auto");

    const code = { ...lead, permissionMode: "full-access", workspaceMode: "code" } as const;
    const back = yield* store.save({ projectId, expectedRevision: revision, role: code });
    expect(yield* post("c", "Use the new parser", { delivery: "steer" })).toBe(room);
    // No provider runs here, so the running turn takes nothing. Only a post that asked for its own
    // turn is marked as queued on purpose.
    const askedToQueue = Effect.map(chat(room), ({ runs }) => runs.at(-1)?.explicitQueue === true);
    expect(queued.runs.at(-1)?.explicitQueue).toBe(true);
    expect(yield* askedToQueue).toBe(false);

    // This agent would have to stop its turn to take a file, so the post waits instead.
    const { attachment } = yield* stageUpload({
      type: "image",
      name: "parser.png",
      mimeType: "image/png",
    });
    const session = makeProviderSession(ProviderSessionId.make("session:lead"), now, {
      providerInstanceId: modelSelection.instanceId,
    });
    const { capabilities } = session;
    const providerThreadId = ProviderThreadId.make("provider:lead");
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:session"),
          type: "provider-session.attached",
          threadId: room,
          occurredAt: now,
          payload: {
            ...session,
            capabilities: {
              ...capabilities,
              turns: { ...capabilities.turns, activeSteeringAcceptsAttachments: false },
            },
          },
        },
        {
          id: EventId.make("event:provider-thread"),
          type: "provider-thread.updated",
          threadId: room,
          driver: adapter.driver,
          providerInstanceId: adapter.instanceId,
          occurredAt: now,
          payload: makeProviderThread(room, providerThreadId, now, {
            providerSessionId: session.id,
          }),
        },
        {
          id: EventId.make("event:busy-with-session"),
          type: "run.updated",
          threadId: room,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "running", startedAt: now, providerThreadId },
        },
      ],
    });
    const steer = { delivery: "steer" } as const;
    expect(yield* post("words", "Skip the old one", steer)).toBe(room);
    expect(yield* askedToQueue).toBe(false);
    expect(yield* post("file", "Like this", { ...steer, attachments: [attachment] })).toBe(room);
    expect(yield* askedToQueue).toBe(true);

    // Joining a turn from before the chat was shared would hide the post from the team.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE cq_role_threads SET shared_from = '2999-01-01T00:00:00.000Z' WHERE thread_id = ${room}`;
    expect(yield* post("private", "And the old one", { delivery: "steer" })).toBe(room);
    expect(yield* askedToQueue).toBe(true);

    // A card that now allows less never lets new work run with the old access.
    yield* store.save({
      projectId,
      expectedRevision: back.revision,
      role: { ...lead, permissionMode: "approval-required" },
    });
    expect(yield* message(post("d", "And test it"))).toContain("still working");
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("sends a Studio post's files once, as the role's own copies", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, role, service } = yield* setup();
    const fs = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig;
    yield* role("lead");
    yield* role("reviewer", { permissionMode: "read-only" });
    const picture = { type: "image", name: "shot.png", mimeType: "image/png" };
    const shot = yield* stageUpload(picture);
    const notes = yield* stageUpload({ type: "file", name: "notes.bin", mimeType: "text/plain" });
    const uploads = [shot.attachment, notes.attachment];
    const post = (requestId: string, text: string, attachments: readonly ChatAttachment[]) =>
      service.studioSend({ projectId, requestId, text, attachments });
    const stored = Effect.map(fs.readDirectory(attachmentsDir), (names) => names.toSorted());
    const staged = yield* stored;

    const swept = { ...shot.attachment, id: ChatAttachmentId.make(createPendingAttachmentId()) };
    const taken = {
      ...shot.attachment,
      id: ChatAttachmentId.make(swept.id.replace("pending", "another-chat")),
    };
    for (const [text, attachments, reason] of [
      ["", [], "Write a message"],
      ["@reviewer", [], "Write a message"],
      ["Look", [shot.attachment, { ...swept, name: "gone.png" }], "'gone.png' cannot be sent"],
      ["Look", [shot.attachment, shot.attachment], "Duplicate"],
      ["Look", [shot.attachment, taken], "Attach 'shot.png' again"],
    ] as const) {
      expect(yield* message(post("a", text, attachments))).toContain(reason);
      expect(yield* stored).toEqual(staged);
    }

    // A refused post keeps the uploads, so the same one goes out once it is fixed.
    const sent = yield* Effect.all(
      [post("a", "@reviewer", uploads), post("a", "@reviewer", uploads)],
      { concurrency: "unbounded" },
    );
    const room = sent[0];
    expect(sent).toEqual([room, room]);
    const kept = yield* stored;
    yield* fs.remove(shot.path);
    yield* fs.remove(notes.path);
    expect(yield* post("a", "@reviewer", uploads)).toBe(room);

    const { messages } = yield* chat(room);
    expect(messages).toMatchObject([
      {
        text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        attachments: uploads.map(({ type, name, sizeBytes }) => ({ type, name, sizeBytes })),
      },
    ]);
    const copies = messages[0]!.attachments;
    const paths = copies.map((attachment) =>
      resolveAttachmentPath({ attachmentsDir, attachment })!,
    );
    expect(yield* Effect.forEach(paths, (path) => fs.readFileString(path))).toEqual([
      "shot.png",
      "notes.bin",
    ]);
    expect(kept).toHaveLength(staged.length + copies.length);
    expect(yield* stored).toHaveLength(copies.length);

    const next = yield* stageUpload(picture);
    const lead = yield* post("b", "Match this", [next.attachment]);
    expect(lead).not.toBe(room);
    expect((yield* chat(lead)).messages).toMatchObject([
      { text: "Match this", attachments: [{ name: "shot.png" }] },
    ]);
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

it.live("delivers every handoff to the role's one chat, with no more access than its card", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, finish, handOff, role, service, store, threads } = yield* setup();
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* role("lead");
    const builder = yield* role("builder");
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
    // The chat is the role's own too, so its draft does not depend on the room.
    yield* settings.updateSettings({ features: { studioRoom: false } });
    const sent = yield* service.decide(approve);
    expect(sent.targetThreadId).toBe(own);
    expect(yield* service.decide(approve)).toEqual(sent);
    expect((yield* chat(own)).messages).toMatchObject([
      { context: { roleHandoff: { handoffId: draft.id, sourceThreadId: source } } },
    ]);
    expect(yield* service.open({ projectId, roleId: "lead" })).toBe(source);

    // A person's choices in the chat stay, except access its card no longer allows.
    const plan = { type: "thread.interaction-mode.set", interactionMode: "plan" } as const;
    yield* threads.dispatch({
      ...plan,
      commandId: CommandId.make("command:roles:plan"),
      threadId: own,
    });
    yield* store.save({
      projectId,
      expectedRevision: builder.revision,
      role: { ...builder, permissionMode: "approval-required" },
    });
    expect((yield* chat(own)).thread.runtimeMode).toBe("full-access");
    expect(yield* message(handOff(source, "builder", "Then test it."))).toMatch(
      /still working|queued message/,
    );
    yield* finish(own);
    expect((yield* handOff(source, "builder", "Then document it.")).targetThreadId).toBe(own);
    expect((yield* chat(own)).thread).toMatchObject({
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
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
                "human",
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

/** A lead at work on a person's post, with a teammate it can hand work to. */
const collaborate = Effect.fn("RoleServiceTest.collaborate")(function* (
  reviewerCard: Partial<RoleCardDraft> = {},
) {
  const base = yield* setup();
  const { chat, role, service } = base;
  const settings = yield* ServerSettings.ServerSettingsService;
  yield* role("lead");
  yield* role("reviewer", reviewerCard);
  const reviewer = yield* service.open({ projectId, roleId: "reviewer" });
  const lead = yield* service.studioSend({
    projectId,
    requestId: "start",
    text: "@lead work with @reviewer to improve the importer",
  });
  const activeRun = Effect.fn("RoleServiceTest.activeRun")(function* (threadId: ThreadId) {
    const { runs } = yield* chat(threadId);
    const run = runs.find(ThreadManagementService.isActiveRun);
    if (!run) return yield* Effect.die(`${threadId} has no active turn.`);
    return run.id;
  });
  return {
    ...base,
    lead,
    reviewer,
    activeRun,
    auto: (enabled: boolean) =>
      settings.updateProjectSettingsOverrides(projectId, () => ({
        autoApproveRoleHandoffs: enabled,
      })),
    /** What the sending role's own turn proposes. */
    hop: Effect.fn("RoleServiceTest.hop")(function* (
      from: ThreadId,
      summary: string,
      evidence: {
        readonly commitSha?: string;
        readonly noteIds?: string[];
        readonly receiptId?: string;
      } = {},
    ) {
      const targetRoleId = from === lead ? "reviewer" : "lead";
      return yield* service.propose(
        { projectId, threadId: from, targetRoleId, summary, ...evidence },
        "agent",
        yield* activeRun(from),
      );
    }),
    received: (threadId: ThreadId) =>
      Effect.map(chat(threadId), ({ messages }) =>
        messages.flatMap(({ context }) => context?.roleHandoff?.summary ?? []),
      ),
    approve: (handoff: RoleHandoff) =>
      service.decide({
        projectId,
        threadId: handoff.threadId,
        handoffId: handoff.id,
        decision: "approve",
        expectedSummary: handoff.summary,
      }),
  };
});

it.live("revises a role's waiting handoff in place, and no handoff a person has acted on", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { approve, commitSha, hop, lead, received, reviewer, service, store } =
      yield* collaborate();
    const waiting = Effect.map(store.team({ projectId, threadId: lead }), ({ handoffs }) =>
      handoffs.filter(({ status }) => status === "pending"),
    );
    const first = yield* hop(lead, "Review the importer.", { commitSha });
    const [, latest] = yield* Effect.all(
      [hop(lead, "Review the importer with an empty file."), hop(lead, "Review the parser.")],
      { concurrency: "unbounded" },
    );
    const [revised, ...others] = yield* waiting;
    expect(others.map(({ summary }) => summary)).toEqual([]);
    expect(latest.id).toBe(first.id);
    expect(first.revision).toBe(1);
    expect(first.updatedAt).toBeUndefined();
    expect(revised).toMatchObject({
      id: first.id,
      revision: 3,
      status: "pending",
      createdAt: first.createdAt,
      updatedAt: expect.any(String),
    });
    expect(revised).not.toHaveProperty("commitSha");
    expect(yield* message(approve(first))).toContain("changed");

    // Only the evidence changes here, so the summary alone can't tell the versions apart.
    world.board = {
      projectId,
      threadId: lead,
      spec: { version: 2, content: "Spec" },
      tickets: [
        {
          id: "T-1",
          status: "verified",
          specVersion: 2,
          verification: { headSha: commitSha },
        },
      ],
    } as unknown as TicketState;
    const evidence = { noteIds: [knownNote], receiptId: "T-1" };
    const cited = yield* hop(lead, revised!.summary, evidence);
    expect(cited).toMatchObject({
      ...evidence,
      id: first.id,
      revision: 4,
      receiptSpecVersion: 2,
      commitSha,
    });
    expect(yield* hop(lead, cited.summary, evidence)).toEqual(cited);
    const decision = (choice: "approve" | "dismiss", { revision }: RoleHandoff) => ({
      projectId,
      threadId: lead,
      handoffId: first.id,
      decision: choice,
      expectedSummary: cited.summary,
      expectedRevision: revision!,
    });
    for (const choice of ["approve", "dismiss"] as const) {
      const stale = decision(choice, revised!);
      expect(yield* message(service.decide(stale))).toContain("changed");
      expect(yield* message(store.decide(stale, reviewer))).toContain("changed");
    }
    yield* Effect.flip(
      store.saveApproval(revised!, { summary: "Edited.", targetRoleId: "reviewer" }),
    );
    expect(yield* waiting).toEqual([cited]);
    expect(yield* received(reviewer)).toEqual([]);
    // Only a revision moves `updatedAt`, never a decision.
    expect(yield* service.decide(decision("approve", cited))).toMatchObject({
      ...evidence,
      status: "sent",
      updatedAt: cited.updatedAt,
    });
    expect(yield* received(reviewer)).toEqual([cited.summary]);

    // A revision that arrives while a person's approval goes out is new work.
    const next = yield* hop(lead, "Review the exporter.");
    expect(next).toMatchObject({ status: "pending", revision: 1 });
    expect(next.id).not.toBe(first.id);
    let late: Fiber.Fiber<RoleHandoff, Effect.Error<ReturnType<typeof hop>>> | undefined;
    world.beforeApprovalSave = () =>
      hop(lead, "Review the exporter's headers.").pipe(
        Effect.forkDetach({ startImmediately: true }),
        Effect.map((fiber) => {
          late = fiber;
        }),
      );
    const sent = yield* service.decide({
      projectId,
      threadId: lead,
      handoffId: next.id,
      decision: "approve",
      expectedSummary: next.summary,
      summary: "Review only the exporter.",
    });
    expect(sent).toMatchObject({ status: "sent", summary: "Review only the exporter." });
    expect(sent.updatedAt).toBeUndefined();
    delete world.beforeApprovalSave;
    const added = yield* Fiber.join(late!);
    expect(added).toMatchObject({ status: "pending", revision: 1 });
    expect(added.id).not.toBe(next.id);

    // Its message is out although saving that failed, so new text would never be delivered.
    world.loseNextRecord = true;
    yield* Effect.flip(approve(added));
    const fresh = yield* hop(lead, "Review the release note.");
    expect(fresh.id).not.toBe(added.id);
    expect(yield* approve(added)).toMatchObject({ status: "sent", summary: added.summary });

    // What a person wrote stays theirs, and repeating the text they edited adds nothing.
    const edited = yield* store.saveApproval(fresh, {
      summary: "Review the release note's links.",
      targetRoleId: "reviewer",
    });
    expect(yield* hop(lead, fresh.summary)).toEqual(edited);
    const drafted = yield* service.propose(
      { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Review the changelog." },
      "human",
    );
    const own = yield* hop(lead, "Review the screenshots.");
    expect((yield* waiting).map(({ id, summary }) => [id, summary])).toEqual([
      [own.id, own.summary],
      [drafted.id, drafted.summary],
      [edited.id, edited.summary],
    ]);
    expect(yield* received(reviewer)).toEqual([cited.summary, sent.summary, added.summary]);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});

it.live("delivers teammates' handoffs live only while Auto-collaborate is on, with no cap", () =>
  Effect.gen(function* () {
    const { approve, auto, commitSha, finish, hop, lead, received, reviewer, service } =
      yield* collaborate();

    const asked = yield* hop(lead, "Agree on the file split.");
    expect(asked.status).toBe("pending");
    expect(asked.autoApproved).toBeUndefined();
    expect(yield* received(reviewer)).toEqual([]);
    const approved = yield* approve(asked);
    expect(approved).toMatchObject({ status: "sent", targetThreadId: reviewer });
    expect(approved.autoApproved).toBeUndefined();
    yield* finish(reviewer);

    yield* auto(true);
    const steps: ReadonlyArray<readonly [string, { commitSha?: string; noteIds?: string[] }?]> = [
      ["I take the parser and you take the preview table.", { noteIds: [knownNote] }],
      ["Preview table is ready for real rows.", { commitSha }],
      ["Rows are connected. Check a file with 5,000 of them."],
      ["Scrolling stutters after row 2,000."],
      ["The table now renders only visible rows. Measure it again."],
      ["Scrolling is smooth. The empty state has no message."],
      ["Added an empty state with an Import button."],
      ["That button can't be reached by keyboard."],
      ["It takes focus after the file picker closes."],
      ["Keyboard and screen reader both pass. Ready for a person."],
    ];
    for (const [index, [summary, evidence]] of steps.entries()) {
      const [from, to] = index % 2 === 0 ? [lead, reviewer] : [reviewer, lead];
      const sent = yield* hop(from, summary, evidence);
      expect(sent).toMatchObject({ status: "sent", autoApproved: true, targetThreadId: to });
      expect((yield* received(to)).at(-1)).toBe(summary);
      yield* finish(from);
    }
    expect(yield* received(reviewer)).toHaveLength(6);
    expect(yield* received(lead)).toHaveLength(5);

    // The switch frees agents only, and turning it off holds the next handoff again.
    const drafted = yield* service.propose(
      { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Review the release." },
      "human",
    );
    expect(drafted.status).toBe("pending");
    yield* auto(false);
    const held = yield* hop(lead, "Write the release note.");
    expect(held.status).toBe("pending");
    // Turning it on again must not send what a person was asked to decide.
    yield* auto(true);
    expect(yield* hop(lead, held.summary)).toEqual(held);
    expect(yield* received(reviewer)).toHaveLength(6);
    // A revised brief goes out by itself, and the version it replaces stops waiting.
    expect(yield* hop(lead, "Write the release note for 0.3.")).toMatchObject({
      id: held.id,
      status: "sent",
      autoApproved: true,
    });
    expect((yield* received(reviewer)).at(-1)).toBe("Write the release note for 0.3.");
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("delivers an automatic handoff once when its record is lost before a restart", () =>
  withDatabaseFile((databasePath) => {
    const world: World = { board: null, loseNextRecord: false, databasePath };
    const summary = "Check the importer with an empty file.";
    return Effect.gen(function* () {
      const { reviewer, request, runId } = yield* Effect.gen(function* () {
        const team = yield* collaborate();
        yield* team.auto(true);
        const runId = yield* team.activeRun(team.lead);
        const request = {
          projectId,
          threadId: team.lead,
          targetRoleId: "reviewer",
          summary,
        };
        world.loseNextRecord = true;
        // The message is out whether or not this attempt can say so.
        yield* Effect.exit(team.service.propose(request, "agent", runId));
        expect(world.loseNextRecord).toBe(false);
        expect(yield* team.received(team.reviewer)).toEqual([summary]);
        return { reviewer: team.reviewer, request, runId };
      }).pipe(Effect.provide(layerFor(world)), Effect.scoped);

      yield* Effect.gen(function* () {
        const service = yield* RoleService.RoleService;
        const settings = yield* ServerSettings.ServerSettingsService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const sql = yield* SqlClient.SqlClient;
        yield* settings.updateProjectSettingsOverrides(projectId, () => ({
          autoApproveRoleHandoffs: true,
        }));
        const propose = service.propose(request, "agent", runId);
        const [first, second] = yield* Effect.all([propose, propose], {
          concurrency: "unbounded",
        });
        const third = yield* propose;
        expect(first).toMatchObject({
          status: "sent",
          autoApproved: true,
          targetThreadId: reviewer,
        });
        expect([second.id, third.id]).toEqual([first.id, first.id]);
        expect([second.status, third.status]).toEqual(["sent", "sent"]);
        expect(yield* sql`SELECT id, status FROM cq_role_handoffs`).toEqual([
          { id: first.id, status: "sent" },
        ]);
        expect((yield* threads.getThreadProjection(reviewer)).messages).toMatchObject([
          { id: `message:role-handoff:${first.id}:1` },
        ]);
      }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
    });
  }),
);

it.live("pauses a repeated or empty handoff until a person continues it", () =>
  Effect.gen(function* () {
    const { approve, auto, commitSha, finish, hop, lead, received, reviewer } =
      yield* collaborate();
    yield* auto(true);
    const review = "Check the importer.";
    expect((yield* hop(lead, review)).status).toBe("sent");
    yield* finish(lead);
    expect((yield* hop(reviewer, "Thanks, looks good.")).status).toBe("sent");
    yield* finish(reviewer);

    const repeated = yield* hop(lead, "check  the importer");
    expect(repeated).toMatchObject({ status: "pending", autoPaused: true });
    expect(yield* received(reviewer)).toEqual([review]);
    const resumed = yield* approve(repeated);
    expect(resumed).toMatchObject({ status: "sent", targetThreadId: reviewer });
    expect(resumed.autoApproved).toBeUndefined();
    yield* finish(lead);

    // Neither side adds anything, so this ends however the thanks are worded.
    const thanks = ["Glad to help, thank you.", "Thanks again, great work."];
    let from = reviewer;
    let last: RoleHandoff | undefined;
    for (let index = 0; index < 8 && last?.status !== "pending"; index++) {
      if (last) {
        yield* finish(from);
        from = from === lead ? reviewer : lead;
      }
      last = yield* hop(from, thanks[index % 2]!);
    }
    expect(last).toMatchObject({ status: "pending", autoPaused: true });

    const progress = yield* hop(from, "Fixed the empty file crash.", { commitSha });
    expect(progress).toMatchObject({ status: "sent", autoApproved: true });
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live.each(["one role", "the team"] as const)(
  "never delivers a late handoff from a turn stopped with %s",
  (scope) => {
    const world: World = { board: null, loseNextRecord: false };
    return Effect.gen(function* () {
      const team = yield* collaborate();
      const { activeRun, auto, chat, hop, lead, received, reviewer, service } = team;
      yield* auto(true);
      const delivered = ["Check the parser.", "Check the preview table."];
      for (const summary of delivered) expect((yield* hop(lead, summary)).status).toBe("sent");
      expect((yield* chat(reviewer)).runs.map(({ status }) => status)).toContain("queued");
      const stoppedRun = yield* activeRun(lead);
      const late = (summary: string) =>
        service.propose(
          { projectId, threadId: lead, targetRoleId: "reviewer", summary },
          "agent",
          stoppedRun,
        );

      // One handoff has passed its checks when the person clicks Stop.
      const reached = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      world.beforePropose = () =>
        Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(resume)));
      const racing = yield* Effect.forkChild(late("Check the export too."));
      yield* Deferred.await(reached);
      const stopping = yield* service
        .studioStop({ projectId, ...(scope === "one role" ? { threadId: lead } : {}) })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(resume, undefined);
      expect((yield* Fiber.join(racing)).status).toBe("pending");
      yield* Fiber.join(stopping);
      delete world.beforePropose;

      expect((yield* late("Check the settings as well.")).status).toBe("pending");
      expect(yield* received(reviewer)).toEqual(delivered);
      if (scope === "the team") {
        const { runs } = yield* chat(reviewer);
        expect(runs.filter(({ status }) => status === "queued")).toEqual([]);
      }

      // Stop ends those turns, not the collaboration. A person's next post starts it again.
      yield* service.studioSend({ projectId, requestId: "again", text: "@lead carry on" });
      expect((yield* late("Check the old turn.")).status).toBe("pending");
      expect(yield* hop(lead, "Check the new importer.")).toMatchObject({
        status: "sent",
        autoApproved: true,
      });
    }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
  },
);

it.live("never releases a teammate's held queue with an automatic handoff", () =>
  Effect.gen(function* () {
    const { activeRun, approve, auto, chat, hop, received, lead, reviewer, service, threads } =
      yield* collaborate();
    yield* auto(true);
    for (const text of ["Check the parser.", "Then rewrite it."]) {
      yield* service.studioSend({ projectId, requestId: text, text: `@reviewer ${text}` });
    }
    // Stopping a chat holds what a person queued there until they send something again.
    yield* threads.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("command:roles:hold"),
      threadId: reviewer,
      expectedLatestRunId: yield* activeRun(reviewer),
      reason: "Stopped by a person.",
    });
    const queue = Effect.map(chat(reviewer), ({ runs }) =>
      runs.flatMap(({ id, status, queueHeld }) => (status === "queued" ? [{ id, queueHeld }] : [])),
    );
    const held = yield* queue;
    expect(held).toEqual([{ id: expect.anything(), queueHeld: true }]);

    const waiting = yield* hop(lead, "Check the preview table.");
    expect(waiting.status).toBe("pending");
    expect(waiting.autoApproved).toBeUndefined();
    expect(yield* queue).toEqual(held);
    expect(yield* received(reviewer)).toEqual([]);

    expect(yield* approve(waiting)).toMatchObject({ status: "sent", targetThreadId: reviewer });
    expect(yield* received(reviewer)).toEqual([waiting.summary]);
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("starts a Swarm from an agent's handoff only once a person approves it", () =>
  Effect.gen(function* () {
    const { activeRun, approve, auto, chat, finish, lead, role, service } = yield* collaborate();
    yield* role("builder", { workspaceMode: "swarm" });
    const builder = yield* service.open({ projectId, roleId: "builder" });
    const runId = yield* activeRun(lead);
    const propose = (summary: string) =>
      service.propose(
        { projectId, threadId: lead, targetRoleId: "builder", summary },
        "agent",
        runId,
      );
    const latest = Effect.map(chat(builder), ({ messages }) => messages.at(-1)?.context);

    yield* auto(true);
    const sent = yield* propose("Swarm this: build the importer.");
    expect(sent).toMatchObject({ status: "sent", autoApproved: true, targetThreadId: builder });
    const automatic = yield* latest;
    expect(automatic?.roleHandoff?.handoffId).toBe(sent.id);
    expect(automatic?.tickets).toBeUndefined();
    yield* finish(builder);

    yield* auto(false);
    const asked = yield* propose("Swarm this: build the exporter.");
    expect(asked.status).toBe("pending");
    expect((yield* approve(asked)).status).toBe("sent");
    const approved = yield* latest;
    expect(approved?.roleHandoff?.handoffId).toBe(asked.id);
    expect(approved?.tickets).toEqual({ autoDispatch: true });
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("keeps every handoff check while Auto-collaborate is on", () =>
  Effect.gen(function* () {
    const team = yield* collaborate({ permissionMode: "read-only" });
    const { activeRun, approve, auto, chat, finish, hop, lead, received, reviewer } = team;
    const { role, root, service, store } = team;
    const projects = yield* ProjectService.ProjectService;
    const fs = yield* FileSystem.FileSystem;
    const elsewhere = ProjectId.make("project:elsewhere");
    yield* fs.makeDirectory(`${root}/elsewhere`);
    yield* projects.create({
      commandId: CommandId.make("command:roles:elsewhere"),
      projectId: elsewhere,
      title: "Elsewhere",
      workspaceRoot: yield* fs.realPath(`${root}/elsewhere`),
    });
    yield* store.save({
      projectId: elsewhere,
      expectedRevision: null,
      role: {
        slug: "outsider",
        name: "outsider",
        shortLabel: "O",
        modelSelection,
        permissionMode: "full-access",
        workspaceMode: "code",
        sessionCadence: "continuous",
        autoRefreshMemory: false,
        instructions: "Act as outsider.",
      },
    });
    yield* auto(true);
    const runId = yield* activeRun(lead);
    const base = { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Check it." };
    const designSnapshotId = "00000000-0000-4000-8000-0000000000d2";
    for (const [change, reason] of [
      [{ noteIds: ["cq-internal/roles/lead.memory.md"] }, "with that role"],
      [{ noteIds: ["cq-internal/roles/reviewer.md"] }, "with that role"],
      [{ designSnapshotId }, "Only a person"],
      [{ designSnapshotId, designSwarm: "auto-dispatch" as const }, "Only a person"],
      [{ designSwarm: "auto-dispatch" as const }, "Choose a saved design"],
      [{ commitSha: "0".repeat(40) }, "not in the project"],
      [{ receiptId: "T-1" }, "verified task"],
      [{ targetRoleId: "outsider" }, "not in this project"],
      [{ targetRoleId: "lead" }, "to itself"],
      [{ projectId: elsewhere, targetRoleId: "outsider" }, "open thread in this project"],
    ] as const) {
      expect(yield* message(service.propose({ ...base, ...change }, "agent", runId))).toContain(
        reason,
      );
    }
    expect((yield* store.team({ projectId, threadId: lead })).handoffs).toEqual([]);
    expect(yield* received(reviewer)).toEqual([]);

    expect((yield* hop(lead, "Read the importer.")).status).toBe("sent");
    expect((yield* chat(reviewer)).thread.runtimeMode).toBe("approval-required");
    expect((yield* store.forThread({ projectId, threadId: reviewer }))?.permissionMode).toBe(
      "read-only",
    );

    // A builder at work with more access than its card now allows can't take this yet.
    const builder = yield* role("builder");
    const own = yield* service.studioSend({ projectId, requestId: "b", text: "@builder build it" });
    yield* store.save({
      projectId,
      expectedRevision: builder.revision,
      role: { ...builder, permissionMode: "approval-required" },
    });
    const refused = yield* service.propose(
      { ...base, targetRoleId: "builder", summary: "Fix the importer." },
      "agent",
      runId,
    );
    expect(refused.status).toBe("pending");
    expect(yield* received(own)).toEqual([]);
    yield* finish(own);
    expect(yield* approve(refused)).toMatchObject({ status: "sent", targetThreadId: own });
    expect((yield* chat(own)).thread.runtimeMode).toBe("approval-required");
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("sends a read-only role nothing on an agent that can't keep the project read-only", () => {
  const world: World = { board: null, loseNextRecord: false, checkedProvider: true };
  const blocked = "can't keep the project read-only";
  return Effect.gen(function* () {
    const { approve, chat, finish, handOff, hop, lead, primary, received, ...team } =
      yield* collaborate({ permissionMode: "read-only" });
    const { reviewer, role, service, store, threads } = team;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateProjectSettingsOverrides(projectId, () => ({
      autoApproveRoleHandoffs: true,
      providerInstances: { [checkedSelection.instanceId]: { enabled: true } },
    }));
    const messageCount = Effect.map(chat(reviewer), ({ messages }) => messages.length);
    const post = (requestId: string, text: string, more: Partial<StudioSendInput> = {}) =>
      service.studioSend({ projectId, requestId, text, ...more });
    const unsent = Effect.fnUntraced(function* (commandId: string) {
      const receipt = yield* receipts.getByCommandId(CommandId.make(commandId));
      expect(Option.isNone(receipt), commandId).toBe(true);
    });

    // A role with no chat yet doesn't get one from work it can't take.
    const locked = { permissionMode: "read-only", modelSelection: checkedSelection } as const;
    yield* role("auditor", locked);
    yield* role("critic", { ...locked, workspaceMode: "design" });
    for (const id of ["auditor", "critic"]) {
      expect(yield* message(post(id, `@${id} check the importer`))).toContain(blocked);
      expect(
        yield* message(post(`${id}-picked`, "Check the importer", { targetRoleId: id })),
      ).toContain(blocked);
      yield* unsent(`studio:${projectId}:${id}`);
      yield* unsent(`studio:${projectId}:${id}-picked`);
      expect(yield* message(handOff(lead, id, `Check the importer, ${id}.`))).toContain(blocked);
      expect(yield* primary(id)).toBeNull();
    }
    const auditor = yield* service.open({ projectId, roleId: "auditor" });
    expect(yield* message(post("opened", "@auditor check the importer"))).toContain(blocked);
    expect((yield* chat(auditor)).messages).toEqual([]);

    // A Design role that may write keeps working there.
    yield* role("designer", {
      permissionMode: "approval-required",
      workspaceMode: "design",
      modelSelection: checkedSelection,
    });
    const designer = yield* post("draw", "@designer draw the importer");
    expect((yield* chat(designer)).runs).toMatchObject([
      { modelSelection: checkedSelection, design: { mode: "design" } },
    ]);

    // A handoff runs on the chat's model, and a post on the card's.
    yield* editRole("reviewer", { modelSelection: checkedSelection });
    expect((yield* hop(lead, "Read the importer.")).status).toBe("sent");
    const delivered = yield* messageCount;
    expect(yield* message(post("card", "@reviewer and the exporter"))).toContain(blocked);
    yield* unsent(`studio:${projectId}:card`);
    expect(yield* messageCount).toBe(delivered);
    expect((yield* chat(reviewer)).thread.modelSelection).toEqual(modelSelection);

    yield* finish(reviewer);
    yield* editRole("reviewer", { modelSelection });
    const choose = (name: string, selection: typeof modelSelection) =>
      threads.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`command:roles:model:${name}`),
        threadId: reviewer,
        modelSelection: selection,
      });
    yield* choose("checked", checkedSelection);
    const held = yield* hop(lead, "Check the importer with an empty file.");
    expect(held.status).toBe("pending");
    expect(held.autoPaused).toBeUndefined();
    expect(yield* message(approve(held))).toContain(blocked);
    yield* unsent(`role-handoff:${held.id}:1`);
    expect(yield* received(reviewer)).toEqual(["Read the importer."]);
    const { handoffs } = yield* store.team({ projectId, threadId: lead });
    expect(handoffs.find(({ id }) => id === held.id)?.status).toBe("pending");

    // The same handoff goes out once the chat is back on an agent that can hold it.
    yield* choose("enforced", modelSelection);
    expect(yield* approve(held)).toMatchObject({ status: "sent", targetThreadId: reviewer });
    yield* finish(reviewer);
    yield* choose("checked-again", checkedSelection);
    expect(yield* post("card-wins", "@reviewer and the exporter")).toBe(reviewer);
    expect((yield* chat(reviewer)).runs.at(-1)?.modelSelection).toEqual(modelSelection);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});
