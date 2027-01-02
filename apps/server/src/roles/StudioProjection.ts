import {
  type ChatAttachment,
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
import { stripAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { DesignSandbox } from "../design/DesignSandbox.ts";
import {
  ACTIVE_RUN_STATUSES,
  type ThreadManagementService,
} from "../orchestration-v2/ThreadManagementService.ts";
import { isPersonMessage } from "../tickets/TicketPrompt.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";
import { isRoleMemoryNote, type RoleStore } from "./RoleStore.ts";
import { isSharedAt } from "./sharedChat.ts";

const POST_LIMIT = 80;
/** A post can own several runs, such as the follow-ups that report delegated work. */
const RUN_LIMIT = POST_LIMIT * 2;
/** Every update carries the whole room, so long answers push out the oldest posts. */
const TEXT_LIMIT = 400_000;
const FILE_LIMIT = 200;
const REFRESH_INTERVAL = "200 millis";
/** The runs whose answer may be only an item so far. A completed one has saved its messages. */
const UNSAVED_ANSWER_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  ...ACTIVE_RUN_STATUSES,
  "interrupted",
  "failed",
  "cancelled",
]);
const isActive = ({ run }: RunRecords) =>
  ACTIVE_RUN_STATUSES.some((status) => status === run.status);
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

export interface ThreadView {
  readonly runs: Map<RunId, RunRecords>;
  snapshots: readonly DesignSnapshot[];
  specArtifactId: string | undefined;
}

/** What changed in one thread. `designs` is false for text alone, which streams often. */
interface Dirty {
  readonly runIds: Set<RunId>;
  designs: boolean;
}

export interface Draft {
  readonly message: OrchestrationV2ConversationMessage;
  /** The role whose agent wrote the message from another chat. */
  readonly sender: string | undefined;
  readonly runs: RunRecords[];
  readonly suggestions: RoleHandoff[];
  reply:
    | { readonly message: OrchestrationV2ConversationMessage; readonly run: OrchestrationV2Run }
    | undefined;
}

const runsInOrder = ({ runs }: ThreadView) =>
  [...runs.values()].sort((a, b) => a.run.ordinal - b.run.ordinal);

/** The run a server-written message follows up on, or undefined when it follows none. */
export const followedRun = (message: OrchestrationV2ConversationMessage, run: OrchestrationV2Run) =>
  run.restartContinuationOfRunId ??
  run.manualContinuationOfRunId ??
  run.usageLimitContinuationOfRunId ??
  message.delegatedCompletion?.parentRunId ??
  message.notification?.sourceRunId;

const startOf = (item: OrchestrationV2Run | OrchestrationV2ConversationMessage) =>
  "requestedAt" in item ? item.requestedAt : item.createdAt;

const isServerMessage = (message: OrchestrationV2ConversationMessage) =>
  message.createdBy === "system" ||
  message.notification !== undefined ||
  message.delegatedCompletion !== undefined ||
  message.idleCompaction !== undefined ||
  message.workflowScript === true ||
  isCompactionCommandMessage(message);

/** A run that began before the chat was shared stays private whole, with whatever continues it. */
function privateRunsOf(view: ThreadView, binding: RoleBinding) {
  const found = new Set<RunId>();
  const isPrivate = ({ run, messages }: RunRecords) => {
    const asked = messages.filter(({ role }) => role === "user");
    if ([run, ...asked].some((item) => !isSharedAt(binding, startOf(item)))) return true;
    if (binding.sharedFrom === undefined) return false;
    const opening = asked.find(({ id }) => id === run.userMessageId);
    const followed = opening && followedRun(opening, run);
    // A run too old to be loaded may have been private.
    return followed !== undefined && (found.has(followed) || !view.runs.has(followed));
  };
  for (const records of runsInOrder(view)) if (isPrivate(records)) found.add(records.run.id);
  return found;
}

/**
 * Posts in order. Guests, schedules and unknown agents wrote for this chat, not for the room, so
 * neither their messages nor the answers to them become posts.
 */
export function draftPosts(
  view: ThreadView,
  roleOf: ReadonlyMap<ThreadId, string>,
  binding: RoleBinding,
  sources: ReadonlyMap<ThreadId, RoleBinding> = new Map(),
) {
  const drafts: Draft[] = [];
  const owners = new Map<RunId, Draft | null>();
  const privateRuns = privateRunsOf(view, binding);
  let current: Draft | null = null;
  const start = (message: OrchestrationV2ConversationMessage): Draft | null => {
    const sender = message.senderThreadId && roleOf.get(message.senderThreadId);
    const fromRole =
      sender !== undefined && !message.context?.guest && message.scheduledTaskId === undefined;
    if (!fromRole && !isPersonMessage(message)) return null;
    const handoff = message.context?.roleHandoff;
    // Nobody reviewed what this chat sent while private. A deleted chat has no binding to check.
    const source = handoff?.autoApproved && sources.get(handoff.sourceThreadId);
    if (source && !isSharedAt(source, message.createdAt)) return null;
    const draft = { message, sender, runs: [], suggestions: [], reply: undefined };
    drafts.push(draft);
    return draft;
  };
  for (const records of runsInOrder(view)) {
    const { run } = records;
    if (privateRuns.has(run.id)) {
      current = null;
      continue;
    }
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
        current.reply = { message, run };
      }
    }
    if (current && !current.runs.includes(records)) current.runs.push(records);
    owners.set(run.id, current);
  }
  return drafts;
}

