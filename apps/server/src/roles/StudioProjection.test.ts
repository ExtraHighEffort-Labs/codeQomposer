import { expect, it } from "@effect/vitest";
import {
  type ChatAttachment,
  ChatAttachmentId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  type DesignSnapshot,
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
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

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
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { draft } from "../../testkit/RoleFixtures.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import { ThreadManagementThreadNotFoundError } from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeStudioProjection } from "./StudioProjection.ts";
import { makeStudioDelivery } from "./StudioContext.ts";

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
const role = (slug: string, name: string, primaryThreadId: ThreadId) => ({
  ...draft(slug),
  name,
  id: slug,
  projectId,
  rolePath: `cq-internal/roles/${slug}.md`,
  revision: 1,
  primaryThreadId,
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
    roles: [role("lead", "Lead Dev", lead), role("designer", "UI Designer", designer)],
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

  let designOwner = designer;
  const designs = {
    snapshotIndex: (threadId: ThreadId) =>
      Effect.succeed(
        threadId === designOwner && snapshots.length > 0
          ? { ids: new Set(snapshots.map((snapshot) => snapshot.id)), referenceSnapshotId: null }
          : null,
      ),
    state: (threadId: ThreadId) =>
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
  };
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
    designs,
  });

  return {
    studio,
    designs,
    designOwner: (threadId: ThreadId) => {
      designOwner = threadId;
    },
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
const picture = {
  type: "image",
  id: ChatAttachmentId.make("shot"),
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 4,
} satisfies ChatAttachment;
const filesOnly = { text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, attachments: [picture] };

type Room = Effect.Success<ReturnType<typeof setup>>;

/** Messages in the context. The second list holds the starts of those that wait. */
const listIn = (text: string | undefined, index: number) =>
  JSON.parse(text?.split("\n").filter((line) => line.startsWith("["))[index] ?? "[]") as Array<
    Record<string, unknown>
  >;

/** The designer's turns, each told what its teammates said. */
const listen = Effect.fn("test.listen")(function* (room: Room) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const prepare = makeStudioDelivery();
  const runs: Array<Pick<OrchestrationV2Run, "id" | "status">> = [];
  return Effect.fn("test.turn")(function* (
    minute: number,
    options: {
      readonly outcome?: OrchestrationV2Run["status"];
      readonly native?: string;
      readonly compaction?: string;
      readonly promptBytes?: number;
      readonly threadId?: ThreadId;
      readonly roleId?: string;
      readonly projections?: Pick<ProjectionStore.ProjectionStoreV2Shape, "getThreadRecords">;
    } = {},
  ) {
    const { roles } = yield* SubscriptionRef.get(room.team);
    const threadId = options.threadId ?? designer;
    const runId = RunId.make(`turn:${runs.length}`);
    const delivery = yield* prepare({
      store: { team: () => SubscriptionRef.get(room.team) },
      projections: options.projections ?? projections,
      designs: room.designs,
      role: roles.find(({ id }) => id === (options.roleId ?? "designer"))!,
      message: makeMessage(threadId, MessageId.make("next"), at(minute), person),
      runId,
      runs,
      providerThreadId: "provider",
      compaction: options.compaction,
      fresh: false,
      contextWindow: 200_000,
      promptBytes: options.promptBytes ?? 0,
    });
    const native = options.native ?? "native";
    const text = delivery?.context(native);
    delivery?.accepted(native);
    runs.push({ id: runId, status: options.outcome ?? "completed" });
    return {
      text,
      items: listIn(text, 0),
      waiting: listIn(text, 1),
      rollBack: () => {
        runs[runs.length - 1] = { id: runId, status: "rolled_back" };
      },
    };
  });
});

it.effect("tells a role what its team said since its last completed turn, and only that", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const turn = yield* listen(room);
    const heard = (result: Effect.Success<ReturnType<typeof turn>>) =>
      result.items.map(({ text }) => text);
    const ask = Effect.fn(function* (ordinal: number, minute: number) {
      yield* room.run(lead, ordinal, minute, { completedAt: at(minute + 1) });
      yield* room.say(lead, ordinal, minute, `Ask ${ordinal}`, person);
      yield* room.say(lead, ordinal, minute + 1, `Answer ${ordinal}`);
    });
    for (let n = 1; n <= 14; n++) yield* ask(n, n * 2);
    const first = yield* turn(40);
    expect(first.text).toContain("Recap of the team chat so far:");
    expect(heard(first)).toHaveLength(28);
    expect(first.items.slice(0, 2)).toEqual([
      { speaker: "User", to: "Lead Dev", text: "Ask 1" },
      { speaker: "Lead Dev", text: "Answer 1" },
    ]);

    expect((yield* turn(41)).text).toContain("No new team messages.");
    yield* ask(15, 42);
    // A message sent before the answer was finished gets it on the next turn.
    expect(heard(yield* turn(43))).toEqual([]);
    expect(heard(yield* turn(44, { outcome: "failed" }))).toEqual(["Ask 15", "Answer 15"]);
    expect(heard(yield* turn(45, { outcome: "interrupted" }))).toEqual(["Ask 15", "Answer 15"]);
    const retried = yield* turn(45);
    expect(retried.text).toContain("New team messages since your last completed turn:");
    expect(heard(retried)).toEqual(["Ask 15", "Answer 15"]);

    // A chat that could not be read is not counted as told.
    yield* ask(16, 46);
    const unreadable = { getThreadRecords: () => Effect.fail("unreadable" as never) };
    expect(heard(yield* turn(48, { projections: unreadable }))).toEqual([]);
    expect(heard(yield* turn(49))).toEqual(["Ask 16", "Answer 16"]);

    // The provider no longer holds what it was told.
    expect(heard(yield* turn(49, { compaction: "compacted" }))).toHaveLength(32);
    expect(heard(yield* turn(50, { compaction: "compacted" }))).toEqual([]);
    const elsewhere = { compaction: "compacted", native: "other" };
    expect(heard(yield* turn(51, elsewhere))).toHaveLength(32);
    (yield* turn(52, elsewhere)).rollBack();
    expect(heard(yield* turn(53, elsewhere))).toHaveLength(32);
  }).pipe(Effect.provide(layer())),
);

