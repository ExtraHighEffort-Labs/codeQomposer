import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { seedProject } from "../../testkit/projectFixtures.ts";
import { draft, layerStore } from "../../testkit/RoleFixtures.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("environment-team-reads");
const projectId = ProjectId.make("project-team");
const otherProjectId = ProjectId.make("project-other");
const thread = (name: string) => ThreadId.make(`thread-${name}`);
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, minute));
const PRIVATE = /SECRET/;

/** Each role with its chat now, and the chats it had before that one. */
const TEAM = [
  { slug: "designer", project: projectId, earlier: [] },
  { slug: "lead", project: projectId, earlier: ["lead-room"] },
  { slug: "retired", project: projectId, earlier: [] },
  { slug: "quiet", project: projectId, earlier: [] },
  { slug: "artist", project: projectId, earlier: [] },
  { slug: "stranger", project: otherProjectId, earlier: [] },
] as const;
/** Threads the roles above delegated, and one that belongs to no role. */
const WORKERS = { "lead-worker": "lead", "designer-worker": "designer" } as const;

const layerBase = layerStore.pipe(
  Layer.provideMerge(
    makeMcpTestBaseLayer({
      prefix: "t3-team-reads-",
      name: "team-reads",
      environmentDescriptor: descriptorOf(environmentId, "Team reads"),
      settings: { features: { roles: true } },
    }),
  ),
);
const layerTools = Layer.mergeAll(
  McpHttpServer.layerRolesToolkit,
  McpHttpServer.layerOrchestratorToolkit,
  McpHttpServer.layerThreadToolkit,
  McpHttpServer.layerAttachmentToolkit.pipe(
    Layer.provide(AssetSigner.layer),
    Layer.provide(DocumentText.layer),
  ),
);
const layerTest = layerTools.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(layerBase),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "team-reads", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "team-reads", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

interface Value {
  readonly note?: string;
  readonly roles: ReadonlyArray<{ readonly id: string; readonly chat?: unknown }>;
  readonly items: ReadonlyArray<{ readonly text: string }>;
  readonly recentRuns: ReadonlyArray<{ readonly runId: string }>;
  readonly nextPosition: number;
}

/** `teamReadsOnly` is what the MCP endpoint sets for a read-only role. */
const call = (
  name: string,
  args: Record<string, unknown>,
  { from = "designer", teamReadsOnly = false } = {},
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "team-reads",
        thread: {
          threadId: thread(from),
          providerSessionId: "team-reads",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
        roles: "propose",
        ...(teamReadsOnly ? { teamReadsOnly: true } : {}),
      }),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
    return {
      failed: result.isError === true,
      // The server has already checked this against the tool's own result schema.
      value: result.structuredContent as unknown as Value,
      text: JSON.stringify([result.content, result.structuredContent]),
    };
  });
const texts = (read: { readonly value: Value }) => read.value.items.map((item) => item.text);

const output = (value: string) => ({ value, submittedAt: DateTime.formatIso(at(1)) });