/** When the role wrote what a handoff says now. A revision replaces all of it. */
const writtenAt = ({ createdAt, updatedAt }: RoleHandoff) => Date.parse(updatedAt ?? createdAt);

const isBy = (time: DateTime.Utc | null, limit: number) =>
  time !== null && DateTime.toEpochMillis(time) <= limit;

/** A handoff names no run, so its text is taken to be from the last one that had started. */
const writingRun = (view: ThreadView, handoff: RoleHandoff) =>
  runsInOrder(view).findLast(({ run }) => isBy(run.startedAt, writtenAt(handoff)));

/**
 * The pending handoffs the room may show. A private turn's text stays private, and a private draft
 * is shown only once a shared turn has replaced it.
 */
function sharedHandoffs(
  view: ThreadView,
  binding: RoleBinding,
  handoffs: readonly RoleHandoff[],
): RoleHandoff[] {
  const privateRuns = privateRunsOf(view, binding);
  return handoffs.filter((handoff) => {
    const source = writingRun(view, handoff)?.run;
    if (source && privateRuns.has(source.id)) return false;
    if (isSharedAt(binding, DateTime.makeUnsafe(handoff.createdAt))) return true;
    // Text written between turns has no known origin.
    const end = source?.completedAt;
    return end === null || (end !== undefined && DateTime.toEpochMillis(end) >= writtenAt(handoff));
  });
}

/** A handoff joins the post whose turn was running when its text was written. */
function attachSuggestions(
  view: ThreadView,
  drafts: readonly Draft[],
  handoffs: readonly RoleHandoff[],
) {
  for (const handoff of handoffs) {
    const source = writingRun(view, handoff);
    if (!source) continue;
    drafts
      .findLast(
        ({ message, runs }) => isBy(message.createdAt, writtenAt(handoff)) && runs.includes(source),
      )
      ?.suggestions.push(handoff);
  }
}

/** A queued message that was withdrawn, or moved into the running turn, leaves such a run behind. */
const neverRan = ({ run }: RunRecords) => run.status === "cancelled" && run.startedAt === null;

const lastRun = (runs: readonly RunRecords[]) =>
  runs.findLast((records) => !neverRan(records)) ?? runs.at(-1)!;

