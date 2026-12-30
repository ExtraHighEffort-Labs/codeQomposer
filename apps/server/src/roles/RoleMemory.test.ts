import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_KNOWLEDGE_PROJECT,
  EnvironmentId,
  EventId,
  GuestMessageId,
  type KnowledgeProject,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  ProjectId,
  type ProjectRole,
  ProviderInstanceId,
  type RoleHandoff,
  RunId,
  TextGenerationError,
  ThreadId,
} from "@t3tools/contracts";
import { fromRunner } from "@t3tools/provider-core/server/textGenerationOperations";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { seedProject } from "../../testkit/projectFixtures.ts";
import { draft } from "../../testkit/RoleFixtures.ts";
import * as Config from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { internalDirectory } from "../knowledge/KnowledgeScope.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Settings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as RoleFiles from "./RoleFiles.ts";
import * as RoleMemory from "./RoleMemory.ts";
import * as RoleStore from "./RoleStore.ts";

const projectId = ProjectId.make("project-a");
const otherProject = ProjectId.make("project-b");
const threadId = ThreadId.make("reviewer-chat");
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "small" };
const reviewer = { projectId, roleId: "reviewer" };

type Generate = NonNullable<TextGeneration.TextGeneration["Service"]["generateRoleMemory"]>;
type Asked = Parameters<Generate>[0];
type Answer = Effect.Success<ReturnType<Generate>>;
const answer = (decision: string): Answer => ({ decisions: [decision], active: [], gotchas: [] });
const automatic = (...lines: string[]) =>
  ["<!-- cq:auto-memory -->", ...lines, "<!-- /cq:auto-memory -->", ""].join("\n");
const handoff: RoleHandoff = {
  id: "handoff-1",
  projectId,
  threadId,
  sourceRoleId: "reviewer",
  targetRoleId: "builder",
  summary: "Review the delivery window.",
  origin: "human",
  status: "sent",
  targetThreadId: ThreadId.make("builder-chat"),
  createdAt: "2026-01-01T00:00:00.000Z",
  read: false,
};

