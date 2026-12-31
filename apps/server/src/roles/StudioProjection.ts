import {
  type DesignSnapshot,
  type DesignState,
  isCompactionCommandMessage,
  isListedThreadLineage,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RoleBinding,
  RoleError,
  type RoleHandoff,
  type RoleTeam,
  type RunId,
  type StudioPost,
  type StudioRoomInput,
  type StudioRoomState,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { DesignSandbox } from "../design/DesignSandbox.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { isPersonMessage } from "../tickets/TicketPrompt.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";
import { isRoleMemoryNote, type RoleStore } from "./RoleStore.ts";

const POST_LIMIT = 80;
/** A post can own several runs, such as the follow-ups that report delegated work. */
const RUN_LIMIT = POST_LIMIT * 2;
/** Every update carries the whole room, so long answers push out the oldest posts. */
const TEXT_LIMIT = 400_000;
const FILE_LIMIT = 200;
const REFRESH_INTERVAL = "200 millis";
const SPEC_TITLE = /^Spec v([1-9]\d*)$/;

const unreadable = () =>
  new RoleError({ message: "Could not read the team's messages. Retry the request." });

interface Dependencies {
  readonly store: Pick<RoleStore["Service"], "team" | "changes" | "handoffForDecision">;
  readonly threads: Pick<
    ThreadManagementService["Service"],
    "getProjectThreadRecords" | "getShellSnapshot" | "streamDomainEventsFrom"
  >;
  readonly tickets: Pick<TicketStore["Service"], "read">;
  readonly designs: Pick<DesignSandbox["Service"], "snapshotIndex" | "state">;
}

interface RunRecords {
  readonly run: OrchestrationV2Run;
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly items: readonly OrchestrationV2TurnItem[];
  readonly checkpoint: OrchestrationV2Checkpoint | undefined;
}

interface ThreadView {
  readonly runs: Map<RunId, RunRecords>;
  snapshots: readonly DesignSnapshot[];
  specArtifactId: string | undefined;
}

/** What changed in one thread. `designs` is false for text alone, which streams often. */
interface Dirty {
  readonly runIds: Set<RunId>;
  designs: boolean;
}

interface Draft {
  readonly message: OrchestrationV2ConversationMessage;
  /** The role whose agent wrote the message from another chat. */
  readonly sender: string | undefined;
  readonly runs: RunRecords[];
  readonly suggestions: RoleHandoff[];
  reply: string | undefined;
}

const runsInOrder = ({ runs }: ThreadView) =>
  [...runs.values()].sort((a, b) => a.run.ordinal - b.run.ordinal);

/** The run a server-written message follows up on, or undefined when it follows none. */
const followedRun = (message: OrchestrationV2ConversationMessage, run: OrchestrationV2Run) =>
  run.restartContinuationOfRunId ??
  run.manualContinuationOfRunId ??
  run.usageLimitContinuationOfRunId ??
  message.delegatedCompletion?.parentRunId ??
  message.notification?.sourceRunId;

const isServerMessage = (message: OrchestrationV2ConversationMessage) =>
  message.createdBy === "system" ||
  message.notification !== undefined ||
  message.delegatedCompletion !== undefined ||
  message.idleCompaction !== undefined ||
  message.workflowScript === true ||
  isCompactionCommandMessage(message);

/**
 * Posts in order. Guests, schedules and unknown agents wrote for this chat, not for the room, so
 * neither their messages nor the answers to them become posts.
 */
function draftPosts(view: ThreadView, roleOf: ReadonlyMap<ThreadId, string>) {
  const drafts: Draft[] = [];
  const owners = new Map<RunId, Draft | null>();
  let current: Draft | null = null;
  const start = (message: OrchestrationV2ConversationMessage): Draft | null => {
    const sender = message.senderThreadId && roleOf.get(message.senderThreadId);
    const fromRole =
      sender !== undefined && !message.context?.guest && message.scheduledTaskId === undefined;
    if (!fromRole && !isPersonMessage(message)) return null;
    const draft = { message, sender, runs: [], suggestions: [], reply: undefined };
    drafts.push(draft);
    return draft;
  };
  for (const records of runsInOrder(view)) {
    const { run } = records;
    if (run.status === "rolled_back") continue;
    for (const message of records.messages) {
      if (message.role === "user") {
        const followed = followedRun(message, run);
        const opensRun = message.id === run.userMessageId;
        if (opensRun && (followed !== undefined || isServerMessage(message))) {
          current = (followed && owners.get(followed)) ?? null;
        } else if (!isServerMessage(message)) {
          current = start(message);
        }
        if (current && !current.runs.includes(records)) current.runs.push(records);
      } else if (current && message.role === "assistant" && message.text.trim()) {
        if (!current.runs.includes(records)) current.runs.push(records);
        current.reply = message.text;
      }
    }
    if (current && !current.runs.includes(records)) current.runs.push(records);
    owners.set(run.id, current);
  }
  return drafts;
}

/** A handoff names no run, so it joins the post whose turn was running when it was drafted. */
function attachSuggestions(
  view: ThreadView,
  drafts: readonly Draft[],
  handoffs: readonly RoleHandoff[],
) {
  const runs = runsInOrder(view);
  for (const handoff of handoffs) {
    const draftedAt = Date.parse(handoff.createdAt);
    const before = (time: DateTime.Utc | null) =>
      time !== null && DateTime.toEpochMillis(time) <= draftedAt;
    const source = runs.findLast(({ run }) => before(run.startedAt));
    if (!source) continue;
    drafts
      .findLast(({ message, runs: owned }) => before(message.createdAt) && owned.includes(source))
      ?.suggestions.push(handoff);
  }
}

function statusOf(runs: readonly RunRecords[]): StudioPost["status"] {
  const statuses = runs.map(({ run }) => run.status);
  if (statuses.some((status) => ["starting", "running", "waiting"].includes(status))) {
    return "working";
  }
  if (statuses.some((status) => status === "queued" || status === "preparing")) return "pending";
  const last = statuses.at(-1);
  return last === "completed" || last === "failed" ? last : "cancelled";
}

function changedFiles(runs: readonly RunRecords[]) {
  const files = new Map<string, { path: string; added: number; removed: number }>();
  for (const { checkpoint } of runs) {
    if (checkpoint?.status !== "ready" || checkpoint.conversationOnly) continue;
    for (const { path, additions, deletions } of checkpoint.files) {
      const { added, removed } = files.get(path) ?? { added: 0, removed: 0 };
      files.set(path, { path, added: added + additions, removed: removed + deletions });
    }
  }
  return [...files.values()].slice(0, FILE_LIMIT);
}

function savedDesigns(view: ThreadView, runs: readonly RunRecords[]) {
  return view.snapshots
    .filter(({ id, runId }) =>
      runs.some(
        ({ run }) =>
          run.id === runId ||
          (run.design?.mode === "code" && run.design.referenceSnapshotId === id),
      ),
    )
    .map(({ id, number, name }) => ({ id, number, title: name ?? `D${number}` }));
}

const specOf = (item: OrchestrationV2TurnItem) => {
  if (item.type !== "system_notice" || item.work?.kind !== "artifact") return null;
  const version = SPEC_TITLE.exec(item.work.title)?.[1];
  return version === undefined
    ? null
    : { version: Number(version), artifactId: item.work.artifactId };
};

function writtenSpec(view: ThreadView, runs: readonly RunRecords[]) {
  return runs
    .flatMap(({ items }) => items.map(specOf))
    .findLast((spec) => spec !== null && spec.artifactId === view.specArtifactId)?.version;
}

function toPost(
  { message, sender, runs, reply, suggestions }: Draft,
  binding: RoleBinding,
  roleName: string,
  view: ThreadView,
  receiptSpecs: ReadonlyMap<string, number | undefined>,
): StudioPost {
  const { context } = message;
  const handoff = context?.roleHandoff;
  const knowledge = context?.knowledge;
  const noteIds = (
    handoff?.notes.map(({ id }) => id) ??
    knowledge?.include.slice(0, knowledge.explicitCount) ??
    []
  ).filter((id) => !isRoleMemoryNote(id));
  const status = statusOf(runs);
  const last = runs.at(-1)!;
  const failure =
    status === "failed" ? last.items.findLast((item) => item.type === "error") : undefined;
  const sourceRoleId = handoff?.sourceRoleId ?? sender;
  const author = handoff ? (handoff.origin ?? "agent") : sender === undefined ? "human" : "agent";
  const designs = savedDesigns(view, runs);
  const files = changedFiles(runs);
  const specVersion = writtenSpec(view, runs) ?? (handoff && receiptSpecs.get(handoff.handoffId));
  return {
    id: message.id,
    threadId: message.threadId,
    messageId: message.id,
    roleId: binding.roleId,
    roleName,
    author,
    // A handoff's own text also holds the review steps its agent reads.
    text: handoff?.summary ?? message.text,
    createdAt: DateTime.formatIso(message.createdAt),
    status,
    runId: last.run.id,
    ...(handoff && { handoffId: handoff.handoffId }),
    ...(sourceRoleId !== undefined && { sourceRoleId }),
    ...(noteIds.length > 0 && { noteIds }),
    ...(reply !== undefined && { reply }),
    ...(failure && { error: failure.failure.message }),
    ...(designs.length > 0 && { designs }),
    ...(files.length > 0 && { files }),
    ...(specVersion !== undefined && { specVersion }),
    ...(suggestions.length > 0 && { suggestions }),
  };
}

function newestPosts(posts: readonly StudioPost[]) {
  const kept: StudioPost[] = [];
  let length = 0;
  const newest = posts.toSorted(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
  for (const post of newest.slice(0, POST_LIMIT)) {
    length += post.text.length + (post.reply?.length ?? 0);
    if (kept.length > 0 && length > TEXT_LIMIT) break;
    kept.push(post);
  }
  return kept.reverse();
}

/** The run a stored event changes in the room, or null when the room shows nothing of it. */
function changedRun(event: OrchestrationV2DomainEvent) {
  switch (event.type) {
    case "run.created":
    case "run.updated":
      return { runId: event.payload.id, designs: true };
    case "message.updated":
      return { runId: event.payload.runId, designs: false };
    case "checkpoint.captured":
      return { runId: event.payload.runId, designs: false };
    case "turn-item.updated": {
      const item = event.payload;
      const saved =
        item.type === "dynamic_tool" &&
        item.status === "completed" &&
        resolveT3McpToolId(item.toolName) === "design_snapshot";
      return saved || item.type === "error" || item.type === "system_notice"
        ? { runId: item.runId, designs: saved }
        : null;
    }
    default:
      return null;
  }
}

/** One timeline of every role's team room chat. Private chats never reach it. */
export function makeStudioProjection({ store, threads, tickets, designs }: Dependencies) {
  /** Null when the thread was deleted or left this project after the team was read. */
  const readRuns = Effect.fn("StudioProjection.readRuns")(
    function* (projectId: StudioRoomInput["projectId"], threadId: ThreadId, runIds?: Set<RunId>) {
      const target = { projectId, threadId };
      const { thread, runs } = yield* threads.getProjectThreadRecords(
        target,
        ["runs"],
        runIds === undefined ? { latestRunLimit: RUN_LIMIT } : { runIds: [...runIds] },
      );
      if (thread.handoff?.state === "departed" || !isListedThreadLineage(thread.lineage)) {
        return null;
      }
      const ids = runs.map(({ id }) => id);
      const { messages, turnItems, checkpoints } = yield* threads.getProjectThreadRecords(
        target,
        ["messages", "turnItems", "checkpoints"],
        {
          messageRunIds: ids,
          messageRoles: ["user", "assistant"],
          turnItemRunIds: ids,
          turnItemTypes: ["error", "system_notice"],
          checkpointIds: runs.flatMap(({ checkpointId }) => checkpointId ?? []),
        },
      );
      const messagesByRun = Map.groupBy(messages, ({ runId }) => runId);
      const itemsByRun = Map.groupBy(turnItems, ({ runId }) => runId);
      return runs.map((run): RunRecords => ({
        run,
        messages: messagesByRun.get(run.id) ?? [],
        items: itemsByRun.get(run.id) ?? [],
        checkpoint: checkpoints.find(({ id }) => id === run.checkpointId),
      }));
    },
    Effect.catchTags({ ThreadManagementThreadNotFoundError: () => Effect.succeed(null) }),
    Effect.mapError(unreadable),
  );

  // Reading a state can set up an empty design, so a chat without one is only looked up.
  const readSnapshots = Effect.fn("StudioProjection.readSnapshots")(function* (threadId: ThreadId) {
    const index = yield* designs.snapshotIndex(threadId);
    if (!index?.ids.size) return [];
    const state: DesignState = yield* designs.state(threadId);
    return state.snapshots;
  }, Effect.mapError(unreadable));

  const refreshThread = Effect.fn("StudioProjection.refreshThread")(function* (
    projectId: StudioRoomInput["projectId"],
    threadId: ThreadId,
    saved: ThreadView | undefined,
    dirty: Dirty | undefined,
  ) {
    if (saved && !dirty) return saved;
    const loaded = yield* readRuns(projectId, threadId, saved && dirty?.runIds);
    if (!loaded) return null;
    const view: ThreadView = saved ?? {
      runs: new Map(),
      snapshots: [],
      specArtifactId: undefined,
    };
    // Send now moves a queued message into the running turn.
    const moved = new Set(loaded.flatMap(({ messages }) => messages.map(({ id }) => id)));
    for (const [id, records] of view.runs) {
      if (!records.messages.some((message) => moved.has(message.id))) continue;
      const messages = records.messages.filter((message) => !moved.has(message.id));
      view.runs.set(id, { ...records, messages });
    }
    for (const records of loaded) view.runs.set(records.run.id, records);
    const extra = [...view.runs.values()]
      .sort((a, b) => b.run.ordinal - a.run.ordinal)
      .slice(RUN_LIMIT);
    for (const { run } of extra) view.runs.delete(run.id);

    if (!saved || dirty?.designs) view.snapshots = yield* readSnapshots(threadId);
    if (loaded.some(({ items }) => items.some((item) => specOf(item) !== null))) {
      const board = yield* tickets.read(threadId).pipe(Effect.mapError(unreadable));
      view.specArtifactId = board?.spec?.artifactId;
    }
    return view;
  });

  /** Keeps what one reader already loaded, so an update rereads only the runs that changed. */
  const makeRoom = ({ projectId }: StudioRoomInput) => {
    const views = new Map<ThreadId, ThreadView>();
    const pending = new Map<ThreadId, readonly RoleHandoff[]>();
    const receiptSpecs = new Map<string, number | undefined>();
    let shown: RoleTeam | undefined;

    const readPending = Effect.fn("StudioProjection.readPending")(function* (
      bindings: readonly RoleBinding[],
    ) {
      pending.clear();
      for (const { threadId, pendingHandoffs } of bindings) {
        if (!pendingHandoffs) continue;
        const { handoffs } = yield* store.team({ projectId, threadId });
        pending.set(
          threadId,
          handoffs.filter(
            (handoff) => handoff.status === "pending" && handoff.threadId === threadId,
          ),
        );
      }
    });

    /** The message keeps a handoff's verified task but not the spec it was verified against. */
    const readReceipts = Effect.fn("StudioProjection.readReceipts")(function* (
      drafts: readonly Draft[],
    ) {
      for (const { message } of drafts) {
        const handoff = message.context?.roleHandoff;
        if (!handoff?.receiptId || receiptSpecs.has(handoff.handoffId)) continue;
        const { handoffId, sourceThreadId: threadId } = handoff;
        const version = yield* store
          .handoffForDecision({ projectId, threadId, handoffId, decision: "approve" })
          .pipe(
            Effect.map(({ receiptSpecVersion }) => receiptSpecVersion),
            Effect.orElseSucceed(() => undefined),
          );
        receiptSpecs.set(handoffId, version);
      }
    });

    return Effect.fn("StudioProjection.refresh")(function* (
      team: RoleTeam,
      dirty: ReadonlyMap<ThreadId, Dirty> = new Map(),
    ): Effect.fn.Return<StudioRoomState, RoleError> {
      const bindings = team.bindings.filter(({ studio }) => studio === true);
      const bound = new Set(bindings.map(({ threadId }) => threadId));
      for (const threadId of views.keys()) if (!bound.has(threadId)) views.delete(threadId);
      yield* Effect.forEach(
        bindings,
        ({ threadId }) =>
          refreshThread(projectId, threadId, views.get(threadId), dirty.get(threadId)).pipe(
            Effect.map((view) => (view ? views.set(threadId, view) : views.delete(threadId))),
          ),
        { concurrency: 4, discard: true },
      );
      if (team !== shown) yield* readPending(bindings);
      shown = team;

      // A role's private chat is no part of the room, even when it writes here.
      const roleOf = new Map(bindings.map((item) => [item.threadId, item.roleId]));
      const names = new Map(team.roles.map(({ id, name }) => [id, name]));
      const posts: StudioPost[] = [];
      for (const binding of bindings) {
        const view = views.get(binding.threadId);
        if (!view) continue;
        const drafts = draftPosts(view, roleOf);
        attachSuggestions(view, drafts, pending.get(binding.threadId) ?? []);
        yield* readReceipts(drafts);
        const name = names.get(binding.roleId) ?? binding.roleId;
        for (const draft of drafts) posts.push(toPost(draft, binding, name, view, receiptSpecs));
      }
      const shownPosts = newestPosts(posts);
      const carried = new Set(
        shownPosts.flatMap(({ suggestions }) => suggestions?.map(({ id }) => id) ?? []),
      );
      const pendingHandoffs = bindings
        .flatMap(({ threadId }) => pending.get(threadId) ?? [])
        .filter(({ id }) => !carried.has(id));
      return {
        projectId,
        posts: shownPosts,
        ...(pendingHandoffs.length > 0 && { pendingHandoffs }),
      };
    });
  };

  const read = Effect.fn("StudioProjection.read")(function* (input: StudioRoomInput) {
    const team = yield* store.team({ projectId: input.projectId });
    return yield* makeRoom(input)(team);
  });

  const changes = (input: StudioRoomInput): Stream.Stream<StudioRoomState, RoleError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const refresh = makeRoom(input);
        const wake = yield* Queue.sliding<void, RoleError>(1);
        let team: RoleTeam | undefined;
        let dirty = new Map<ThreadId, Dirty>();
        // Taken before the first read, so nothing between that read and the live events is lost.
        const { snapshotSequence } = yield* threads
          .getShellSnapshot({ threadIds: [] })
          .pipe(Effect.mapError(unreadable));

        const follow = <A>(stream: Stream.Stream<A, RoleError>, onChange: (value: A) => boolean) =>
          stream.pipe(
            Stream.runForEach((value) =>
              Effect.suspend(() => (onChange(value) ? Queue.offer(wake, undefined) : Effect.void)),
            ),
            Effect.catchCause((cause) => Queue.failCause(wake, cause)),
            Effect.forkScoped,
          );
        yield* follow(store.changes({ projectId: input.projectId }), (next) => {
          team = next;
          return true;
        });
        yield* follow(
          threads.streamDomainEventsFrom(snapshotSequence).pipe(Stream.mapError(unreadable)),
          (event) => {
            const { threadId } = event;
            // Before the first team there is nothing to update: its read covers these events.
            if (!team?.bindings.some((b) => b.studio && b.threadId === threadId)) return false;
            const change = changedRun(event);
            if (!change?.runId) return false;
            const thread = dirty.get(threadId) ?? { runIds: new Set<RunId>(), designs: false };
            thread.runIds.add(change.runId);
            thread.designs ||= change.designs;
            dirty.set(threadId, thread);
            return true;
          },
        );

        let started = false;
        let last = "";
        return Stream.fromEffectRepeat(
          Effect.gen(function* () {
            // Replies stream many times a second. After a quiet spell the next change shows at once.
            if (started) yield* Effect.sleep(REFRESH_INTERVAL);
            started = true;
            yield* Queue.take(wake);
            const changed = dirty;
            dirty = new Map();
            return yield* refresh(team!, changed);
          }),
        ).pipe(
          Stream.filter((state) => {
            const next = JSON.stringify(state);
            if (next === last) return false;
            last = next;
            return true;
          }),
        );
      }),
    );

  return { read, changes };
}
