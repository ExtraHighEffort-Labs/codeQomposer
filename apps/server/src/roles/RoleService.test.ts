import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ROLE_HANDOFF_PAGE_SIZE,
  type RoleCardDraft,
  RoleError,
  type RuntimeMode,
  type ThreadId,
  type TicketState,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import { gatewayLayer } from "../../testkit/RoleFixtures.ts";
import { ServerConfig } from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { internalDirectory } from "../knowledge/KnowledgeScope.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import { prepareTicketPrompt } from "../tickets/TicketPrompt.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as RoleFiles from "./RoleFiles.ts";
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
  loseNextRecord: boolean;
  beforeApprovalSave?: () => Effect.Effect<void>;
}

const layerFor = (world: World, maxRuntimeMode?: RuntimeMode) => {
  const layerStore = Layer.effect(
    RoleStore.RoleStore,
    Effect.map(RoleStore.RoleStore, (store) =>
      RoleStore.RoleStore.of({
        ...store,
        saveSummary: (handoff, summary) =>
          (world.beforeApprovalSave?.() ?? Effect.void).pipe(
            Effect.andThen(store.saveSummary(handoff, summary)),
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
        Layer.effect(
          TicketStore.TicketStore,
          Effect.map(TicketStore.TicketStore, (store) => ({
            ...store,
            read: (threadId: ThreadId) =>
              world.board?.threadId === threadId
                ? Effect.succeed(world.board)
                : store.read(threadId),
          })),
        ).pipe(Layer.provide(TicketStore.layer)),
        KnowledgeVaultService.layer,
      ),
    ),
    Layer.provide(KnowledgeIndex.layer),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "cq-roles-",
        name: "role-service",
        design: DesignFixtures.layerUnused,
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
  return {
    commitSha,
    role,
    service,
    store,
    threads,
    chat: (threadId: ThreadId) => threads.getThreadProjection(threadId),
    primary: Effect.fn("RoleServiceTest.primary")(function* (roleId: string) {
      const { roles } = yield* store.team({ projectId });
      return roles.find(({ id }) => id === roleId)!.primaryThreadId!;
    }),
  };
});

const message = <A, R>(effect: Effect.Effect<A, RoleError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.message);

it.live("continues a task without a primary and detaches it when it moves projects", () =>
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
    const threadId = yield* service.open({ ...ref, fresh: true });
    expect(yield* service.open({ ...ref, fresh: false })).toBe(threadId);
    yield* store.bind({ ...ref, threadId, primary: true });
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

it.live("opens each fresh task with unread work and drops deleted destinations", () =>
  Effect.gen(function* () {
    const { role, service, store, threads } = yield* setup();
    yield* role("lead");
    yield* role("reviewer", { sessionCadence: "fresh-per-task" });
    const source = yield* service.open({ projectId, roleId: "lead" });
    const ref = { projectId, roleId: "reviewer", fresh: false };
    const send = Effect.fn("test.send")(function* (summary: string) {
      const draft = yield* store.propose(
        { projectId, threadId: source, targetRoleId: ref.roleId, summary },
        "human",
      );
      return yield* service.decide({
        projectId,
        threadId: source,
        handoffId: draft.id,
        decision: "approve",
        expectedSummary: draft.summary,
        summary: draft.summary,
      });
    });
    const first = yield* send("Review the importer.");
    const second = yield* send("Review the exporter.");
    expect(first.targetThreadId).not.toBe(second.targetThreadId);
    const newest = yield* service.open(ref);
    expect(newest).toBe(second.targetThreadId);
    yield* store.markRead({ projectId, threadId: newest, handoffIds: [second.id] });
    const older = yield* service.open(ref);
    expect(older).toBe(first.targetThreadId);
    const next = yield* Stream.toPull(store.changes({ projectId }));
    expect((yield* next)[0]?.roles[1]?.unread).toBe(1);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:roles:delete-target"),
      threadId: older,
    });
    expect((yield* next)[0]?.roles[1]?.unread).toBe(0);
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:roles:archive-target"),
      threadId: newest,
    });
    expect((yield* next)[0]?.roles[1]?.primaryThreadId).toBeNull();
    expect(yield* service.open(ref)).not.toBe(newest);
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("opens one chat per role with the role's defaults, within the managed limit", () =>
  Effect.gen(function* () {
    const { chat, primary, role, service } = yield* setup();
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
    const fresh = yield* service.open({ projectId, roleId: "lead", fresh: true });
    expect(fresh).not.toBe(first);
    expect(yield* primary("lead")).toBe(first);

    const designer = yield* chat(yield* service.open({ projectId, roleId: "designer" }));
    expect(designer.thread).toMatchObject({
      runtimeMode: "approval-required",
      design: { mode: "design" },
    });

    yield* service.refresh({ projectId, threadId: first });
    yield* service.refresh({ projectId, threadId: first });
    expect((yield* chat(first)).messages).toHaveLength(1);

    const session = yield* service.open({ projectId, roleId: "lead", fresh: true });
    expect(session).not.toBe(first);
    expect(yield* primary("lead")).toBe(first);
  }).pipe(
    Effect.provide(layerFor({ board: null, loseNextRecord: false }, "auto-accept-edits")),
    Effect.scoped,
  ),
);

it.live("sends an approved handoff once and nothing before approval", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, primary, role, service, store, threads } = yield* setup();
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* role("lead");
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
    const { chat, primary, role, service, store } = yield* setup();
    const tickets = yield* TicketStore.TicketStore;
    yield* role("lead", { name: "Hold" });
    yield* role("builder", { workspaceMode: "swarm", sessionCadence: "fresh-per-task" });
    const threadId = yield* service.open({ projectId, roleId: "lead" });
    const automatic = "Swarm this: build the importer.";
    const held = "Swarm this, pause after spec";
    const stale = yield* service.propose(
      { projectId, threadId, targetRoleId: "builder", summary: held },
      "human",
    );
    // One client saved an edit but failed to dispatch. Another still sees the hold.
    yield* store.saveSummary(stale, automatic);
    const retry = { projectId, threadId, handoffId: stale.id, decision: "approve" } as const;
    expect(yield* message(service.decide(retry))).toContain("changed");
    expect(
      yield* message(service.decide({ ...retry, expectedSummary: held, summary: held })),
    ).toContain("changed");
    expect(yield* primary("builder")).toBeNull();
    yield* service.decide({ ...retry, decision: "dismiss" });

    for (const [draft, summary, paused] of [
      [held, automatic, false],
      [automatic, held, true],
    ] as const) {
      const handoff = yield* service.propose(
        { projectId, threadId, targetRoleId: "builder", summary: draft },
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
      if (paused) expect((yield* Effect.flip(prepare)).message).toContain("paused board");
      else expect((yield* prepare).tickets[0]?.dispatchedSpecVersion).toBe(1);
    }
  }).pipe(Effect.provide(layerFor({ board: null, loseNextRecord: false })), Effect.scoped),
);

it.live("accepts only evidence from the source thread's project and Swarm", () => {
  const world: World = { board: null, loseNextRecord: false };
  return Effect.gen(function* () {
    const { chat, commitSha, primary, role, service, store } = yield* setup();
    yield* role("lead");
    yield* role("builder", { workspaceMode: "swarm", sessionCadence: "fresh-per-task" });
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
    world.beforeApprovalSave = () =>
      Effect.sync(() => {
        world.board = board(commitSha, 2);
      });
    expect(
      yield* message(
        service.decide({ ...approve, handoffId: another.id, summary: "Review the new work." }),
      ),
    ).toContain("verification");
    const receiving = yield* primary("builder");
    expect(receiving).not.toBe(sent.targetThreadId);
    expect((yield* chat(receiving)).messages).toEqual([]);
  }).pipe(Effect.provide(layerFor(world)), Effect.scoped);
});