it.effect("carries what did not fit to the next turn, whole and once", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const turn = yield* listen(room);
    const text = (message: string) => message.replace(/^\[interrupted\] /, "");
    yield* turn(1);
    const sent: string[] = [];
    for (let n = 1; n <= 4; n++) {
      sent.push(`Ask ${n}`, `Answer ${n} ${"word ".repeat(4_000)}end`);
      yield* room.run(lead, n, n * 2, { completedAt: at(n * 2 + 1) });
      yield* room.say(lead, n, n * 2, sent.at(-2)!, person);
      yield* room.say(lead, n, n * 2 + 1, sent.at(-1)!);
    }
    const crowded = yield* turn(19, { promptBytes: 110_000 });
    expect(crowded.items).toEqual([]);
    expect(crowded.text).toContain("left no room");
    const failed = yield* turn(20, { outcome: "failed" });
    const heard = ({ items }: { items: Array<Record<string, unknown>> }) =>
      items.map((item) => text(item.text as string));
    expect(failed.text).toContain("Not sent yet:");
    expect(failed.waiting.at(-1)).toMatchObject({ speaker: "Lead Dev", threadId: lead });
    expect(failed.waiting.at(-1)?.text).toMatch(/^Answer 4 /);
    const first = yield* turn(21);
    expect(heard(first)).toEqual(heard(failed));
    expect(heard(first).length).toBeLessThan(sent.length);
    const second = yield* turn(22);
    expect(second.text).not.toContain("Not sent yet:");
    expect([...heard(first), ...heard(second)]).toEqual(sent);
    expect((yield* turn(23)).text).toContain("No new team messages.");

    // Longer than any turn may carry, and it grows when escaped.
    const huge = "<é".repeat(30_000);
    yield* room.run(lead, 5, 30, { status: "interrupted", completedAt: at(31) });
    yield* room.say(lead, 5, 30, "Ask 5", person);
    yield* room.say(lead, 5, 31, huge, { streaming: true });
    const parts: string[] = [];
    for (let minute = 40; minute < 60; minute++) {
      const { items, text: context } = yield* turn(minute);
      if (items.length === 0) break;
      expect(Buffer.byteLength(context!)).toBeLessThan(52_000);
      const answers = items.filter(({ speaker }) => speaker === "Lead Dev");
      for (const answer of answers) {
        expect(answer.text).toMatch(/^\[interrupted\] /);
        parts.push(text(answer.text as string));
      }
    }
    expect(parts.length).toBeGreaterThan(4);
    expect(parts.length).toBeLessThan(10);
    expect(parts.join("")).toBe(huge);
  }).pipe(Effect.provide(layer())),
);

