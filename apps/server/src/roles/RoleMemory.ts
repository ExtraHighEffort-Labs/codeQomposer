import {
  knowledgeRoleMemoryNoteId,
  type MessageId,
  type ModelSelection,
  type ProjectId,
  type ProjectRole,
  ROLE_MEMORY_LIMIT,
  RoleError,
  type RoleHandoff,
  type RoleMemory as Memory,
  type RoleMemoryRefresh,
  type RoleRef,
  type SaveRoleMemoryInput,
  type ServerSettings as Settings,
  type ThreadId,
} from "@t3tools/contracts";
import { makeKeyedCoalescingWorker } from "@t3tools/shared/KeyedCoalescingWorker";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { hash } from "../knowledge/KnowledgeScope.ts";
import {
  contextBoundaryOrdinal,
  isScheduledFreshRun,
} from "../orchestration-v2/contextBoundary.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as HelperUsageLedger from "../usage/HelperUsageLedger.ts";
import * as RoleFiles from "./RoleFiles.ts";
import { activeItems, type MemoryItems, mergeMemory } from "./RoleMemoryMerge.ts";
import { makeSeenNotes } from "./RoleMemorySeen.ts";
import { fitTranscript, handoffLine, markedItems, transcriptOf } from "./RoleMemoryTranscript.ts";
import * as RoleStore from "./RoleStore.ts";

export interface MemoryPass {
  readonly role: ProjectRole;
  readonly threadId: ThreadId;
  readonly trigger: "handoff" | "compaction" | "manual";
  readonly handoff?: RoleHandoff;
}

/** A role's own working memory: a Markdown note its user can edit and its agent reads each turn. */
export class RoleMemory extends Context.Service<
  RoleMemory,
  {
    readonly read: (input: RoleRef) => Effect.Effect<Memory, RoleError>;
    readonly changes: (input: RoleRef) => Stream.Stream<Memory, RoleError>;
    /** A person's edit. Fails when the note changed since `expectedRevision`. */
    readonly save: (input: SaveRoleMemoryInput) => Effect.Effect<Memory, RoleError>;
    /** Reads the chat since the last pass and merges what lasts into the note. */
    readonly refresh: (pass: MemoryPass) => Effect.Effect<RoleMemoryRefresh, RoleError>;
    /** Starts the same pass in the background. Never waits or fails, so no turn depends on it. */
    readonly capture: (pass: MemoryPass) => Effect.Effect<void>;
  }
>()("t3/roles/RoleMemory") {}

const RESPONSE_TIMEOUT = "45 seconds";
// A provider that never starts must not hold up every later pass.
const REQUEST_TIMEOUT = "90 seconds";
const WRITE_TRIES = 3;
const RECENT_RUNS_READ = 40;
const MAX_REMEMBERED = 512;
const READABLE_RUNS: ReadonlySet<string> = new Set([
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
]);

interface Job {
  readonly projectId: ProjectId;
  readonly roleId: string;
  readonly threadId: ThreadId;
  readonly manual: boolean;
  readonly handoffs: readonly RoleHandoff[];
}

const isRoleError = Schema.is(RoleError);
const refuse = (message: string) => new RoleError({ message });
const unreadableChat = () => refuse("Could not read this role's chat. Retry the request.");
const tooLong = () =>
  refuse(
    `This role's memory is over ${ROLE_MEMORY_LIMIT.toLocaleString("en-US")} characters. Shorten it first.`,
  );

const full = () =>
  refuse(
    "This role's memory is full, so nothing new was saved. Shorten it in the Role panel, then refresh again.",
  );

/** Spacing alone does not change what a model was told. */
const wording = (file: { readonly content: string } | null) =>
  (file?.content ?? "").replace(/\s+/g, " ").trim();

const setBounded = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= MAX_REMEMBERED) break;
    map.delete(oldest);
  }
};

const isStrict = ({ projectSettingsOverrides }: Settings, projectId: ProjectId) =>
  Object.hasOwn(projectSettingsOverrides, projectId) &&
  projectSettingsOverrides[projectId]?.knowledge?.policy === "strict";