/** The service over real files and stores. Only the model is replaced. */
const setup = Effect.fn("RoleMemoryTest.setup")(function* (
  generate: (input: Asked) => Effect.Effect<Answer, TextGenerationError>,
) {
  const asked: Asked[] = [];
  const model = {
    ...fromRunner("Test", () => Effect.never),
    generateRoleMemory: (input: Asked) =>
      Effect.suspend(() => {
        asked.push(input);
        return generate(input);
      }),
  };
  const context = yield* Layer.build(
    RoleMemory.layer.pipe(
      Layer.provideMerge(RoleStore.layer),
      Layer.provideMerge(RoleFiles.layer),
      Layer.provideMerge(KnowledgeIndex.layer),
      Layer.provide(Layer.succeed(TextGeneration.TextGeneration, model)),
      Layer.provideMerge(ProjectStore.layer),
      Layer.provideMerge(OrchestrationEventStore.layer),
      Layer.provideMerge(
        Settings.layerTest({ textGenerationModelSelection: selection, features: { roles: true } }),
      ),
      Layer.provideMerge(Config.layerTest(".", { prefix: "cq-role-memory-" })),
      Layer.provideMerge(makePersistenceLayers().layerAll),
      Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
  return yield* Effect.gen(function* () {
    const store = yield* RoleStore.RoleStore;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const settings = yield* Settings.ServerSettingsService;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const path = yield* Path.Path;
    const { stateDir } = yield* Config.ServerConfig;
    let turns = 0;
    const say = Effect.fnUntraced(function* (
      text: string,
      options: {
        readonly in?: ThreadId;
        readonly status?: OrchestrationV2Run["status"];
        readonly context?: OrchestrationV2ConversationMessage["context"];
      } = {},
    ) {
      const chat = options.in ?? threadId;
      const ordinal = ++turns;
      const at = DateTime.makeUnsafe(ordinal * 1_000);
      const run = makeRun(chat, RunId.make(`run-${ordinal}`), at, {
        ordinal,
        ...(options.status ? { status: options.status } : {}),
      });
      yield* projections.apply(runEvent(`run-${ordinal}`, "run.created", run));
      yield* projections.apply(
        messageUpdatedEvent(
          `message-${ordinal}`,
          makeMessage(chat, run.userMessageId, at, {
            role: "user",
            runId: run.id,
            text,
            ...(options.context ? { context: options.context } : {}),
          }),
        ),
      );
    });
    const addRole = Effect.fnUntraced(function* (slug: string, project = projectId) {
      const chat = ThreadId.make(project === projectId ? `${slug}-chat` : `${slug}-other-chat`);
      yield* seedProject(project);
      yield* projections.apply(
        threadCreatedEvent(
          `thread-${chat}`,
          makeThread(chat, DateTime.makeUnsafe(0), { projectId: project, branch: "feat/memory" }),
        ),
      );
      yield* store.save({
        projectId: project,
        role: { ...draft(slug), autoRefreshMemory: true },
        expectedRevision: null,
      });
      yield* store.bind({ projectId: project, threadId: chat, roleId: slug });
      return (yield* store.forThread({ projectId: project, threadId: chat }))!;
    });
    const role: ProjectRole = yield* addRole("reviewer").pipe(Effect.provideContext(context));
    return {
      asked,
      say,
      role,
      sql: yield* SqlClient.SqlClient,
      /** A new service over the same database and notes, as after a server restart. */
      restart: Layer.build(
        RoleMemory.layer.pipe(
          Layer.provide(Layer.succeed(TextGeneration.TextGeneration, model)),
          Layer.provide(Layer.succeedContext(context)),
        ),
      ).pipe(Effect.map(Context.get(RoleMemory.RoleMemory))),
      addRole: (slug: string, project?: ProjectId) =>
        addRole(slug, project).pipe(Effect.provideContext(context)),
      store,
      memory: yield* RoleMemory.RoleMemory,
      fs: yield* FileSystem.FileSystem,
      file: path.join(
        yield* Effect.promise(() => internalDirectory(stateDir, projectId)),
        "roles",
        "reviewer.memory.md",
      ),
      pass: { role, threadId, trigger: "compaction" as const },
      setTeam: (roles: boolean) => settings.updateSettings({ features: { roles } }),
      moveChat: projections.apply(
        threadCreatedEvent(
          "thread-moved",
          makeThread(threadId, DateTime.makeUnsafe(0), {
            projectId,
            handoff: {
              state: "pending",
              handoffId: "move-1",
              environmentId: EnvironmentId.make("other-machine"),
              label: "Other machine",
            },
          }),
        ),
      ),
      deleteProject: projects.apply({
        sequence: 1,
        eventId: EventId.make("project-deleted"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-01-02T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.deleted",
        payload: { projectId, deletedAt: "2026-01-02T00:00:00.000Z" },
      }),
      configure: (knowledge: Partial<KnowledgeProject>, project = projectId) =>
        settings.updateSettingsFrom((current) => ({
          projectSettingsBase: current.projectSettingsOverrides,
          projectSettingsOverrides: {
            ...current.projectSettingsOverrides,
            [project]: { knowledge: { ...DEFAULT_KNOWLEDGE_PROJECT, ...knowledge } },
          },
        })),
    };
  }).pipe(Effect.provideContext(context));
});

it.effect("remembers only what a role's own chat settled, once", () =>
  Effect.gen(function* () {
    const { asked, say, addRole, memory, pass, configure } = yield* setup(() =>
      Effect.succeed(answer("Ship on Friday.")),
    );
    yield* configure({ internal: false }, otherProject);
    yield* addRole("lead");
    yield* addRole("reviewer", otherProject);
    yield* say("Dropped by a rewind", { status: "rolled_back" });
    yield* say("We ship on Friday. My key is sk-abcdefghijklmnop.");
    yield* say("From a guest", {
      context: {
        version: 1,
        records: [],
        guest: {
          guestMessageId: GuestMessageId.make("guest"),
          name: "Guest",
          text: "From a guest",
        },
      },
    });
    yield* say("/compact");
    const next = yield* Stream.toPull(memory.changes(reviewer));
    expect((yield* next)[0]).toMatchObject({ content: "", revision: null, automatic: true });

    yield* memory.capture(pass);
    expect((yield* next)[0].content).toContain("- Ship on Friday.");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      modelSelection: selection,
      cwd: `/work/${projectId}`,
      projectId,
    });
    expect(asked[0]!.messages).toEqual([
      { role: "user", text: "We ship on Friday. My key is [removed]." },
    ]);
    for (const other of [
      { projectId, roleId: "lead" },
      { projectId: otherProject, roleId: "reviewer" },
    ]) {
      expect(yield* memory.read(other)).toMatchObject({ content: "", revision: null });
    }

    expect(yield* memory.refresh(pass)).toEqual({ status: "unchanged", source: "model" });
    expect(asked).toHaveLength(1);
    yield* say("Friday still holds.");
    expect(yield* memory.refresh(pass)).toEqual({ status: "unchanged", source: "model" });
    expect(asked[1]!.messages.map(({ text }) => text)).toEqual(["Friday still holds."]);

    // The built-in notes are off there, and its same-named role still has its own file.
    const saved = yield* memory.save({
      projectId: otherProject,
      roleId: "reviewer",
      content: "Other project",
      expectedRevision: null,
    });
    expect(saved.content).toBe("Other project");
    expect((yield* memory.read(reviewer)).content).not.toContain("Other project");
  }).pipe(Effect.scoped),
);

it.effect.each([
  ["fails", Effect.fail(new TextGenerationError({ operation: "generateRoleMemory", detail: "x" }))],
  ["crashes", Effect.die("unexpected")],
  ["never answers", Effect.never],
] as const)("adds only marked lines and the handoff when the model %s", ([, reply]) =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const { say, memory, pass } = yield* setup(() =>
      Queue.offer(started, undefined).pipe(Effect.andThen(reply)),
    );
    yield* say("Maybe use Redis.\n- **Decision:** Use Postgres.\n```\nWarning: from a log\n```");
    yield* say("Gotcha: The build needs Node 26.");
    yield* memory.save({
      ...reviewer,
      content: automatic(
        "## Active work",
        "- Preserve receipts.",
        "- Restore bookmarks.",
        "- Verify light mode.",
        "- Current branch: `feat/old`",
      ),
      expectedRevision: null,
    });
    const refreshing = yield* Effect.forkChild(memory.refresh({ ...pass, handoff }));
    yield* Queue.take(started);
    yield* TestClock.adjust("90 seconds");
    expect(yield* Fiber.join(refreshing)).toEqual({ status: "updated", source: "fallback" });
    const { content, revision } = yield* memory.read(reviewer);
    expect(content.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- Use Postgres.",
      "- Preserve receipts.",
      "- Restore bookmarks.",
      "- Verify light mode.",
      "- Handed off to @builder: Review the delivery window.",
      "- Current branch: `feat/memory`",
      "- The build needs Node 26.",
    ]);

    // The messages are read again later, which must not undo an edit made since.
    const edited = content.replace("- Use Postgres.\n", "");
    yield* memory.save({ ...reviewer, content: edited, expectedRevision: revision });
    const again = yield* Effect.forkChild(memory.refresh(pass));
    yield* Queue.take(started);
    yield* TestClock.adjust("90 seconds");
    yield* Fiber.join(again);
    expect((yield* memory.read(reviewer)).content).not.toContain("Use Postgres");
  }).pipe(Effect.scoped),
);