it.effect("keeps a recap bounded, names its gaps and repeats it until a turn completes", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const turn = yield* listen(room);
    for (let n = 1; n <= 40; n++) {
      yield* room.run(lead, n, n);
      yield* room.say(
        lead,
        n,
        n,
        `Ask ${n} about [[import]] ${"word ".repeat(1_000)}D${n}`,
        person,
      );
    }
    const recaps = [yield* turn(50, { outcome: "failed" }), yield* turn(51)];
    for (const { text, items } of recaps) {
      expect(text).toContain("Recap of the team chat so far:");
      expect(text).toMatch(/Left out: \d+ older messages\./);
      expect(Buffer.byteLength(text!)).toBeLessThan(52_000);
      expect(items.at(-1)?.text).toMatch(/D40$/);
      expect(items[0]).toMatchObject({ shortened: true, threadId: lead });
      expect(items[0]?.links).toEqual(["[[import]]", expect.stringMatching(/^D\d+$/)]);
    }
    expect((yield* turn(52)).text).toContain("No new team messages.");
  }).pipe(Effect.provide(layer())),
);

it.effect("streams an answer that Codex keeps only in its item until it is whole", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.run(designer, 1, 1, { status: "running" });
    yield* room.say(designer, 1, 1, "Draw it", person);
    // A chat orders its messages by their items, so the prompt has one here, as a sent one does.
    yield* room.write(
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(designer, TurnItemId.make("prompt"), at(1), {
          type: "user_message",
          runId: RunId.make(`${designer}:1`),
          ordinal: 100,
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`${designer}:1:ask`),
          inputIntent: "turn_start",
          text: "Draw it",
          attachments: [],
        }),
      ),
    );
    yield* room.run(lead, 1, 2, { status: "running" });
    yield* room.say(lead, 1, 2, "Count", person);
    const states = yield* Queue.unbounded<StudioRoomState>();
    yield* room.studio.changes({ projectId }).pipe(
      Stream.runForEach((state) => Queue.offer(states, state)),
      Effect.forkScoped,
    );
    yield* Queue.take(states);

    const runId = RunId.make(`${designer}:1`);
    const positions = {
      answer: { ordinal: 101, minute: 4 },
      nested: { ordinal: 102, minute: 4 },
      retry: { ordinal: 103, minute: 5 },
    };
    const item = (
      name: keyof typeof positions,
      text: string,
      { streaming = true, discarded = false, parentItemId = null as TurnItemId | null } = {},
    ) =>
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(designer, TurnItemId.make(name), at(positions[name].minute), {
          type: "assistant_message",
          runId,
          ordinal: positions[name].ordinal,
          status: discarded ? "cancelled" : streaming ? "running" : "completed",
          parentItemId,
          messageId: MessageId.make(`message:${name}`),
          text,
          streaming,
        }),
      );
    /** The designer's post once the room also shows the lead's count, which is written last. */
    const shownAfter = Effect.fn(function* (
      count: number,
      ...events: OrchestrationV2DomainEvent[]
    ) {
      const text = `Count ${count}`;
      const counted = makeMessage(lead, MessageId.make(text), at(10 + count), {
        runId: RunId.make(`${lead}:1`),
        text,
      });
      yield* room.write(...events, messageUpdatedEvent(room.id(), counted));
      yield* TestClock.adjust("1 second");
      const state = yield* Stream.fromQueue(states).pipe(
        Stream.filter(({ posts }) => posts.some(({ reply }) => reply === text)),
        Stream.runHead,
      );
      return Option.getOrThrow(state).posts.find(({ threadId }) => threadId === designer);
    });

    expect(yield* shownAfter(1, item("answer", "Drawing"))).toMatchObject({
      status: "working",
      reply: "Drawing",
      replyAt: iso(4),
    });
    const parentItemId = TurnItemId.make("answer");
    expect(
      yield* shownAfter(
        2,
        item("answer", "Drawing the header"),
        item("nested", "A helper's words", { parentItemId }),
      ),
    ).toMatchObject({ status: "working", reply: "Drawing the header", replyAt: iso(4) });

    // The whole message is saved under the ID its item already names.
    const whole = makeMessage(designer, MessageId.make("message:answer"), at(4), {
      runId,
      text: "Drew the header.",
    });
    expect(
      yield* shownAfter(
        3,
        messageUpdatedEvent(room.id(), whole),
        item("answer", "Drew the header.", { streaming: false }),
      ),
    ).toMatchObject({ status: "working", reply: "Drew the header.", replyAt: iso(4) });

    // Codex empties an answer it takes back.
    expect(yield* shownAfter(4, item("retry", "Drew the"))).toMatchObject({
      reply: "Drew the",
      replyAt: iso(5),
    });
    expect(
      yield* shownAfter(5, item("retry", "", { streaming: false, discarded: true })),
    ).toMatchObject({ status: "working", reply: "Drew the header.", replyAt: iso(4) });
  }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect("shares whole answers, cut off work and links, without private material", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const turn = yield* listen(room);
    const spec = `${"Keep the list where it is. ".repeat(400)}The accent is teal.`;
    yield* room.run(lead, 1, 1);
    yield* room.say(lead, 1, 1, "Choose a layout", {
      ...person,
      context: {
        version: 1,
        records: [],
        knowledge: {
          include: [
            "cq-internal/import.md",
            "cq-internal/roles/lead.memory.md",
            "cq-internal/roles/lead.md",
          ],
          exclude: [],
        },
      },
    });
    yield* room.say(lead, 1, 2, "Considering wide");
    yield* room.say(lead, 1, 3, spec);
    const design = { id: "6b1f0c52-4f55-4b8e-9d43-2f3f1f1f7f10", number: 2, name: "Settings" };
    yield* room.write(
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(lead, TurnItemId.make("spec"), at(3), {
          type: "system_notice",
          runId: RunId.make(`${lead}:1`),
          message: "Published",
          work: {
            kind: "artifact",
            artifactId: "spec",
            version: 1,
            title: "Spec v2",
            body: "",
            format: "markdown",
          },
        }),
      ),
    );
    yield* room.run(lead, 2, 4, { status: "rolled_back" });
    yield* room.say(lead, 2, 4, "Reverted request", person);
    yield* room.run(lead, 3, 5);
    yield* room.say(lead, 3, 5, "External sender", {
      ...person,
      attachments: [picture],
      createdBy: "agent",
      senderThreadId: privateLead,
    });
    yield* room.say(lead, 3, 6, "External answer");
    yield* room.run(lead, 4, 7, { status: "interrupted", completedAt: at(8) });
    yield* room.say(lead, 4, 7, "Build <it>", person);
    yield* room.say(lead, 4, 8, "Half done, key sk-abcdefghijklmnop", { streaming: true });
    yield* room.run(lead, 5, 9, { status: "running" });
    yield* room.say(lead, 5, 9, "Still running", person);
    // The room shows a worker's report as the answer to the post that asked for it.
    yield* room.run(lead, 6, 10);
    yield* room.say(lead, 6, 10, "Worker finished", {
      ...person,
      createdBy: "system",
      delegatedCompletion: {
        parentRunId: RunId.make(`${lead}:4`),
        generation: 1,
        taskIds: [NodeId.make("worker")],
      },
    });
    const early = yield* turn(9);
    room.snapshots.push({ ...design, runId: RunId.make(`${lead}:1`) } as never);
    room.designOwner(lead);
    const { items, text } = yield* turn(20, { native: "other" });
    expect(items).toEqual([
      { speaker: "User", to: "Lead Dev", text: "Choose a layout", links: ["[[import]]"] },
      {
        speaker: "Lead Dev",
        text: spec,
        links: [`D2 Settings (design snapshot ${design.id})`, "Spec v2 (artifact spec, version 1)"],
      },
      { speaker: "User", to: "Lead Dev", text: "Build <it>" },
      { speaker: "Lead Dev", text: "[interrupted] Half done, key [removed]" },
    ]);
    expect(text).not.toContain("<it>");
    expect(early.items).toHaveLength(4);

    // Too much for one turn: the newest stay whole and older ones keep their links.
    yield* room.run(lead, 7, 21);
    yield* room.say(lead, 7, 21, "Newest question", person);
    yield* room.say(lead, 7, 22, "x ".repeat(22_000));
    const long = yield* turn(30, { native: "third" });
    expect(long.items.at(-1)).toEqual({ speaker: "Lead Dev", text: "x ".repeat(22_000).trim() });
    const cut = long.items.find(({ shortened }) => shortened)!;
    expect(cut).toMatchObject({
      speaker: "Lead Dev",
      threadId: lead,
      links: expect.arrayContaining([`D2 Settings (design snapshot ${design.id})`]),
    });
    expect(long.text!.length).toBeLessThan(70_000);

    // A restart cut this answer off before its provider saved it as a message.
    yield* room.run(lead, 8, 40, { status: "interrupted", completedAt: at(42) });
    yield* room.say(lead, 8, 40, "ask", { ...person, ...filesOnly });
    yield* room.write(
      turnItemUpdatedEvent(
        room.id(),
        makeTurnItem(lead, TurnItemId.make("unsaved"), at(41), {
          type: "assistant_message",
          runId: RunId.make(`${lead}:8`),
          status: "interrupted",
          messageId: MessageId.make("unsaved"),
          text: "Two of three files checked",
          streaming: false,
        }),
      ),
    );
    expect((yield* turn(50, { native: "third" })).items).toEqual([
      { speaker: "User", to: "Lead Dev", text: "", links: ["shot.png (attached file)"] },
      { speaker: "Lead Dev", text: "[interrupted] Two of three files checked" },
    ]);
  }).pipe(Effect.provide(layer())),
);

