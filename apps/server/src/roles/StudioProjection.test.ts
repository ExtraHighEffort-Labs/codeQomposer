import { expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  type DesignState,
  EventId,
  GuestMessageId,
  MessageId,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  type RoleBinding,
  type RoleHandoff,
  type RoleTeam,
  RunId,
  ScheduledTaskId,
  type StudioRoomState,
  ThreadId,
  type TicketState,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { draft } from "../../testkit/RoleFixtures.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementThreadNotFoundError } from "../orchestration-v2/ThreadManagementService.ts";
import { makeStudioProjection } from "./StudioProjection.ts";
import { studioTurnContext } from "./StudioContext.ts";

const projectId = ProjectId.make("project");
const lead = ThreadId.make("studio-lead");
const designer = ThreadId.make("studio-designer");
const privateLead = ThreadId.make("private-lead");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, minute));
const iso = (minute: number) => DateTime.formatIso(at(minute));

const binding = (roleId: string, threadId: ThreadId, studio = true): RoleBinding => ({
  roleId,
  threadId,
  ...(studio && { studio: true }),
});
const role = (slug: string, name: string) => ({
  ...draft(slug),
  name,
  id: slug,
  projectId,
  rolePath: `cq-internal/roles/${slug}.md`,
  revision: 1,
  primaryThreadId: null,
  archived: false,
  unread: 0,
});

const suggestion: RoleHandoff = {
  id: "suggested",
  projectId,
  threadId: lead,
  sourceRoleId: "lead",
  targetRoleId: "designer",
  summary: "Draw the empty state.",
  origin: "agent",
  status: "pending",
  targetThreadId: null,
  createdAt: iso(2),
  read: false,
};

const setup = Effect.fn("test.setup")(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const team = yield* SubscriptionRef.make<RoleTeam>({
    projectId,
    roles: [role("lead", "Lead Dev"), role("designer", "UI Designer")],
    bindings: [
      binding("lead", lead),
      binding("designer", designer),
      binding("lead", privateLead, false),
    ],
    handoffs: [],
  });
  const pending: RoleHandoff[] = [];
  const snapshots: DesignState["snapshots"][number][] = [];
  const reads: string[] = [];
  let board: TicketState | null = null;
  let next = 0;
  const write = (...events: OrchestrationV2DomainEvent[]) => sink.write({ events });
  const id = () => `event:${next++}`;

  for (const threadId of [lead, designer, privateLead]) {
    yield* write(threadCreatedEvent(id(), makeThread(threadId, at(0), { projectId })));
  }

  const studio = makeStudioProjection({
    store: {
      team: ({ threadId }) =>
        SubscriptionRef.get(team).pipe(
          Effect.map((current) => ({
            ...current,
            handoffs: pending.filter((handoff) => handoff.threadId === threadId),
          })),
        ),
      changes: () => SubscriptionRef.changes(team),
      handoffForDecision: ({ handoffId }) =>
        Effect.succeed({ ...suggestion, id: handoffId, receiptSpecVersion: 4 }),
    },
    threads: {
      getProjectThreadRecords: (input, fields, filter) => {
        reads.push(input.threadId);
        return projections.getThreadRecords(input.threadId, fields, filter).pipe(
          Effect.orDie,
          Effect.filterOrFail(
            ({ thread }) => thread.projectId === input.projectId && thread.deletedAt === null,
            () => new ThreadManagementThreadNotFoundError(input),
          ),
        );
      },
      getShellSnapshot: (options) => projections.getShellSnapshot(options).pipe(Effect.orDie),
      streamDomainEventsFrom: (afterSequence) =>
        sink.stream({ afterSequence }).pipe(
          Stream.map(({ event }) => event),
          Stream.orDie,
        ),
    },
    tickets: { read: () => Effect.sync(() => board) },
    designs: {
      snapshotIndex: (threadId) =>
        Effect.succeed(
          threadId === designer && snapshots.length > 0
            ? { ids: new Set(snapshots.map((snapshot) => snapshot.id)), referenceSnapshotId: null }
            : null,
        ),
      state: (threadId) =>
        Effect.succeed({
          threadId,
          revision: 1,
          files: [],
          snapshots,
          referenceSnapshotId: null,
          tokens: [],
          findings: [],
          canUndo: false,
          canRedo: false,
        } as unknown as DesignState),
    },
  });

  return {
    studio,
    team,
    pending,
    snapshots,
    reads,
    write,
    id,
    setBoard: (value: TicketState) => {
      board = value;
    },
    run: (
      threadId: ThreadId,
      ordinal: number,
      minute: number,
      overrides: Partial<OrchestrationV2Run> = {},
    ) =>
      write(
        runEvent(
          id(),
          "run.created",
          makeRun(threadId, RunId.make(`${threadId}:${ordinal}`), at(minute), {
            ordinal,
            userMessageId: MessageId.make(`${threadId}:${ordinal}:ask`),
            ...overrides,
          }),
        ),
      ),
    say: (
      threadId: ThreadId,
      ordinal: number,
      minute: number,
      name: string,
      overrides: Partial<OrchestrationV2ConversationMessage> = {},
    ) =>
      write(
        messageUpdatedEvent(
          id(),
          makeMessage(
            threadId,
            MessageId.make(overrides.role === "user" ? `${threadId}:${ordinal}:ask` : name),
            at(minute),
            {
              runId: RunId.make(`${threadId}:${ordinal}`),
              text: name,
              ...overrides,
            },
          ),
        ),
      ),
  };
});