const toJob = ({ role, threadId, trigger, handoff }: MemoryPass): Job => ({
  projectId: role.projectId,
  roleId: role.id,
  threadId,
  manual: trigger === "manual",
  handoffs: handoff ? [handoff] : [],
});

const make = Effect.gen(function* () {
  const files = yield* RoleFiles.RoleFiles;
  const store = yield* RoleStore.RoleStore;
  const index = yield* KnowledgeIndex.KnowledgeIndex;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const locks = yield* KeyedLock.make<string>();
  // Only what a model already read. A restart reads recent messages again, which adds nothing twice.
  const readByModel = new Map<ThreadId, ReadonlySet<MessageId>>();
  const openSeen = yield* makeSeenNotes;

  const readSettings = serverSettings.getSettings.pipe(
    Effect.mapError(() => refuse("Could not read the settings. Retry the request.")),
  );
  const readFile = ({ projectId, roleId }: RoleRef) =>
    files.readMemory({ projectId, slug: roleId });

  const requireRole = Effect.fn("RoleMemory.requireRole")(function* ({
    projectId,
    roleId,
  }: RoleRef) {
    const { roles } = yield* store.team({ projectId });
    const role = roles.find(({ id }) => id === roleId);
    return role ?? (yield* refuse("This role is not in this project."));
  });

  const load = Effect.fn("RoleMemory.load")(function* ({ projectId, roleId }: RoleRef) {
    const settings = yield* readSettings;
    const file = yield* readFile({ projectId, roleId });
    return {
      projectId,
      roleId,
      path: knowledgeRoleMemoryNoteId(roleId),
      content: file?.content ?? "",
      revision: file ? hash(file.content) : null,
      updatedAt: file ? DateTime.formatIso(DateTime.makeUnsafe(file.modifiedAt)) : null,
      automatic: !isStrict(settings, projectId),
    } satisfies Memory;
  });

  const read = Effect.fn("RoleMemory.read")(function* (input: RoleRef) {
    yield* requireRole(input);
    return yield* load(input);
  });

  const changes = (input: RoleRef) =>
    Stream.unwrap(
      requireRole(input).pipe(
        Effect.map(() =>
          Stream.merge(
            // The index also reports app writes while the project's built-in notes are off.
            index.changes({ projectId: input.projectId }).pipe(
              Stream.map(() => undefined),
              Stream.retry(Schedule.spaced("5 seconds")),
              Stream.mapError(() => refuse("Could not watch this role's memory.")),
            ),
            serverSettings.streamChanges.pipe(Stream.map(() => undefined)),
          ).pipe(
            Stream.mapEffect(() => load(input)),
            Stream.changes,
          ),
        ),
      ),
    );

  const save = Effect.fn("RoleMemory.save")(function* (input: SaveRoleMemoryInput) {
    const { projectId, roleId, content, expectedRevision } = input;
    const role = yield* requireRole(input);
    if (role.archived) return yield* refuse("This role is archived. Restore it first.");
    const live = yield* readFile(input);
    // The same text already in place is this save, sent again after its answer was lost.
    if ((live ? hash(live.content) : null) !== expectedRevision && live?.content !== content) {
      return yield* refuse(
        "This role's memory changed elsewhere. Review the latest version before saving.",
      );
    }
    yield* files.writeMemory({ projectId, slug: roleId, before: live?.content ?? null, content });
    return yield* load({ projectId, roleId });
  }, Effect.uninterruptible);

  /** What the pass may still use, or null once the chat, role or settings no longer allow it. */
  const permit = Effect.fn("RoleMemory.permit")(function* (job: Job) {
    const { projectId, threadId } = job;
    // A deleted chat or project, or a chat in another project, has no role here.
    const role = yield* store.forThread({ projectId, threadId });
    const thread = yield* projections.findThread(threadId).pipe(Effect.mapError(unreadableChat));
    const settings = yield* readSettings;
    const automatic =
      settings.features.roles && role?.autoRefreshMemory && !isStrict(settings, projectId);
    if (
      role?.id !== job.roleId ||
      role.archived ||
      !thread ||
      (thread.handoff !== undefined && thread.handoff.state !== "failed") ||
      (!job.manual && !automatic)
    ) {
      return null;
    }
    const { textGenerationModelSelection: modelSelection } = resolveProjectSettings(
      settings,
      projectId,
    ).settings;
    return {
      name: role.name,
      modelSelection,
      generator: settings.textGenerators[modelSelection.instanceId],
    };
  });

  const readChat = Effect.fn("RoleMemory.readChat")(
    function* (threadId: ThreadId) {
      const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: runs.flatMap((run) => (run.freshContext === true ? [run.id] : [])),
        turnItemTypes: ["user_message"],
      });
      const boundary = contextBoundaryOrdinal({ runs, turnItems });
      const recent = runs
        .filter(
          (run) =>
            READABLE_RUNS.has(run.status) &&
            run.ordinal >= boundary &&
            !isScheduledFreshRun(run, turnItems),
        )
        .slice(-RECENT_RUNS_READ);
      const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
        messageRunIds: recent.map(({ id }) => id),
        messageRoles: ["user", "assistant"],
      });
      const project = yield* projects.get(thread.projectId);
      if (Option.isNone(project)) return yield* unreadableChat();
      // Storage cleanup removes worktrees but keeps the path.
      const { worktreePath } = thread;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      return {
        thread,
        messages: transcriptOf(recent, messages),
        cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
      };
    },
    Effect.mapError((error) => (isRoleError(error) ? error : unreadableChat())),
  );

  /** The model's items, or undefined when it gave no usable answer. */
  const ask = Effect.fn("RoleMemory.ask")(function* (
    job: Job,
    input: Omit<TextGeneration.RoleMemoryGenerationInput, "responseTimeout">,
    allowed: Effect.Effect<boolean>,
  ) {
    const { generateRoleMemory } = textGeneration;
    if (generateRoleMemory === undefined) return undefined;
    const answer = yield* generateRoleMemory({ ...input, responseTimeout: RESPONSE_TIMEOUT }).pipe(
      Effect.provideService(HelperUsageLedger.HelperUsageScope, {
        threadId: job.threadId,
        projectId: job.projectId,
      }),
      Effect.provideService(TextGenerators.SendCheck, allowed),
      Effect.timeoutOption(REQUEST_TIMEOUT),
      Effect.exit,
    );
    if (Exit.isSuccess(answer) && Option.isSome(answer.value)) return answer.value.value;
    yield* Effect.logWarning("Role memory model gave no answer", {
      projectId: job.projectId,
      roleId: job.roleId,
      provider: input.modelSelection.instanceId,
      timedOut: Exit.isSuccess(answer),
    });
    return undefined;
  });

  const roleKey = ({ projectId, roleId }: Job) => JSON.stringify([projectId, roleId]);

  /** Null when the pass is no longer allowed, or when automatic work must leave the note alone. */
  const run = Effect.fn("RoleMemory.run")(function* (
    job: Job,
  ): Effect.fn.Return<RoleMemoryRefresh | null, RoleError> {
    const { projectId, roleId, threadId, manual, handoffs } = job;
    const permitted = yield* permit(job);
    if (!permitted) return null;
    const allowed = permit(job).pipe(
      Effect.map((now) => Equal.equals(now, permitted)),
      Effect.orElseSucceed(() => false),
    );
    const readNote = Effect.gen(function* () {
      const file = yield* readFile({ projectId, roleId });
      if ((file?.content.length ?? 0) <= ROLE_MEMORY_LIMIT) return { file };
      return manual ? yield* tooLong() : null;
    });
    let note = yield* readNote;
    if (!note) return null;

    const { thread, messages, cwd } = yield* readChat(threadId);
    // Someone who emptied the note and asks for a refresh wants it rebuilt.
    const seen = yield* openSeen({ projectId, roleId });
    if ((yield* seen.inspect(note.file?.content ?? "")).emptied && manual) {
      seen.forget();
      readByModel.delete(threadId);
    }
    const known = readByModel.get(threadId);
    const unread = known ? messages.filter(({ id }) => !known.has(id)) : messages;
    if (unread.length === 0 && handoffs.length === 0) {
      return { status: "unchanged", source: "model" };
    }
    const transcript = fitTranscript(unread);
    const sent = new Set(transcript.map(({ id }) => id));
    // Messages left out of an earlier pass are older than the active work it saved.
    const outdated =
      handoffs.length === 0 &&
      messages.findLastIndex(({ id }) => sent.has(id)) <
        messages.findLastIndex(({ id }) => known?.has(id));
    const modelSelection: ModelSelection = permitted.modelSelection;
    const askAbout = (memory: string) =>
      ask(
        job,
        {
          cwd,
          role: permitted.name,
          memory,
          ...(handoffs.length > 0
            ? {
                handoff: handoffs
                  .map((handoff) => handoffLine({ id: roleId }, handoff, 1_800))
                  .join("\n"),
              }
            : {}),
          messages: transcript.map(({ role, text }) => ({ role, text })),
          modelSelection,
          projectId,
        },
        allowed,
      ).pipe(
        Effect.map((answer) =>
          answer && outdated ? { ...answer, active: [], finished: [] } : answer,
        ),
      );
    if (!(yield* allowed)) return null;
    let answer: MemoryItems | undefined = yield* askAbout(note.file?.content ?? "");

    for (let attempt = 1; ; attempt++) {
      const live = yield* readNote;
      if (!live) return null;
      const before = live.file?.content ?? null;
      const { isErased } = yield* seen.inspect(before ?? "");
      if (answer && wording(live.file) !== wording(note.file)) {
        if (!(yield* allowed)) return null;
        note = live;
        if (attempt < WRITE_TRIES) {
          answer = yield* askAbout(before ?? "");
          continue;
        }
        // An answer about other text cannot be trusted, so only what is certain is added.
        answer = undefined;
      }
      const items =
        answer ??
        markedItems({
          role: { id: roleId },
          messages: transcript,
          handoffs,
          thread,
          active: activeItems(before ?? ""),
        });
      const { content, omitted } = mergeMemory(before ?? "", items, isErased);
      if (!(yield* allowed)) return null;
      const changed = content !== (before ?? "");
      if (changed) {
        const written = yield* files
          .writeMemory({ projectId, slug: roleId, before, content })
          .pipe(Effect.result);
        if (written._tag === "Failure") {
          if (attempt < WRITE_TRIES) continue;
          return yield* written.failure;
        }
        yield* seen.wrote(content);
      } else if (omitted > 0 && manual) {
        return yield* full();
      }
      // What did not fit is read again once there is room.
      if (answer && omitted === 0) {
        const read = messages.filter(({ id }) => known?.has(id) || sent.has(id));
        setBounded(readByModel, threadId, new Set(read.map(({ id }) => id)));
      }
      return { status: changed ? "updated" : "unchanged", source: answer ? "model" : "fallback" };
    }
  });

  const chatKey = ({ projectId, roleId, threadId }: Job) =>
    JSON.stringify([projectId, roleId, threadId]);
  const pass = (job: Job) => locks.withLock(roleKey(job), run(job));

  const worker = yield* makeKeyedCoalescingWorker<string, Job, never, never>({
    merge: (current, next) => ({ ...next, handoffs: [...current.handoffs, ...next.handoffs] }),
    process: (_key, job) =>
      pass(job).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.void;
          const error = Cause.squash(cause);
          // Other errors can quote the conversation.
          return Effect.logWarning("Role memory was not updated", {
            projectId: job.projectId,
            roleId: job.roleId,
            reason: isRoleError(error) ? error.message : "Unexpected failure",
          });
        }),
        Effect.asVoid,
      ),
  });

  const refresh = Effect.fn("RoleMemory.refresh")(function* (input: MemoryPass) {
    const result = yield* pass(toJob({ ...input, trigger: "manual" }));
    return (
      result ??
      (yield* refuse("This role, its chat or its settings changed. Check them and refresh again."))
    );
  });

  const capture = Effect.fn("RoleMemory.capture")(function* (input: MemoryPass) {
    if (!input.role.autoRefreshMemory || input.role.archived) return;
    const job = { ...toJob(input), manual: false };
    yield* worker.enqueue(chatKey(job), job);
  });

  return RoleMemory.of({ read, changes, save, refresh, capture });
});

export const layer = Layer.effect(RoleMemory, make);