it.effect("merges with a save made while the model answers, and refuses a stale save", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const { say, memory, pass } = yield* setup(() =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(answer("Ship on Friday.")),
      ),
    );
    yield* say("We ship on Friday.");
    const save = (content: string, expectedRevision: string | null) =>
      memory.save({ ...reviewer, content, expectedRevision });
    const typing = Effect.gen(function* () {
      yield* Deferred.await(started);
      yield* save("Mine\r\n", null);
      yield* Deferred.succeed(release, undefined);
    });
    yield* Effect.all([memory.refresh(pass), typing], { concurrency: 2 });
    const merged = yield* memory.read(reviewer);
    expect(merged.content.startsWith("Mine\r\n\r\n")).toBe(true);
    expect(merged.content).toContain("- Ship on Friday.");

    const error = yield* Effect.flip(save("Stale", null));
    expect(error.message).toContain("changed elsewhere");
    expect(yield* memory.read(reviewer)).toEqual(merged);
    const blank = yield* save("", merged.revision);
    expect(blank).toMatchObject({ content: "", revision: expect.any(String) });
  }).pipe(Effect.scoped),
);

it.effect("asks again about text that changed while the model answered", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const release = yield* Deferred.make<void>();
    const { asked, say, memory, pass } = yield* setup(() =>
      Queue.offer(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as({ decisions: ["Use Redis."], active: ["Fix login."], gotchas: [] }),
      ),
    );
    yield* say("Fix login, then use Redis.");
    const { revision } = yield* memory.save({
      ...reviewer,
      content: automatic("## Decisions", "- Use Redis.", "", "## Active work", "- Fix login."),
      expectedRevision: null,
    });
    const refreshing = yield* Effect.forkChild(memory.refresh(pass));
    yield* Queue.take(started);
    const content = automatic(
      "## Decisions",
      "- Use Postgres.",
      "",
      "## Active work",
      "- Ship it.",
    );
    yield* memory.save({ ...reviewer, content, expectedRevision: revision });
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(refreshing);
    expect(asked.map(({ memory: text }) => text).at(-1)).toBe(content);
    // The answer repeats both lines the user had just removed.
    expect((yield* memory.read(reviewer)).content).not.toMatch(/Redis|Fix login/);
  }).pipe(Effect.scoped),
);