const seed = Effect.gen(function* () {
  const store = yield* RoleStore;
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  let next = 0;
  const id = () => `team-reads:${next++}`;
  const write = (...events: OrchestrationV2DomainEvent[]) => sink.write({ events });
  const turn = Effect.fnUntraced(function* (
    name: string,
    ordinal: number,
    minute: number,
    ask: string,
    reply: string,
    { output: result, ...run }: Partial<OrchestrationV2Run> = {},
    message: Partial<OrchestrationV2ConversationMessage> = {},
  ) {
    const threadId = thread(name);
    const runId = RunId.make(`${name}:${ordinal}`);
    const askId = MessageId.make(`${name}:${ordinal}:ask`);
    const replyId = MessageId.make(`${name}:${ordinal}:reply`);
    yield* write(
      runEvent(
        id(),
        "run.created",
        makeRun(threadId, runId, at(minute), { ordinal, userMessageId: askId, ...run }),
      ),
      messageUpdatedEvent(
        id(),
        makeMessage(threadId, askId, at(minute), { runId, role: "user", text: ask, ...message }),
      ),
      messageUpdatedEvent(
        id(),
        makeMessage(threadId, replyId, at(minute + 1), { runId, text: reply }),
      ),
      turnItemUpdatedEvent(
        id(),
        makeTurnItem(threadId, TurnItemId.make(askId), at(minute), {
          type: "user_message",
          runId,
          ordinal: ordinal * 10,
          messageId: askId,
          createdBy: message.createdBy ?? "user",
          creationSource: "web",
          inputIntent: "turn_start",
          text: ask,
          attachments: [],
        }),
      ),
      turnItemUpdatedEvent(
        id(),
        makeTurnItem(threadId, TurnItemId.make(replyId), at(minute + 1), {
          type: "assistant_message",
          runId,
          ordinal: ordinal * 10 + 5,
          messageId: replyId,
          text: reply,
          streaming: false,
        }),
      ),
    );
    if (result === undefined) return;
    yield* write({
      id: EventId.make(id()),
      type: "run.output-submitted",
      threadId,
      runId,
      occurredAt: at(minute + 1),
      payload: { runId, output: result },
    });
  });
  const create = (name: string, more: Parameters<typeof makeThread>[2] = {}) =>
    write(threadCreatedEvent(id(), makeThread(thread(name), at(0), { projectId, ...more })));
  yield* create("designer");
  yield* create("lead", { branch: "feat/fonts", worktreePath: "/work/app-fonts" });
  yield* create("lead-room");
  yield* create("lead-earlier");
  yield* create("retired");
  yield* create("quiet", { archivedAt: at(0) });
  // The pill is back on Code while the Design turn still runs.
  yield* create("artist", { design: { mode: "code" } });
  yield* create("stranger", { projectId: otherProjectId });
  yield* create("plain");
  for (const [name, lead] of Object.entries(WORKERS)) {
    yield* create(name, {
      lineage: {
        rootThreadId: thread(lead),
        parentThreadId: thread(lead),
        relationshipToParent: "subagent",
      },
    });
  }
  for (const { slug, project, earlier } of TEAM) {
    const role = yield* store.save({
      projectId: project,
      role: {
        ...draft(slug, "SECRET standing instructions"),
        ...(slug === "artist" ? { permissionMode: "approval-required" as const } : {}),
      },
      expectedRevision: null,
    });
    for (const chat of [...earlier, slug]) {
      yield* store.bind({ projectId: project, threadId: thread(chat), roleId: slug });
    }
    if (slug === "retired") {
      yield* store.archive({
        projectId: project,
        roleId: slug,
        expectedRevision: role.revision,
        archived: true,
      });
    }
  }
  // The upgrade to one chat per role leaves an unused direct chat like this: bound and never shared.
  yield* sql`
    INSERT INTO cq_role_threads (thread_id, project_id, role_id)
    VALUES (${thread("lead-earlier")}, ${projectId}, 'lead')
  `;
  for (const name of ["designer", "designer-worker", "plain"]) {
    yield* turn(name, 1, 0, "Look at the fonts", "Looking.", { status: "running" });
  }
  yield* turn("artist", 1, 0, "Draw it", "Drawing.", {
    status: "running",
    design: { mode: "design" },
  });
  for (const name of ["lead-earlier", "lead-room", "lead-worker", "retired", "quiet", "stranger"]) {
    yield* turn(name, 1, 1, "SECRET question", "SECRET answer", {
      output: output("SECRET result"),
    });
  }
  const checkpoint = (ordinal: number, path: string) => {
    const checkpointId = CheckpointId.make(`lead-checkpoint-${ordinal}`);
    return Effect.as(
      write({
        id: EventId.make(id()),
        type: "checkpoint.captured",
        threadId: thread("lead"),
        occurredAt: at(1),
        payload: {
          id: checkpointId,
          threadId: thread("lead"),
          scopeId: CheckpointScopeId.make("scope"),
          runId: RunId.make(`lead:${ordinal}`),
          nodeId: NodeId.make("node"),
          parentCheckpointId: null,
          ordinalWithinScope: ordinal,
          appRunOrdinal: ordinal,
          ref: CheckpointRef.make(`refs/checkpoint-${ordinal}`),
          status: "ready",
          files: [{ path, kind: "modified", additions: 14, deletions: 3 }],
          capturedAt: at(1),
        },
      }),
      { checkpointId },
    );
  };
  yield* turn("lead", 1, 1, "Early question", "Early answer", {
    ...(yield* checkpoint(1, "src/early.ts")),
    output: output("Early draft"),
  });
  yield* turn(
    "lead",
    2,
    10,
    "Swap the heading font",
    "Headings use Fraunces. Ask me@example.com.",
    { ...(yield* checkpoint(2, "src/fonts.css")), output: output("Fraunces") },
  );
  const work = { runId: RunId.make("lead:2") };
  yield* write(
    turnItemUpdatedEvent(
      id(),
      makeDynamicToolItem(thread("lead"), TurnItemId.make("lead:tool"), at(10), {
        ...work,
        ordinal: 22,
        toolName: "mcp__t3-code__knowledge_read",
        output: { content: "SECRET memory" },
      }),
    ),
    turnItemUpdatedEvent(
      id(),
      makeTurnItem(thread("lead"), TurnItemId.make("lead:reasoning"), at(10), {
        ...work,
        type: "reasoning",
        ordinal: 23,
        text: "SECRET thoughts",
        streaming: false,
      }),
    ),
  );
  yield* turn("lead", 3, 20, "Continue", "Early answer, finished", {
    restartContinuationOfRunId: RunId.make("lead:1"),
    output: output("Early result"),
  });
  yield* turn(
    "lead",
    4,
    30,
    "SECRET worker report",
    "Workers are done.",
    {},
    { createdBy: "system" },
  );
});