const layer = () => makePersistenceLayers().layerAll;
const person = { role: "user" } as const;

it.effect("only finished room conversations inform the next speaker", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const store = { team: () => SubscriptionRef.get(room.team) };
    yield* room.run(lead, 1, 1);
    yield* room.say(lead, 1, 1, "Choose a layout", person);
    yield* room.say(lead, 1, 2, "Considering wide");
    yield* room.say(lead, 1, 3, "Use compact");
    yield* room.run(lead, 2, 4, { status: "rolled_back" });
    yield* room.say(lead, 2, 4, "Reverted request", person);
    yield* room.say(lead, 2, 5, "Reverted answer");
    yield* room.run(lead, 3, 6);
    yield* room.say(lead, 3, 6, "External sender", {
      ...person,
      createdBy: "agent",
      senderThreadId: privateLead,
    });
    yield* room.say(lead, 3, 7, "External answer");
    const context = yield* studioTurnContext(
      store,
      projections,
      role("designer", "UI Designer"),
      makeMessage(designer, MessageId.make("next"), at(8), person),
    );
    expect(context).toContain("Choose a layout");
    expect(context).toContain("Use compact");
    expect(context).not.toMatch(/Reverted|External|Considering wide/);
  }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect("shows only the team room's chats, in one timeline without what agents were told", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.run(lead, 1, 1);
    yield* room.say(lead, 1, 1, "Plan the import", {
      ...person,
      context: {
        version: 1,
        records: [],
        knowledge: {
          include: ["cq-internal/import.md", "cq-internal/roles/lead.memory.md"],
          exclude: [],
        },
      },
    });
    yield* room.say(lead, 1, 2, "Looking at it.");
    yield* room.say(lead, 1, 3, "The import has two steps.");
    yield* room.run(privateLead, 1, 1);
    yield* room.say(privateLead, 1, 1, "A private question", person);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const store = { team: () => SubscriptionRef.get(room.team) };
    const next = makeMessage(designer, MessageId.make("next"), at(4), person);
    const context = yield* studioTurnContext(
      store,
      projections,
      role("designer", "UI Designer"),
      next,
    );
    expect(context).toContain("The import has two steps.");
    expect(context).not.toContain("A private question");
    expect(context).not.toContain("memory.md");
    expect(
      yield* studioTurnContext(store, projections, role("lead", "Lead Dev"), {
        ...next,
        threadId: privateLead,
      }),
    ).toBe("");
    yield* room.run(designer, 1, 4, { status: "failed" });
    yield* room.say(designer, 1, 4, "Handoff from @Lead Dev\n\nBefore you finish: review notes", {
      ...person,
      context: {
        version: 1,
        records: [],
        roleHandoff: {
          handoffId: "sent",
          sourceRoleId: "lead",
          sourceName: "Lead Dev",
          sourceThreadId: lead,
          summary: "Draw the import screen.",
          notes: [{ id: "cq-internal/import.md", title: "Import" }],
          receiptId: "T-1",
        },
      },
    });
    yield* room.write(
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(designer, TurnItemId.make("failure"), at(5), {
          type: "error",
          runId: RunId.make(`${designer}:1`),
          status: "failed",
          failure: { class: "unknown", message: "Overloaded", code: null, retryable: null },
        }),
      ),
    );

    const { posts } = yield* room.studio.read({ projectId });
    expect(posts).toEqual([
      {
        id: `${lead}:1:ask`,
        threadId: lead,
        messageId: `${lead}:1:ask`,
        roleId: "lead",
        roleName: "Lead Dev",
        author: "human",
        text: "Plan the import",
        createdAt: iso(1),
        noteIds: ["cq-internal/import.md"],
        reply: "The import has two steps.",
        status: "completed",
        runId: `${lead}:1`,
      },
      expect.objectContaining({
        roleName: "UI Designer",
        author: "agent",
        text: "Draw the import screen.",
        handoffId: "sent",
        sourceRoleId: "lead",
        noteIds: ["cq-internal/import.md"],
        specVersion: 4,
        status: "failed",
        error: "Overloaded",
      }),
    ]);
    expect(room.reads).not.toContain(privateLead);

    const thread = makeThread(lead, at(0), { projectId, deletedAt: at(6) });
    yield* room.write({ ...threadCreatedEvent(room.id(), thread), type: "thread.deleted" });
    expect((yield* room.studio.read({ projectId })).posts.map(({ threadId }) => threadId)).toEqual([
      designer,
    ]);
  }).pipe(Effect.provide(layer())),
);