it.effect("keeps an erased item gone after a restart, without storing its text", () =>
  Effect.gen(function* () {
    let decision = "Ship on Friday.";
    const { say, memory, pass, restart, sql } = yield* setup(() =>
      Effect.sync(() => answer(decision)),
    );
    yield* say("We ship on Friday.");
    yield* memory.refresh(pass);
    const { content, revision } = yield* memory.read(reviewer);
    const edited = content.replace("- Ship on Friday.", "- Mine.");
    expect(edited).not.toBe(content);
    yield* memory.save({ ...reviewer, content: edited, expectedRevision: revision });

    const restarted = yield* restart;
    expect(yield* restarted.refresh(pass)).toEqual({ status: "unchanged", source: "model" });
    expect((yield* restarted.read(reviewer)).content).toBe(edited);
    const stored = yield* sql`SELECT * FROM cq_role_memory_seen`;
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toMatch(/friday|mine/i);

    // Without that record new notes are still saved, even if an erased one could return.
    yield* sql`DROP TABLE cq_role_memory_seen`;
    decision = "Use Postgres.";
    yield* say("Use Postgres.");
    expect(yield* (yield* restart).refresh(pass)).toMatchObject({ status: "updated" });
    expect((yield* memory.read(reviewer)).content).toContain("- Use Postgres.");
  }).pipe(Effect.scoped),
);

it.effect("reads older messages later when they did not fit", () =>
  Effect.gen(function* () {
    const { asked, say, memory, pass } = yield* setup(() =>
      Effect.succeed({ decisions: [], active: [], gotchas: [] }),
    );
    const said = Array.from({ length: 14 }, (_, turn) => `Turn ${turn}. ${"word ".repeat(700)}`);
    for (const text of said) yield* say(text);
    for (let turn = 0; turn < 5; turn++) {
      expect(yield* memory.refresh(pass)).toEqual({ status: "unchanged", source: "model" });
    }
    const sent = asked.map(({ messages }) => messages.map(({ text }) => text));
    expect(sent.toReversed().flat()).toEqual(said);
    expect(sent).toHaveLength(3);

    // Emptying the note and asking for a refresh reads everything again.
    const { revision } = yield* memory.save({
      ...reviewer,
      content: "Mine",
      expectedRevision: null,
    });
    yield* memory.refresh(pass);
    yield* memory.save({ ...reviewer, content: "", expectedRevision: revision });
    yield* memory.refresh(pass);
    yield* memory.refresh(pass);
    expect(asked.slice(3).map(({ messages }) => messages.length)).toEqual([6, 6]);
  }).pipe(Effect.scoped),
);

it.effect("says what to do when nothing new fits, and keeps it for the next refresh", () =>
  Effect.gen(function* () {
    const { say, memory, pass } = yield* setup(() => Effect.succeed(answer("Ship on Friday.")));
    yield* say("We ship on Friday.");
    const full = "x".repeat(7_990);
    const { revision } = yield* memory.save({
      ...reviewer,
      content: full,
      expectedRevision: null,
    });
    expect((yield* Effect.flip(memory.refresh(pass))).message).toContain("Shorten it");
    expect((yield* memory.read(reviewer)).content).toBe(full);
    yield* memory.save({ ...reviewer, content: "Short", expectedRevision: revision });
    expect(yield* memory.refresh(pass)).toEqual({ status: "updated", source: "model" });
  }).pipe(Effect.scoped),
);