it.effect("shows the answer a restart cut off, as the role's own chat does", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const turn = yield* listen(room);
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.map((item) =>
        item.threadId === designer ? { ...item, sharedFrom: iso(10) } : item,
      ),
    }));
    // Codex streams into an item alone. The designer's turn began before its team shared the chat.
    for (const [threadId, text] of [
      [lead, "Two of three files checked"],
      [designer, "Private sketch"],
      [privateLead, "Private notes"],
    ] as const) {
      yield* room.run(threadId, 1, 1, { status: "running" });
      yield* room.say(threadId, 1, 1, "Check the import", person);
      const streamed = (name: string, value: string, parentItemId: TurnItemId | null) =>
        turnItemUpdatedEvent(
          room.id(),
          makeTurnItem(threadId, TurnItemId.make(`${threadId}:${name}`), at(2), {
            type: "assistant_message",
            runId: RunId.make(`${threadId}:1`),
            status: "running",
            parentItemId,
            messageId: MessageId.make(`${threadId}:${name}`),
            text: value,
            streaming: true,
          }),
        );
      const answer = TurnItemId.make(`${threadId}:answer`);
      yield* room.write(streamed("answer", text, null), streamed("nested", "A helper", answer));
    }
    const states = yield* Queue.unbounded<StudioRoomState>();
    yield* room.studio.changes({ projectId }).pipe(
      Stream.runForEach((state) => Queue.offer(states, state)),
      Effect.forkScoped,
    );
    const working = (yield* Queue.take(states)).posts;
    expect(working).toMatchObject([
      { threadId: lead, status: "working", reply: "Two of three files checked", replyAt: iso(2) },
    ]);

    yield* TestClock.setTime(DateTime.toEpochMillis(at(12)));
    const recovery = yield* ProviderRuntimeRecovery.make.pipe(
      Effect.provide(ServerSettings.layerTest()),
    );
    yield* recovery.reconcile("startup");
    yield* TestClock.adjust("1 second");
    const settled = yield* Stream.fromQueue(states).pipe(
      Stream.filter(({ posts }) => posts[0]?.status === "cancelled"),
      Stream.runHead,
    );
    const shown = [
      { threadId: lead, roleId: "lead", status: "cancelled", reply: "Two of three files checked" },
    ];
    expect(Option.getOrThrow(settled).posts).toMatchObject(shown);
    expect((yield* room.studio.read({ projectId })).posts).toMatchObject(shown);
    const own = yield* projections.getThreadProjection(lead);
    expect(own.messages.filter(({ role }) => role === "assistant")).toEqual([]);
    expect(
      own.visibleTurnItems.map(({ item }) => item.type === "assistant_message" && item.text),
    ).toContain("Two of three files checked");
    expect((yield* turn(20)).items).toEqual([
      { speaker: "User", to: "Lead Dev", text: "Check the import" },
      { speaker: "Lead Dev", text: "[interrupted] Two of three files checked" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect("keeps what a chat held before its team shared it private", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const turn = yield* listen(room);
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.map((item) =>
        item.threadId === lead ? { ...item, sharedFrom: iso(10), pendingHandoffs: 2 } : item,
      ),
    }));
    const revised = (id: string, drafted: number, updated: number) => ({
      ...suggestion,
      id,
      createdAt: iso(drafted),
      updatedAt: iso(updated),
      revision: 2,
    });
    room.pending.push(
      suggestion,
      { ...suggestion, id: "later", createdAt: iso(21) },
      revised("replaced in a shared turn", 2, 21),
      revised("replaced in a private turn", 2, 11),
      revised("replaced between turns", 2, 23),
      revised("replaced in a resumed private turn", 21, 25),
      { ...suggestion, id: "drafted in a private turn", createdAt: iso(11) },
      { ...revised("sent", 2, 21), status: "sent" },
      { ...revised("dismissed", 2, 21), status: "dismissed" },
    );
    yield* room.run(lead, 1, 1, { status: "interrupted", completedAt: at(3) });
    yield* room.say(lead, 1, 1, "Secret plan", person);
    yield* room.say(lead, 1, 2, "Secret answer");
    // Queued before the change, and answered with a steer after it.
    yield* room.run(lead, 2, 9, { completedAt: at(12) });
    yield* room.say(lead, 2, 9, "Secret queued", person);
    yield* room.say(lead, 2, 11, "Secret queued answer");
    yield* room.write(
      messageUpdatedEvent(
        room.id(),
        makeMessage(lead, MessageId.make("steer"), at(11), {
          ...person,
          runId: RunId.make(`${lead}:2`),
          text: "Secret steer",
        }),
      ),
    );
    yield* room.run(lead, 3, 13, { manualContinuationOfRunId: RunId.make(`${lead}:1`) });
    yield* room.say(lead, 3, 13, "Secret resume", person);
    yield* room.say(lead, 3, 14, "Secret resumed answer");
    yield* room.run(lead, 4, 15);
    yield* room.say(lead, 4, 15, "Secret worker", {
      ...person,
      createdBy: "system",
      delegatedCompletion: {
        parentRunId: RunId.make(`${lead}:3`),
        generation: 1,
        taskIds: [NodeId.make("worker")],
      },
    });
    yield* room.say(lead, 4, 16, "Secret worker answer");
    yield* room.run(lead, 5, 20, { completedAt: at(22) });
    yield* room.say(lead, 5, 20, "Shared question", person);
    yield* room.say(lead, 5, 21, "Shared answer");
    yield* room.run(lead, 6, 24, { manualContinuationOfRunId: RunId.make(`${lead}:1`) });
    yield* room.say(lead, 6, 24, "Secret resume", person);

    expect((yield* turn(30)).items.map(({ text }) => text)).toEqual([
      "Shared question",
      "Shared answer",
    ]);
    const { posts, pendingHandoffs } = yield* room.studio.read({ projectId });
    expect(posts).toMatchObject([{ text: "Shared question", reply: "Shared answer" }]);
    expect(posts[0]?.suggestions?.map(({ id }) => id)).toEqual([
      "later",
      "replaced in a shared turn",
    ]);
    expect(pendingHandoffs).toBeUndefined();
  }).pipe(Effect.provide(layer())),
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
    const turn = yield* listen(room);
    const { text } = yield* turn(4);
    expect(text).toContain("The import has two steps.");
    expect(text).not.toContain("A private question");
    // The team's talk stays out of a role's earlier private chat.
    expect((yield* turn(4, { roleId: "lead", threadId: privateLead })).text).toBeUndefined();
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
        replyAt: iso(3),
        finishedAt: iso(1),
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
    const createdAt = iso(8);
    room.snapshots.push(
      { ...design, createdAt, runId: RunId.make(`${designer}:1`) } as DesignSnapshot,
      { ...design, createdAt, id: "other", number: 1, runId: null } as DesignSnapshot,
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

it.effect(
  "dates a reply by its own work when messages queued behind it are stopped or steered",
  () =>
    Effect.gen(function* () {
      const room = yield* setup();
      const update = (ordinal: number, minute: number, overrides: Partial<OrchestrationV2Run>) =>
        room.write(
          runEvent(
            room.id(),
            "run.updated",
            makeRun(designer, RunId.make(`${designer}:${ordinal}`), at(minute), {
              ordinal,
              userMessageId: MessageId.make(`${designer}:${ordinal}:ask`),
              ...overrides,
            }),
          ),
        );
      const withdrawn = (minute: number) =>
        ({ status: "cancelled", startedAt: null, completedAt: at(minute) }) as const;
      yield* room.run(designer, 1, 1, { status: "running" });
      yield* room.say(designer, 1, 1, "Draw it", person);
      const states = yield* Queue.unbounded<StudioRoomState>();
      yield* room.studio.changes({ projectId }).pipe(
        Stream.runForEach((state) => Queue.offer(states, state)),
        Effect.forkScoped,
      );
      const latest = Effect.gen(function* () {
        yield* TestClock.adjust("1 second");
        return (yield* Queue.take(states)).posts;
      });
      expect((yield* Queue.take(states)).posts[0]).not.toHaveProperty("replyAt");

      yield* room.run(lead, 1, 3);
      yield* room.say(lead, 1, 3, "Hold on", person);
      yield* room.run(designer, 2, 4, { status: "queued", startedAt: null });
      yield* room.say(designer, 2, 4, "Review it", person);
      yield* update(2, 4, withdrawn(5));
      const stopped = yield* latest;
      expect(stopped).toMatchObject([
        { text: "Draw it", status: "working" },
        { text: "Hold on" },
        { text: "Review it", status: "cancelled" },
      ]);
      expect(stopped[2]).not.toHaveProperty("replyAt");
      expect(stopped[2]).not.toHaveProperty("finishedAt");

      const runId = RunId.make(`${designer}:1`);
      const design = { id: "6b1f0c52-4f55-4b8e-9d43-2f3f1f1f7f10", number: 4 };
      room.snapshots.push({ ...design, runId, createdAt: iso(7) } as DesignSnapshot);
      yield* room.write(
        turnItemUpdatedEvent(
          room.id(),
          makeDynamicToolItem(designer, TurnItemId.make("save"), at(7), {
            runId,
            toolName: "mcp__t3-code__design_snapshot",
          }),
        ),
      );
      expect((yield* latest)[0]).toMatchObject({
        status: "working",
        replyAt: iso(7),
        designs: [{ number: 4 }],
      });
      yield* room.say(designer, 1, 8, "Saved D4.");
      yield* update(1, 1, { completedAt: at(9) });
      expect((yield* latest)[0]).toMatchObject({
        status: "completed",
        reply: "Saved D4.",
        replyAt: iso(9),
        finishedAt: iso(9),
      });

      // Send now cancels the queued run and moves its message into the running turn.
      yield* room.run(designer, 3, 10, { status: "running" });
      yield* room.say(designer, 3, 10, "Make it wider", person);
      yield* room.say(designer, 3, 11, "Widening.");
      yield* room.run(designer, 4, 12, withdrawn(12));
      yield* room.say(designer, 4, 12, "And darker", {
        ...person,
        runId: RunId.make(`${designer}:3`),
      });
      yield* room.say(designer, 3, 13, "Wider and darker.");
      yield* update(3, 10, { completedAt: at(14) });
      expect((yield* latest).slice(-2)).toMatchObject([
        { text: "Make it wider", reply: "Widening.", replyAt: iso(11), finishedAt: iso(14) },
        {
          text: "And darker",
          reply: "Wider and darker.",
          status: "completed",
          runId: `${designer}:3`,
          replyAt: iso(14),
          finishedAt: iso(14),
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect("keeps a message still being answered, however much was said after it", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.run(lead, 1, 1, { status: "running" });
    yield* room.say(lead, 1, 1, "Long job", person);
    const later = Array.from({ length: 161 }, (_, index) => {
      const ordinal = index + 2;
      const runId = RunId.make(`${lead}:${ordinal}`);
      const messageId = MessageId.make(`${runId}:ask`);
      const run = makeRun(lead, runId, at(ordinal), {
        ordinal,
        userMessageId: messageId,
        status: "failed",
        completedAt: at(ordinal),
      });
      const ask = makeMessage(lead, messageId, at(ordinal), {
        ...person,
        runId,
        text: `Post ${ordinal}`,
      });
      return [
        runEvent(room.id(), "run.created", run),
        messageUpdatedEvent(room.id(), ask),
      ] as const;
    });
    yield* room.write(...later.flat());

    const { posts } = yield* room.studio.read({ projectId });
    expect(posts).toHaveLength(80);
    expect(posts[0]).toMatchObject({ text: "Long job", status: "working" });
    expect(posts[0]).not.toHaveProperty("finishedAt");
    // A post that failed before it answered still says when.
    expect(posts.at(-1)).toMatchObject({
      text: "Post 162",
      status: "failed",
      finishedAt: iso(162),
    });
    expect(posts.at(-1)).not.toHaveProperty("reply");
  }).pipe(Effect.provide(layer())),
);

it.effect("keeps an old message whose answer is newer than the posts after it", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.run(designer, 1, 1, { completedAt: at(100) });
    yield* room.say(designer, 1, 1, "Long job", person);
    for (let ordinal = 1; ordinal <= 80; ordinal++) {
      yield* room.run(lead, ordinal, ordinal + 1);
      yield* room.say(lead, ordinal, ordinal + 1, `Post ${ordinal}`, person);
    }
    const { posts } = yield* room.studio.read({ projectId });
    expect(posts).toHaveLength(80);
    expect(posts.slice(0, 2).map(({ text }) => text)).toEqual(["Long job", "Post 2"]);
  }).pipe(Effect.provide(layer())),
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
      {
        text: "Mine",
        attachments: [
          {
            ...picture,
            source: {
              kind: "snap-shot",
              capturedAt: iso(1),
              appName: "Editor",
              windowTitle: "Importer",
              accessibleText: "Everything on the screen",
            },
          },
        ],
      },
      { context: handoffOf("Build D2", "human") },
      { context: handoffOf("Agent handoff", "agent") },
      { context: handoffOf("Older handoff") },
      // Files an agent sent with its own tool, from a shared, a private and an unknown chat.
      { ...filesOnly, createdBy: "agent", creationSource: "mcp", senderThreadId: designer },
      { ...filesOnly, createdBy: "agent", creationSource: "mcp", senderThreadId: privateLead },
      {
        ...filesOnly,
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("elsewhere"),
      },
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
      ["", "agent", "designer", "answer 5"],
    ]);
    // Every update carries the whole room, so a picture comes without what was on the screen.
    expect(posts.map(({ attachments }) => attachments)).toEqual([
      [picture],
      undefined,
      undefined,
      undefined,
      [picture],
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
      { ...drafted("revised", lead, 79), updatedAt: iso(80), revision: 2 },
      drafted("hidden post", designer, 91),
    );
    yield* SubscriptionRef.update(room.team, (team) => ({
      ...team,
      bindings: team.bindings.map((item) => ({ ...item, pendingHandoffs: 1 })),
    }));

    const { posts, pendingHandoffs } = yield* room.studio.read({ projectId });
    expect(posts).toHaveLength(80);
    expect(posts.slice(-3)).toMatchObject([
      { text: "Post 79" },
      { text: "Post 80", suggestions: [{ id: "revised" }] },
      { text: "Post 81", suggestions: [{ id: "shown" }] },
    ]);
    expect(posts.at(-3)).not.toHaveProperty("suggestions");
    expect(pendingHandoffs?.map(({ id }) => id)).toEqual([
      "pushed out",
      "before any run",
      "hidden post",
    ]);
  }).pipe(Effect.provide(layer())),
);