it.effect("keeps a post's follow-up runs, files, designs, spec and suggestions together", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const checkpointId = CheckpointId.make("checkpoint");
    yield* room.write({
      id: EventId.make(room.id()),
      type: "checkpoint.captured",
      threadId: lead,
      occurredAt: at(1),
      payload: {
        id: checkpointId,
        threadId: lead,
        scopeId: CheckpointScopeId.make("scope"),
        runId: RunId.make(`${lead}:1`),
        nodeId: NodeId.make("node"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("refs/checkpoint"),
        status: "ready",
        files: [{ path: "src/a.ts", kind: "modified", additions: 3, deletions: 1 }],
        capturedAt: at(1),
      },
    });
    yield* room.run(lead, 1, 1, { checkpointId });
    yield* room.say(lead, 1, 1, "Build it", person);
    yield* room.say(lead, 1, 2, "Started the workers.");
    yield* room.write(
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(lead, TurnItemId.make("spec"), at(2), {
          type: "system_notice",
          runId: RunId.make(`${lead}:1`),
          message: "Published",
          work: {
            kind: "artifact",
            artifactId: "spec",
            version: 1,
            title: "Spec v2",
            body: "The spec",
            format: "markdown",
          },
        }),
      ),
    );
    room.setBoard({ spec: { version: 3, content: "", artifactId: "spec" } } as TicketState);
    yield* room.run(lead, 2, 5);
    yield* room.say(lead, 2, 5, "Worker finished", {
      ...person,
      createdBy: "system",
      delegatedCompletion: {
        parentRunId: RunId.make(`${lead}:1`),
        generation: 1,
        taskIds: [NodeId.make("worker")],
      },
    });
    yield* room.say(lead, 2, 6, "Everything is built.");
    yield* room.run(lead, 3, 7, { status: "queued" });
    yield* room.say(lead, 3, 7, "And the docs", person);
    yield* room.run(designer, 1, 8);
    yield* room.say(designer, 1, 8, "Draw it", person);
    const design = { id: "6b1f0c52-4f55-4b8e-9d43-2f3f1f1f7f10", number: 2 } as const;
    room.snapshots.push(
      { ...design, runId: RunId.make(`${designer}:1`) } as (typeof room.snapshots)[number],
      { ...design, id: "other", number: 1, runId: null } as (typeof room.snapshots)[number],
    );
    room.pending.push(suggestion);
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.map((item) =>
        item.threadId === lead ? { ...item, pendingHandoffs: 1 } : item,
      ),
    }));

    const { posts } = yield* room.studio.read({ projectId });
    expect(posts).toMatchObject([
      {
        text: "Build it",
        reply: "Everything is built.",
        status: "completed",
        runId: `${lead}:2`,
        files: [{ path: "src/a.ts", added: 3, removed: 1 }],
        specVersion: 2,
        suggestions: [{ id: "suggested" }],
      },
      { text: "And the docs", status: "pending" },
      { text: "Draw it", designs: [{ ...design, title: "D2" }] },
    ]);
    expect(posts[1]).not.toHaveProperty("suggestions");
    expect(posts[1]).not.toHaveProperty("reply");
  }).pipe(Effect.provide(layer())),
);