function statusOf(runs: readonly RunRecords[]): StudioPost["status"] {
  const statuses = runs.map(({ run }) => run.status);
  if (statuses.some((status) => ["starting", "running", "waiting"].includes(status))) {
    return "working";
  }
  if (statuses.some((status) => status === "queued" || status === "preparing")) return "pending";
  const last = lastRun(runs).run.status;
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

export function savedDesigns(view: ThreadView, runs: readonly RunRecords[]) {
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

/** A steered message shares its run with the one before it, and the run's end is the later one's. */
function repliedAt({ runs, reply }: Draft, view: ThreadView, later: readonly Draft[]) {
  const own = runs.filter(
    (records) => !neverRan(records) && !later.some((draft) => draft.runs.includes(records)),
  );
  const ids = new Set<RunId | null>(own.map(({ run }) => run.id));
  const times = [
    ...(reply ? [DateTime.toEpochMillis(reply.message.createdAt)] : []),
    ...own.flatMap(({ run }) => (run.completedAt ? DateTime.toEpochMillis(run.completedAt) : [])),
    ...view.snapshots.flatMap(({ runId, createdAt }) =>
      ids.has(runId) ? Date.parse(createdAt) : [],
    ),
  ];
  return times.length === 0
    ? undefined
    : DateTime.formatIso(DateTime.makeUnsafe(Math.max(...times)));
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

/** The notes a person or handoff attached, without any role's working memory. */
export const noteIdsOf = ({ context }: OrchestrationV2ConversationMessage) =>
  (
    context?.roleHandoff?.notes.map(({ id }) => id) ??
    context?.knowledge?.include.slice(0, context.knowledge.explicitCount) ??
    []
  ).filter((id) => !isRoleMemoryNote(id));

/** A picture may name everything on the screen it shows, and every update carries the whole room. */
function postAttachment(attachment: ChatAttachment): ChatAttachment {
  if (attachment.type !== "image" || !("source" in attachment)) return attachment;
  const { source: _, ...picture } = attachment;
  return picture;
}

function toPost(
  draft: Draft,
  later: readonly Draft[],
  binding: RoleBinding,
  roleName: string,
  view: ThreadView,
  sources: ReadonlyMap<ThreadId, RoleBinding>,
): StudioPost {
  const { message, sender, runs, reply, suggestions } = draft;
  const handoff = message.context?.roleHandoff;
  const source = handoff && sources.get(handoff.sourceThreadId);
  const noteIds = noteIdsOf(message);
  const status = statusOf(runs);
  const last = lastRun(runs);
  const replyAt = repliedAt(draft, view, later);
  const finishedAt = status === "completed" || status === "failed" ? last.run.completedAt : null;
  const failure =
    status === "failed" ? last.items.findLast((item) => item.type === "error") : undefined;
  const sourceRoleId = handoff?.sourceRoleId ?? sender;
  const author = handoff ? (handoff.origin ?? "agent") : sender === undefined ? "human" : "agent";
  const designs = savedDesigns(view, runs);
  const files = changedFiles(runs);
  const specVersion = writtenSpec(view, runs) ?? handoff?.receiptSpecVersion;
  return {
    id: message.id,
    threadId: message.threadId,
    messageId: message.id,
    roleId: binding.roleId,
    roleName,
    author,
    // A handoff's own text also holds the review steps its agent reads.
    text: handoff?.summary ?? stripAttachmentOnlyBootstrapPrompt(message.text),
    createdAt: DateTime.formatIso(message.createdAt),
    status,
    runId: last.run.id,
    ...(handoff && { handoffId: handoff.handoffId }),
    ...(handoff?.autoApproved && { autoApproved: true }),
    ...(handoff?.commitSha && { commitSha: handoff.commitSha }),
    ...(handoff?.receiptId && { receiptId: handoff.receiptId }),
    ...(handoff?.receiptLeadId && { receiptLeadId: handoff.receiptLeadId }),
    ...(sourceRoleId !== undefined && { sourceRoleId }),
    ...(source && isSharedAt(source, message.createdAt) && { sourceThreadId: source.threadId }),
    ...(message.attachments.length > 0 && {
      attachments: message.attachments.map(postAttachment),
    }),
    ...(noteIds.length > 0 && { noteIds }),
    ...(reply && { reply: reply.message.text }),
    ...(replyAt !== undefined && { replyAt }),
    ...(finishedAt && { finishedAt: DateTime.formatIso(finishedAt) }),
    ...(failure && { error: failure.failure.message }),
    ...(designs.length > 0 && { designs }),
    ...(files.length > 0 && { files }),
    ...(specVersion !== undefined && { specVersion }),
    ...(suggestions.length > 0 && { suggestions }),
  };
}

/** The posts still at work and those with the newest activity, in the order they were sent. */
function newestPosts(posts: readonly StudioPost[]) {
  const kept: StudioPost[] = [];
  let length = 0;
  const newest = posts.toSorted(
    (a, b) =>
      Number(b.status === "working") - Number(a.status === "working") ||
      (b.replyAt ?? b.createdAt).localeCompare(a.replyAt ?? a.createdAt) ||
      b.id.localeCompare(a.id),
  );
  for (const post of newest.slice(0, POST_LIMIT)) {
    length += post.text.length + (post.reply?.length ?? 0);
    if (kept.length > 0 && length > TEXT_LIMIT) break;
    kept.push(post);
  }
  return kept.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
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
      const answer = item.type === "assistant_message" && item.parentItemId === null;
      return saved || answer || item.type === "error" || item.type === "system_notice"
        ? { runId: item.runId, designs: saved }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Codex saves a message only once it is whole. Until then, or if it is cut off, the answer is only an
 * item, which is what the role's own chat shows. An item inside another belongs to that work, not to
 * the role.
 */
export function withUnsavedAnswers(
  messages: readonly OrchestrationV2ConversationMessage[],
  items: readonly OrchestrationV2TurnItem[],
) {
  const saved = new Set(messages.map(({ id }) => id));
  const unsaved = items.flatMap((item): OrchestrationV2ConversationMessage[] =>
    item.type === "assistant_message" && item.parentItemId === null && !saved.has(item.messageId)
      ? [
          {
            id: item.messageId,
            threadId: item.threadId,
            runId: item.runId,
            nodeId: item.nodeId,
            createdBy: "agent",
            creationSource: "provider",
            role: "assistant",
            text: item.text,
            attachments: [],
            streaming: false,
            createdAt: item.startedAt ?? item.updatedAt,
            updatedAt: item.updatedAt,
          },
        ]
      : [],
  );
  return unsaved.length === 0
    ? messages
    : [...messages, ...unsaved].sort(
        (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
      );
}

/** Reading a state can set up an empty design, so a chat without one is only looked up. */
export const readSnapshots = Effect.fn("StudioProjection.readSnapshots")(function* (
  designs: Dependencies["designs"],
  threadId: ThreadId,
) {
  const index = yield* designs.snapshotIndex(threadId);
  if (!index?.ids.size) return [];
  const state: DesignState = yield* designs.state(threadId);
  return state.snapshots;
}, Effect.mapError(unreadable));

/** One timeline of every chat a role's team shares. Private chats never reach it. */
export function makeStudioProjection({ store, threads, tickets, designs }: Dependencies) {
  /** Null when the thread was deleted or left this project after the team was read. */
  const readRuns = Effect.fn("StudioProjection.readRuns")(
    function* (projectId: StudioRoomInput["projectId"], threadId: ThreadId, runIds?: Set<RunId>) {
      const target = { projectId, threadId };
      const { thread, runs } = yield* threads.getProjectThreadRecords(
        target,
        ["runs"],
        runIds === undefined
          ? { latestRunLimit: RUN_LIMIT, runStatuses: ACTIVE_RUN_STATUSES }
          : { runIds: [...runIds] },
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
      const unsaved = runs.filter(({ status }) => UNSAVED_ANSWER_STATUSES.has(status));
      const answers =
        unsaved.length === 0
          ? []
          : (yield* threads.getProjectThreadRecords(target, ["turnItems"], {
              turnItemRunIds: unsaved.map(({ id }) => id),
              turnItemTypes: ["assistant_message"],
            })).turnItems;
      const messagesByRun = Map.groupBy(
        withUnsavedAnswers(messages, answers),
        ({ runId }) => runId,
      );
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
      .slice(RUN_LIMIT)
      .filter((records) => !isActive(records));
    for (const { run } of extra) view.runs.delete(run.id);

    if (!saved || dirty?.designs) view.snapshots = yield* readSnapshots(designs, threadId);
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

    /** Older messages name a verified task without its spec version. Looked up once, if shown. */
    const withReceiptSpec = Effect.fn("StudioProjection.withReceiptSpec")(function* (
      post: StudioPost,
      sourceThreadId: ThreadId | undefined,
    ) {
      const { handoffId } = post;
      if (!post.receiptId || post.specVersion || !handoffId || !sourceThreadId) return post;
      if (!receiptSpecs.has(handoffId)) {
        const version = yield* store
          .handoffForDecision({
            projectId,
            threadId: sourceThreadId,
            handoffId,
            decision: "approve",
          })
          .pipe(
            Effect.map(({ receiptSpecVersion }) => receiptSpecVersion),
            Effect.orElseSucceed(() => undefined),
          );
        receiptSpecs.set(handoffId, version);
      }
      const specVersion = receiptSpecs.get(handoffId);
      return specVersion === undefined ? post : { ...post, specVersion };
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
      const sources = new Map(team.bindings.map((item) => [item.threadId, item]));
      const chats = bindings.flatMap((binding) => {
        const view = views.get(binding.threadId);
        return view ? [{ binding, view, drafts: draftPosts(view, roleOf, binding, sources) }] : [];
      });
      // Delivery saves the message before the handoff's status, so its card must not ask again.
      const delivered = new Set(
        chats.flatMap(({ drafts }) =>
          drafts.flatMap(({ message }) => {
            const handoff = message.context?.roleHandoff;
            return handoff?.autoApproved ? [handoff.handoffId] : [];
          }),
        ),
      );
      const waiting: RoleHandoff[] = [];
      const posts: StudioPost[] = [];
      for (const { binding, view, drafts } of chats) {
        const undelivered = (pending.get(binding.threadId) ?? []).filter(
          ({ id }) => !delivered.has(id),
        );
        const shared = sharedHandoffs(view, binding, undelivered);
        waiting.push(...shared);
        attachSuggestions(view, drafts, shared);
        const name = names.get(binding.roleId) ?? binding.roleId;
        for (const [index, draft] of drafts.entries()) {
          posts.push(toPost(draft, drafts.slice(index + 1), binding, name, view, sources));
        }
      }
      const sourceOf = new Map(
        chats.flatMap(({ drafts }) =>
          drafts.map(
            ({ message }) => [message.id, message.context?.roleHandoff?.sourceThreadId] as const,
          ),
        ),
      );
      const shownPosts = yield* Effect.forEach(newestPosts(posts), (post) =>
        withReceiptSpec(post, sourceOf.get(post.messageId)),
      );
      const carried = new Set(
        shownPosts.flatMap(({ suggestions }) => suggestions?.map(({ id }) => id) ?? []),
      );
      const pendingHandoffs = waiting.filter(({ id }) => !carried.has(id));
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