it.effect(
  "shows an automatic handoff live and after a restart, but not one from a private chat",
  () =>
    Effect.gen(function* () {
      const room = yield* setup();
      const commitSha = "a".repeat(40);
      const automatic = (handoffId: string, sourceThreadId: ThreadId) => ({
        version: 1 as const,
        records: [],
        roleHandoff: {
          handoffId,
          origin: "agent" as const,
          autoApproved: true as const,
          sourceRoleId: "designer",
          sourceName: "UI Designer",
          sourceThreadId,
          summary: `Summary of ${handoffId}`,
          notes: [],
          commitSha,
          receiptId: "T-1",
          receiptLeadId: designer,
          receiptSpecVersion: 7,
        },
      });
      const states = yield* Queue.unbounded<StudioRoomState>();
      yield* room.studio.changes({ projectId }).pipe(
        Stream.runForEach((state) => Queue.offer(states, state)),
        Effect.forkScoped,
      );
      expect((yield* Queue.take(states)).posts).toEqual([]);

      // The message is saved before the handoff's own status.
      room.pending.push(
        { ...suggestion, id: "live", threadId: designer },
        { ...suggestion, id: "held", threadId: designer, autoPaused: true },
      );
      yield* room.run(lead, 1, 3);
      yield* room.say(lead, 1, 3, "ask", { ...person, context: automatic("live", designer) });
      yield* room.say(lead, 1, 4, "On it.");
      yield* room.run(lead, 2, 5);
      yield* room.say(lead, 2, 5, "ask", { ...person, context: automatic("secret", privateLead) });
      yield* room.say(lead, 2, 6, "Secret answer");
      yield* SubscriptionRef.update(room.team, (team) => ({
        ...team,
        bindings: team.bindings.map((item) =>
          item.threadId === designer ? { ...item, pendingHandoffs: 2 } : item,
        ),
      }));
      yield* TestClock.adjust("1 second");
      const live = yield* Queue.take(states);
      expect(live.posts).toEqual([
        expect.objectContaining({
          text: "Summary of live",
          author: "agent",
          handoffId: "live",
          sourceRoleId: "designer",
          sourceThreadId: designer,
          autoApproved: true,
          commitSha,
          receiptId: "T-1",
          receiptLeadId: designer,
          specVersion: 7,
          reply: "On it.",
        }),
      ]);
      expect(live.pendingHandoffs).toMatchObject([{ id: "held", autoPaused: true }]);
      // A new reader has only what was saved, as after a restart.
      expect(yield* room.studio.read({ projectId })).toEqual(live);

      const shownWith = Effect.fn(function* (change: (item: RoleBinding) => RoleBinding[]) {
        yield* SubscriptionRef.update(room.team, (team) => ({
          ...team,
          bindings: team.bindings.flatMap((item) =>
            item.threadId === designer ? change(item) : [item],
          ),
        }));
        return (yield* room.studio.read({ projectId })).posts.map(({ handoffId }) => handoffId);
      });
      expect(yield* shownWith((item) => [{ ...item, archived: true }])).toEqual(["live"]);
      // The source was still private when this was sent.
      expect(yield* shownWith((item) => [{ ...item, sharedFrom: iso(4) }])).toEqual([]);
      expect(yield* shownWith((item) => [{ ...item, sharedFrom: iso(2) }])).toEqual(["live"]);
      // A deleted chat has no binding.
      expect(yield* shownWith(() => [])).toEqual(["live"]);

      // A person sent this one from a private chat, which the room must not name.
      const { autoApproved: _, ...approved } = automatic("approved", privateLead).roleHandoff;
      const context = { version: 1 as const, records: [], roleHandoff: approved };
      yield* room.run(lead, 3, 7);
      yield* room.say(lead, 3, 7, "ask", { ...person, context });
      const { posts } = yield* room.studio.read({ projectId });
      expect(posts.at(-1)).toMatchObject({ handoffId: "approved", sourceRoleId: "designer" });
      expect(JSON.stringify(posts)).not.toContain(privateLead);
    }).pipe(Effect.scoped, Effect.provide(layer())),
);