it.effect("follows partial replies and new room chats, and reads nothing while quiet", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.filter(({ threadId }) => threadId !== designer),
    }));
    yield* room.run(lead, 1, 1, { status: "running" });
    yield* room.say(lead, 1, 1, "Explain it", person);
    const states = yield* Queue.unbounded<StudioRoomState>();
    yield* room.studio.changes({ projectId }).pipe(
      Stream.runForEach((state) => Queue.offer(states, state)),
      Effect.forkScoped,
    );
    const latest = Effect.gen(function* () {
      yield* TestClock.adjust("1 second");
      return yield* Queue.take(states);
    });
    expect((yield* Queue.take(states)).posts).toMatchObject([{ status: "working" }]);

    const answer = MessageId.make("answer");
    yield* room.say(lead, 1, 2, answer, { text: "It sta", streaming: true });
    expect((yield* latest).posts).toMatchObject([{ reply: "It sta", status: "working" }]);
    yield* room.say(lead, 1, 2, answer, { text: "It starts here.", streaming: false });
    expect((yield* latest).posts).toMatchObject([{ reply: "It starts here." }]);

    const reads = room.reads.length;
    yield* room.run(privateLead, 1, 3);
    yield* room.say(privateLead, 1, 3, "Private", person);
    yield* TestClock.adjust("1 hour");
    expect(room.reads).toHaveLength(reads);
    expect(yield* Queue.size(states)).toBe(0);

    yield* room.run(designer, 1, 4);
    yield* room.say(designer, 1, 4, "Draw it", person);
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: [...team.bindings, binding("designer", designer)],
    }));
    expect((yield* latest).posts.map(({ text }) => text)).toEqual(["Explain it", "Draw it"]);
  }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect("credits each post to its writer and leaves out what was not said to the room", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const context = { version: 1, records: [] } as const;
    const handoffOf = (handoffId: string, origin?: "human" | "agent") => ({
      ...context,
      roleHandoff: {
        handoffId,
        ...(origin && { origin }),
        sourceRoleId: "designer",
        sourceName: "UI Designer",
        sourceThreadId: designer,
        summary: handoffId,
        notes: [],
      },
    });
    const asks: Array<Partial<OrchestrationV2ConversationMessage>> = [
      { text: "Mine" },
      { context: handoffOf("Build D2", "human") },
      { context: handoffOf("Agent handoff", "agent") },
      { context: handoffOf("Older handoff") },
      { text: "From a teammate", createdBy: "agent", senderThreadId: designer },
      { text: "From a private chat", createdBy: "agent", senderThreadId: privateLead },
      { text: "Stranger", createdBy: "agent", senderThreadId: ThreadId.make("elsewhere") },
      { text: "Agent", createdBy: "agent", creationSource: "mcp" },
      {
        context: {
          ...context,
          guest: { guestMessageId: GuestMessageId.make("guest"), name: "Guest", text: "Hi" },
        },
      },
      { text: "Scheduled", scheduledTaskId: ScheduledTaskId.make("task") },
      { text: "Server notice", createdBy: "system", creationSource: "server" },
    ];
    for (const [index, ask] of asks.entries()) {
      const ordinal = index + 1;
      yield* room.run(lead, ordinal, ordinal * 2);
      yield* room.say(lead, ordinal, ordinal * 2, "ask", { ...person, ...ask });
      yield* room.say(lead, ordinal, ordinal * 2 + 1, `answer ${ordinal}`);
    }
    // The first post's worker reports after all of these.
    yield* room.run(lead, 12, 30);
    yield* room.say(lead, 12, 30, "Worker finished", {
      ...person,
      createdBy: "system",
      notification: {
        source: { kind: "delegated_task", taskIds: [] },
        sourceRunId: RunId.make(`${lead}:1`),
        outcome: "completed",
        summary: "Done",
      },
    });
    yield* room.say(lead, 12, 31, "The worker is done.");

    const { posts } = yield* room.studio.read({ projectId });
    expect(
      posts.map(({ text, author, sourceRoleId, reply }) => [text, author, sourceRoleId, reply]),
    ).toEqual([
      ["Mine", "human", undefined, "The worker is done."],
      ["Build D2", "human", "designer", "answer 2"],
      ["Agent handoff", "agent", "designer", "answer 3"],
      ["Older handoff", "agent", "designer", "answer 4"],
      ["From a teammate", "agent", "designer", "answer 5"],
    ]);
  }).pipe(Effect.provide(layer())),
);

it.effect("lists a pending handoff whose post is not in the room", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    for (let ordinal = 1; ordinal <= 81; ordinal++) {
      yield* room.run(lead, ordinal, ordinal);
      yield* room.say(lead, ordinal, ordinal, `Post ${ordinal}`, person);
    }
    yield* room.run(designer, 1, 90);
    yield* room.say(designer, 1, 90, "Scheduled", {
      ...person,
      scheduledTaskId: ScheduledTaskId.make("task"),
    });
    const drafted = (id: string, threadId: ThreadId, minute: number) => ({
      ...suggestion,
      id,
      threadId,
      createdAt: iso(minute),
    });
    room.pending.push(
      drafted("pushed out", lead, 1),
      drafted("before any run", lead, 0),
      drafted("shown", lead, 81),
      drafted("hidden post", designer, 91),
    );
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.map((item) => ({ ...item, pendingHandoffs: 1 })),
    }));

    const { posts, pendingHandoffs } = yield* room.studio.read({ projectId });
    expect(posts).toHaveLength(80);
    expect(posts.at(-1)).toMatchObject({ text: "Post 81", suggestions: [{ id: "shown" }] });
    expect(pendingHandoffs?.map(({ id }) => id)).toEqual([
      "pushed out",
      "before any run",
      "hidden post",
    ]);
  }).pipe(Effect.provide(layer())),
);