it.effect.each(["policy", "switch", "archive", "team", "move", "project"] as const)(
  "an automatic pass neither starts nor writes once its %s forbids it",
  (reason) =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<void>();
      const release = yield* Deferred.make<void>();
      const {
        asked,
        say,
        memory,
        pass,
        store,
        role,
        addRole,
        configure,
        setTeam,
        moveChat,
        deleteProject,
        fs,
        file,
      } = yield* setup(({ role: name }) =>
        name === "lead"
          ? Effect.succeed(answer("Lead rule."))
          : Queue.offer(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(answer("Ship on Friday.")),
            ),
      );
      const lead = yield* addRole("lead", reason === "project" ? otherProject : projectId);
      yield* configure({}, projectId);
      yield* say("We ship on Friday.");
      yield* say("A lead rule.", { in: lead.primaryThreadId! });
      yield* memory.capture(pass);
      yield* Queue.take(started);
      if (reason === "policy") yield* configure({ policy: "strict" });
      if (reason === "switch") {
        yield* store.save({
          projectId,
          role: { ...draft("reviewer"), autoRefreshMemory: false },
          expectedRevision: role.revision,
        });
      }
      if (reason === "archive") {
        yield* store.archive({ ...reviewer, archived: true, expectedRevision: role.revision });
      }
      if (reason === "team") yield* setTeam(false);
      if (reason === "move") yield* moveChat;
      if (reason === "project") yield* deleteProject;
      yield* Deferred.succeed(release, undefined);
      yield* memory.capture(pass);
      // One worker runs passes in order, so the lead's result means both of these ended.
      if (reason === "policy" || reason === "team") {
        expect((yield* memory.read(reviewer)).automatic).toBe(reason === "team");
        yield* memory.refresh({ role: lead, threadId: lead.primaryThreadId!, trigger: "manual" });
      } else {
        const next = yield* Stream.toPull(
          memory.changes({ projectId: lead.projectId, roleId: "lead" }),
        );
        yield* next;
        yield* memory.capture({ ...pass, role: lead, threadId: lead.primaryThreadId! });
        expect((yield* next)[0].content).toContain("Lead rule.");
      }
      expect(asked.filter(({ role: name }) => name === "reviewer")).toHaveLength(1);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.scoped),
);

it.effect("runs one more pass for everything asked while one is busy", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const release = yield* Deferred.make<void>();
    let count = 0;
    const { asked, say, memory, pass } = yield* setup(() =>
      Queue.offer(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(Effect.sync(() => answer(`Rule ${++count}.`))),
      ),
    );
    yield* say("First.");
    const next = yield* Stream.toPull(memory.changes(reviewer));
    yield* next;
    yield* memory.capture(pass);
    yield* Queue.take(started);
    yield* say("Second.");
    for (let repeat = 0; repeat < 3; repeat++) yield* memory.capture(pass);
    yield* Deferred.succeed(release, undefined);
    expect((yield* next)[0].content).toContain("Rule 1.");
    expect((yield* next)[0].content).toContain("Rule 2.");
    expect(yield* memory.refresh(pass)).toEqual({ status: "unchanged", source: "model" });
    expect(asked.map(({ messages }) => messages.map(({ text }) => text))).toEqual([
      ["First."],
      ["Second."],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("never replaces an outside edit it cannot fit or read", () =>
  Effect.gen(function* () {
    const { say, memory, pass, fs, file } = yield* setup(() =>
      Effect.succeed(answer("Ship on Friday.")),
    );
    yield* say("We ship on Friday.");
    const long = "x".repeat(8_001);
    yield* fs.writeFileString(file, long);
    const { content, revision } = yield* memory.read(reviewer);
    expect(content).toBe(long);
    expect((yield* Effect.flip(memory.refresh(pass))).message).toContain("8,000");
    expect(yield* fs.readFileString(file)).toBe(long);
    yield* memory.save({ ...reviewer, content: "Short", expectedRevision: revision });

    const damaged = Uint8Array.of(0xff, 0xfe, 0x00);
    yield* fs.writeFile(file, damaged);
    expect((yield* Effect.flip(memory.read(reviewer)))._tag).toBe("RoleError");
    yield* Effect.flip(memory.refresh(pass));
    expect(new Uint8Array(yield* fs.readFile(file))).toEqual(damaged);
  }).pipe(Effect.scoped),
);