it.effect("a role finds and reads a teammate's shared chat, and nothing behind it", () =>
  Effect.gen(function* () {
    yield* seed;
    const listed = yield* call("role_list", {});
    const chats = Object.fromEntries(listed.value.roles.map(({ id, chat }) => [id, chat]));
    expect(chats).toEqual({
      designer: undefined,
      lead: {
        threadId: thread("lead"),
        status: "completed",
        branch: "feat/fonts",
        worktreePath: "/work/app-fonts",
        changedFiles: [
          { path: "src/early.ts", added: 14, removed: 3 },
          { path: "src/fonts.css", added: 14, removed: 3 },
        ],
      },
      quiet: undefined,
      artist: {
        threadId: thread("artist"),
        status: "running",
        branch: null,
        worktreePath: null,
        changedFiles: [],
      },
    });
    expect(listed.value.note).toContain("t3_thread_read");
    expect(listed.text).not.toMatch(PRIVATE);

    for (const teamReadsOnly of [false, true]) {
      const read = yield* call(
        "t3_thread_read",
        { threadId: thread("lead"), view: "activity", runLimit: 10 },
        { teamReadsOnly },
      );
      expect(read.failed, read.text).toBe(false);
      expect(texts(read)).toEqual([
        "Early question",
        "Early answer",
        "Swap the heading font",
        "Headings use Fraunces. Ask [removed].",
        "Continue",
        "Early answer, finished",
        "Workers are done.",
      ]);
      expect(read.value.note).toContain("messages");
      expect(read.text).not.toMatch(PRIVATE);
      for (const itemId of ["lead:tool", "lead:reasoning", "lead:4:ask"]) {
        const item = yield* call(
          "t3_thread_read",
          { threadId: thread("lead"), itemId },
          { teamReadsOnly },
        );
        expect(item.failed, itemId).toBe(true);
        expect(item.text).not.toMatch(PRIVATE);
      }
      const first = yield* call(
        "t3_thread_read",
        { threadId: thread("lead"), afterPosition: -1, limit: 3 },
        { teamReadsOnly },
      );
      const rest = yield* call(
        "t3_thread_read",
        { threadId: thread("lead"), afterPosition: first.value.nextPosition },
        { teamReadsOnly },
      );
      expect([...texts(first), ...texts(rest)]).toEqual(texts(read));
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a chat that was private stays so before its team shared it", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE cq_role_threads SET shared_from = ${DateTime.formatIso(at(5))}
      WHERE thread_id = ${thread("lead")}
    `;
    const read = yield* call("t3_thread_read", { threadId: thread("lead"), runLimit: 10 });
    expect(texts(read)).toEqual(["Swap the heading font", "Headings use Fraunces. Ask [removed]."]);
    expect(read.value.recentRuns.map(({ runId }) => runId)).toEqual(["lead:2"]);
    expect(read.text).not.toContain("Early");
    const listed = yield* call("role_list", {});
    expect(listed.text).toContain("src/fonts.css");
    expect(listed.text).not.toContain("src/early.ts");
    const found = yield* call("t3_thread_search", { query: "Early answer" });
    expect(found.text).not.toContain("Early answer");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses private, earlier, archived and other-project role chats", () =>
  Effect.gen(function* () {
    yield* seed;
    for (const teamReadsOnly of [false, true]) {
      for (const name of [
        "lead-earlier",
        "lead-room",
        "lead-worker",
        "retired",
        "quiet",
        "stranger",
      ]) {
        const read = yield* call("t3_thread_read", { threadId: thread(name) }, { teamReadsOnly });
        expect(read.failed, name).toBe(true);
        expect(read.text, name).toContain("active teammates in this project");
        expect(read.text, name).not.toMatch(PRIVATE);
      }
    }
    const found = yield* call("t3_thread_search", { query: "SECRET answer" });
    expect(found.failed).toBe(false);
    expect(found.text).not.toMatch(/SECRET answer/);
    // Ordinary threads keep their access, and only a limited session loses it.
    const plain = { threadId: thread("plain") };
    expect((yield* call("t3_thread_read", plain)).failed).toBe(false);
    expect((yield* call("t3_thread_read", plain, { teamReadsOnly: true })).failed).toBe(true);
    expect(
      (yield* call(
        "t3_thread_read",
        { ...plain, environmentId: "environment-linked" },
        { teamReadsOnly: true },
      )).text,
    ).toContain("active teammates in this project");
    const outside = yield* call("t3_thread_read", { threadId: thread("quiet") }, { from: "plain" });
    expect(outside.failed).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

// Even a caller allowed to edit every ordinary chat must leave another role's chats alone.
const seedForWrites = Effect.gen(function* () {
  yield* seed;
  const store = yield* RoleStore;
  const designer = yield* store.forThread({ projectId, threadId: thread("designer") });
  yield* store.save({
    projectId,
    role: { ...draft("designer", "SECRET standing instructions"), permissionMode: "full-access" },
    expectedRevision: designer!.revision,
  });
});

it.effect("a role changes no other role's threads, and still runs its own", () =>
  Effect.gen(function* () {
    yield* seedForWrites;
    const threads = yield* ThreadManagementService;
    const state = Effect.forEach(["lead", "lead-worker"], (name) =>
      Effect.all([threads.getThreadShell(thread(name)), threads.getMessageCount(thread(name))]),
    );
    const before = yield* state;
    for (const target of ["lead", "lead-worker", "lead-earlier", "quiet", "stranger"]) {
      const threadId = thread(target);
      for (const [name, args] of [
        ["t3_thread_send", { threadId, message: "Stop that." }],
        [
          "t3_thread_send_attachments",
          {
            threadId,
            attachments: [
              { type: "file", id: "upload", name: "a.txt", mimeType: "text/plain", sizeBytes: 1 },
            ],
          },
        ],
        ["t3_thread_interrupt", { threadId }],
        ["t3_queue", { action: "list", threadId }],
        ["t3_queue", { action: "read", threadId, queuedRunId: "lead:1" }],
        ["t3_queue", { action: "edit", threadId, queuedRunId: "lead:1", text: "Changed" }],
        ["t3_queue", { action: "cancel", threadId, queuedRunId: "lead:1" }],
        ["t3_pending_request", { action: "list", threadId }],
        ["t3_pending_request", { action: "read", threadId, requestId: "ask" }],
        ["t3_pending_request", { action: "respond", threadId, requestId: "ask", answers: {} }],
        ["t3_thread_transfer", { action: "fork", threadId }],
        ["t3_thread_transfer", { action: "merge_back", targetThreadId: threadId }],
        ["t3_thread_organize", { action: "archive", threadId }],
      ] as const) {
        const refused = yield* call(name, args);
        expect(refused.failed, `${name} ${target}`).toBe(true);
        expect(refused.text, `${name} ${target}`).toContain("belongs to another role");
        expect(refused.text, `${name} ${target}`).not.toMatch(PRIVATE);
      }
    }
    expect(yield* state).toEqual(before);

    // A role manages what it delegated, its worker reaches it, and other threads work as before.
    for (const [from, target] of [
      ["designer", "designer-worker"],
      ["designer-worker", "designer"],
      ["designer", "plain"],
      ["plain", "lead"],
    ] as const) {
      const threadId = thread(target);
      const listed = yield* call("t3_queue", { action: "list", threadId }, { from });
      expect(listed.failed, `${from} to ${target}: ${listed.text}`).toBe(false);
      const pinned = yield* call("t3_thread_organize", { action: "pin", threadId }, { from });
      expect(pinned.failed, `${from} to ${target}: ${pinned.text}`).toBe(false);
    }
    // A worker acts for its role, so it is held to the same boundary.
    const sent = yield* call(
      "t3_thread_send",
      { threadId: thread("lead"), message: "Stop that." },
      { from: "designer-worker" },
    );
    expect(sent.text).toContain("belongs to another role");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a wait shows a teammate's status, and a result only from a shared run", () =>
  Effect.gen(function* () {
    yield* seed;
    const wait = (name: string, run: number, from = "designer") =>
      call("t3_thread_wait", { threadId: thread(name), runId: `${name}:${run}` }, { from });
    // A wait follows a restart, so the lead's third run answers for its first.
    expect((yield* wait("lead", 1)).value).toMatchObject({
      runId: "lead:3",
      status: "completed",
      output: "Early result",
    });

    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE cq_role_threads SET shared_from = ${DateTime.formatIso(at(5))}
      WHERE thread_id = ${thread("lead")}
    `;
    expect((yield* wait("lead", 2)).value).toMatchObject({ runId: "lead:2", output: "Fraunces" });
    for (const [name, answers] of [
      // The restart ran after the chat was shared, but it still answers a private question.
      ["lead", 3],
      ["lead-earlier", 1],
      ["lead-room", 1],
      ["lead-worker", 1],
      ["retired", 1],
      ["quiet", 1],
      ["stranger", 1],
    ] as const) {
      const waited = yield* wait(name, 1);
      expect(waited.value, name).toMatchObject({
        runId: `${name}:${answers}`,
        status: "completed",
      });
      expect(waited.value, name).not.toHaveProperty("output");
      expect(waited.text, name).not.toMatch(/SECRET|Early/);
    }
    // A thread without a role waits on any other as it did.
    expect((yield* wait("lead", 1, "plain")).value).toMatchObject({
      runId: "lead:3",
      output: "Early result",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a role leaves schedules that post to another role's thread to the user", () =>
  Effect.gen(function* () {
    yield* seedForWrites;
    yield* seedProject(projectId);
    const scheduler = yield* ScheduledTaskService;
    /** What the user saves in Settings. */
    const save = (title: string, target: string | null, taskId?: ScheduledTaskId) =>
      scheduler
        .upsert({
          ...(taskId === undefined ? {} : { id: taskId }),
          title,
          prompt: "Check the fonts",
          enabled: true,
          schedule: { type: "interval", everyMs: 3_600_000 },
          projectId,
          threadId: target === null ? null : thread(target),
          workspaceStrategy: { type: "root" },
          modelSelection: makeThread(thread("designer"), at(0)).modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        })
        .pipe(Effect.map(({ task }) => task.id));
    const teammates = yield* save("Lead check", "lead");
    const own = yield* save("Designer check", "designer");
    const unbound = yield* save("New thread check", null);

    // The user can point a task an agent made at another role. Repeating the call is then an edit.
    const request = {
      prompt: "Look again",
      schedule: { type: "interval", everyMs: 3_600_000 },
      clientRequestId: "look-again",
    };
    expect((yield* call("schedule_task", request)).failed).toBe(false);
    const created = (yield* scheduler.list()).tasks.find((task) => task.prompt === "Look again")!;
    yield* save("Moved to lead", "lead", created.id);

    const before = yield* scheduler.list();
    for (const [name, args] of [
      ["schedule_task", { scheduledTaskId: teammates, prompt: "Stop that." }],
      ["schedule_task", { scheduledTaskId: teammates, enabled: false }],
      ["schedule_task", { scheduledTaskId: teammates, bindToCurrentThread: true }],
      ["schedule_task", request],
      ["delete_scheduled_task", { scheduledTaskId: teammates }],
      ["run_scheduled_task_now", { taskId: teammates }],
    ] as const) {
      for (const from of ["designer", "designer-worker"]) {
        // The worker never made this request, so for it the key would create a task of its own.
        if (args === request && from === "designer-worker") continue;
        const refused = yield* call(name, args, { from });
        expect(refused.failed, name).toBe(true);
        expect(refused.text, name).toContain("belongs to another role");
      }
    }
    expect(yield* scheduler.list()).toEqual(before);

    for (const [from, scheduledTaskId] of [
      ["designer", own],
      ["designer", unbound],
      ["plain", teammates],
    ] as const) {
      const edited = yield* call("schedule_task", { scheduledTaskId, title: "Renamed" }, { from });
      expect(edited.failed, edited.text).toBe(false);
    }
    expect((yield* call("delete_scheduled_task", { scheduledTaskId: own })).failed).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a role reads what a teammate's schedule says only where its chat is shared", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* seedProject(projectId);
    const scheduler = yield* ScheduledTaskService;
    const sql = yield* SqlClient.SqlClient;
    const save = (target: string | null) =>
      scheduler
        .upsert({
          title: `SECRET for ${target}`,
          prompt: `SECRET for ${target}\nCheck it`,
          enabled: true,
          schedule: { type: "interval", everyMs: 3_600_000 },
          projectId,
          threadId: target === null ? null : thread(target),
          workspaceStrategy: { type: "root" },
          modelSelection: makeThread(thread("designer"), at(0)).modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        })
        .pipe(Effect.map(({ task }) => task));
    const lead = yield* save("lead");
    const hidden = [yield* save("lead-earlier"), yield* save("lead-worker")];
    const own = [yield* save("designer"), yield* save("designer-worker"), yield* save(null)];
    const read = (scheduledTaskId: ScheduledTaskId, from = "designer") =>
      call("list_scheduled_tasks", { scheduledTaskId }, { from });

    expect((yield* read(lead.id)).text).toContain("SECRET for lead");
    for (const { id } of own) expect((yield* read(id)).text).toContain("Check it");

    // The chat is shared from a moment after the task was saved.
    const later = DateTime.add(DateTime.makeUnsafe(lead.createdAt), { minutes: 1 });
    yield* sql`
      UPDATE cq_role_threads SET shared_from = ${DateTime.formatIso(later)}
      WHERE thread_id = ${thread("lead")}
    `;
    for (const task of [lead, ...hidden]) {
      for (const from of ["designer", "designer-worker"]) {
        const shown = yield* read(task.id, from);
        expect(shown.failed, shown.text).toBe(false);
        expect(shown.text).not.toMatch(PRIVATE);
        expect(shown.value).toMatchObject({
          tasks: [{ scheduledTaskId: task.id, boundThreadId: task.threadId, enabled: true }],
        });
      }
      expect((yield* read(task.id, "plain")).text).toContain("Check it");
    }
    const all = yield* call("list_scheduled_tasks", {});
    for (const { threadId } of hidden) expect(all.text).toContain(threadId);
    expect(all.text).not.toMatch(/SECRET for lead/);
    expect(all.text).toContain("SECRET for designer-worker");

    // Saved the moment the chat was shared, it is the team's to read.
    yield* sql`
      UPDATE cq_role_threads SET shared_from = ${lead.createdAt}
      WHERE thread_id = ${thread("lead")}
    `;
    expect((yield* read(lead.id)).text).toContain("SECRET for lead");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("the MCP endpoint limits read-only and Design role sessions to their team", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const base = yield* Layer.build(
        McpSessionRegistry.layer.pipe(
          Layer.provideMerge(layerBase),
          Layer.provide(NodeCrypto.layer),
        ),
      );
      yield* seed.pipe(Effect.provide(base));
      // `layerToolSearch` holds the session allow list, so the endpoint always mounts both.
      const server = McpHttpServer.layerMcpTransport(
        Layer.merge(layerTools, McpHttpServer.layerToolSearch),
      ).pipe(Layer.provide(Layer.succeedContext(base)));
      yield* HttpRouter.serve(server, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const registry = Context.get(base, McpSessionRegistry.McpSessionRegistry);
      const http = yield* HttpClient.HttpClient;
      const session = Effect.fnUntraced(function* (
        name: string,
        extraHeaders: Record<string, string> = {},
      ) {
        const issued = yield* registry.issue({
          threadId: thread(name),
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["orchestration"]),
        });
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: issued.config.authorizationHeader,
          ...extraHeaders,
        };
        const post = (body: object, more: Record<string, string> = {}) =>
          http.post("/mcp", {
            headers: { ...headers, ...more },
            body: HttpBody.text(JSON.stringify({ jsonrpc: "2.0", ...body }), "application/json"),
          });
        const opened = yield* post({
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "probe", version: "1.0.0" },
          },
        });
        const rpc = (method: string, params: object) =>
          post(
            { id: 2, method, params },
            {
              "mcp-session-id": opened.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
          ).pipe(Effect.flatMap((response) => response.text));
        return {
          listed: rpc("tools/list", {}).pipe(
            Effect.map((text) =>
              [...text.matchAll(/"name":"([a-z0-9_]+)"/g)].map(([, tool]) => tool).toSorted(),
            ),
          ),
          read: (target: string) =>
            rpc("tools/call", { name: "t3_thread_read", arguments: { threadId: thread(target) } }),
          call: (name: string, args: object) => rpc("tools/call", { name, arguments: args }),
          promote: registry.setTicketAccess(issued.config.providerSessionId, "tickets"),
        };
      });

      const offered = ["role_list", "role_propose_handoff", "t3_thread_read"];
      for (const headers of [{}, { "t3-role-tools": "1" }]) {
        const reader = yield* session("designer", headers);
        expect(yield* reader.listed).toEqual(offered);
        expect(yield* reader.read("lead")).toContain("Headings use Fraunces");
        for (const target of ["plain", "quiet", "stranger"]) {
          expect(yield* reader.read(target), target).toContain("active teammates in this project");
        }
        const sent = yield* reader.call("t3_thread_send", {
          threadId: thread("lead"),
          message: "Stop that.",
        });
        expect(sent).toContain("not found");
        // Turning the live credential into a Swarm's changes its ticket access and nothing else.
        expect(yield* reader.promote).toContain("tickets");
        expect(yield* reader.listed).toEqual(offered);
        expect(yield* reader.read("plain")).toContain("active teammates in this project");
      }
      // A role that may write is limited while it designs, whatever its provider sends.
      const artist = yield* session("artist");
      expect(yield* artist.read("lead")).toContain("Headings use Fraunces");
      expect(yield* artist.read("plain")).toContain("active teammates in this project");
      // A Claude Design turn approves the tool by name, so the header alone has to hold the limit.
      const outsider = yield* session("plain", { "t3-team-reads": "1" });
      expect(yield* outsider.read("lead")).toContain("active teammates in this project");
      yield* outsider.promote;
      expect(yield* outsider.read("lead")).toContain("active teammates in this project");
      expect(yield* (yield* session("plain")).read("lead")).toContain("Headings use Fraunces");
      // A session kept from when the thread had its role loses the tool with the role.
      const former = yield* session("plain", { "t3-role-tools": "1" });
      expect(yield* former.listed).toEqual([]);
      expect(yield* former.read("lead")).not.toContain("Headings use Fraunces");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
