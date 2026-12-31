import {
  CommandId,
  type DecideRoleHandoffInput,
  type DesignSnapshot,
  type DesignSnapshotId,
  hasKnowledgeMapping,
  hasKnowledgeWriteMapping,
  isDelegatedAppThread,
  isListedThreadLineage,
  isRuntimeModeAbove,
  isSwarmOpen,
  isTicketSettled,
  knowledgeCitation,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  type ResetRoleChatInput,
  type RestoreRoleChatInput,
  RoleError,
  type RoleHandoff,
  type RoleMemoryRefresh,
  type RoleOpenInput,
  type RoleThreadRef,
  resolveStudioRecipient,
  type StudioRoomInput,
  type StudioRoomState,
  type StudioSendInput,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { requestsDispatchHold, swarmRequest } from "@t3tools/shared/swarmDispatch";
import { resolveRoleModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";

import { DesignPictures } from "../design/DesignPictures.ts";
import { DesignSandbox } from "../design/DesignSandbox.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import { McpGateway } from "../mcp/McpGateway.ts";
import { isLiveLead } from "../mcp/ticketAccess.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import { MessageTargetCheck } from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadMoveLock from "../project/ThreadMoveLock.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as RoleMemory from "./RoleMemory.ts";
import * as RoleStore from "./RoleStore.ts";
import * as StudioDispatch from "./StudioDispatch.ts";
import { makeStudioProjection } from "./StudioProjection.ts";

export class RoleService extends Context.Service<
  RoleService,
  {
    readonly save: RoleStore.RoleStore["Service"]["save"];
    readonly archive: RoleStore.RoleStore["Service"]["archive"];
    /** The role's one chat, started with the role's defaults when it has none. */
    readonly open: (input: RoleOpenInput) => Effect.Effect<ThreadId, RoleError>;
    /** Archives the role's chat and starts a clean one. The old chat returns if that fails. */
    readonly resetChat: (input: ResetRoleChatInput) => Effect.Effect<ThreadId, RoleError>;
    /** Makes an earlier chat the role's chat again. A replaced chat nobody used is discarded. */
    readonly restoreChat: (input: RestoreRoleChatInput) => Effect.Effect<ThreadId, RoleError>;
    /** Saves a proposal for a person to review. Nothing is sent. */
    readonly propose: (
      input: ProposeRoleHandoffInput,
      origin: RoleHandoff["origin"],
    ) => Effect.Effect<RoleHandoff, RoleError>;
    /** A person's decision. Agents must never reach this. Repeating a decision returns its result. */
    readonly decide: (input: DecideRoleHandoffInput) => Effect.Effect<RoleHandoff, RoleError>;
    /** Updates the role's memory from this chat, even when automatic updates are off. */
    readonly refreshMemory: (input: RoleThreadRef) => Effect.Effect<RoleMemoryRefresh, RoleError>;
    /** `refreshMemory` for clients that predate role memory. */
    readonly refresh: (input: RoleThreadRef) => Effect.Effect<void, RoleError>;
    readonly studioChanges: (input: StudioRoomInput) => Stream.Stream<StudioRoomState, RoleError>;
    /**
     * Sends a person's post to one role's Studio Room chat, never the role's own chat. Repeating a
     * request returns the chat that already has it.
     */
    readonly studioSend: (input: StudioSendInput) => Effect.Effect<ThreadId, RoleError>;
  }
>()("t3/roles/RoleService") {}

const REVIEW_NOTES = "Review the project Knowledge notes this work relies on.";
const PROPOSE_EDITS =
  "If one is out of date, propose an edit. Do not add a note that repeats an existing one.";
const REPORT_EDITS = "You cannot edit notes here, so say which are out of date and why.";

const refuse = (message: string) => new RoleError({ message });
const unreadable = () => refuse("Could not read this project's threads. Retry the request.");

const closedSource = () => refuse("Hand off work from an open thread in this project.");
const privateMemory = () =>
  refuse("A role's working memory stays with that role. Put what matters in the summary.");
const changedChat = (role: ProjectRole) =>
  refuse(`${role.name}'s chat changed. Open the role again and retry.`);

const isMoving = ({ handoff }: OrchestrationV2ThreadShell) =>
  handoff !== undefined && handoff.state !== "failed";

/** Whether this machine can still use the chat, archived or not. */
function isKept(
  thread: OrchestrationV2ThreadShell | null,
  projectId: ProjectId,
): thread is OrchestrationV2ThreadShell {
  return (
    thread !== null &&
    thread.projectId === projectId &&
    thread.deletedAt === null &&
    !isMoving(thread) &&
    !thread.linkOrigin &&
    !isDelegatedAppThread(thread) &&
    isListedThreadLineage(thread.lineage)
  );
}

const isLive = (
  thread: OrchestrationV2ThreadShell | null,
  projectId: ProjectId,
): thread is OrchestrationV2ThreadShell => isKept(thread, projectId) && thread.archivedAt === null;

/** The most a handoff's `noteIds` holds. */
const MAX_HANDOFF_NOTES = 12;

/** Building a design changes the project, so the role must be allowed to. */
const requireBuilder = (role: ProjectRole) =>
  role.workspaceMode === "design" || role.permissionMode === "read-only"
    ? Effect.fail(
        refuse(`${role.name} can't change this project. Choose a role that can write code.`),
      )
    : Effect.void;

function designLine({ number, name, source }: DesignSnapshot, sender: string) {
  const renumbered = source !== undefined && source.number !== number;
  return `- Design: D${number}${name === undefined ? "" : ` ${JSON.stringify(name)}`}${renumbered ? ` (D${source.number} in @${sender}'s chat)` : ""}`;
}

function handoffText(
  handoff: RoleHandoff,
  source: string,
  review: string | null,
  design: DesignSnapshot | null,
) {
  const evidence = [
    ...(design ? [designLine(design, source)] : []),
    ...(handoff.commitSha ? [`- Commit: ${handoff.commitSha}`] : []),
    ...(handoff.receiptId && handoff.receiptSpecVersion
      ? [
          `- Verified Swarm task: ${handoff.receiptId} (source spec v${handoff.receiptSpecVersion})` +
            (handoff.receiptLeadTitle ? ` · ${handoff.receiptLeadTitle}` : ""),
        ]
      : []),
    ...(handoff.noteIds ?? []).map((id) => `- Note: ${knowledgeCitation(id)} (${id})`),
  ];
  return [
    `Handoff from @${source}`,
    handoff.summary,
    ...(evidence.length > 0 ? [["Evidence:", ...evidence].join("\n")] : []),
    ...(review ? [`Before you finish: ${review}`] : []),
  ].join("\n\n");
}

const make = Effect.gen(function* () {
  const store = yield* RoleStore.RoleStore;
  const memory = yield* RoleMemory.RoleMemory;
  const gateway = yield* McpGateway;
  const projections = yield* ProjectionStoreV2;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const vault = yield* KnowledgeVaultService.KnowledgeVaultService;
  const tickets = yield* TicketStore.TicketStore;
  const designs = yield* DesignSandbox;
  const pictures = yield* DesignPictures;
  // Two clicks must not start two chats or deliver one handoff twice.
  const locks = yield* KeyedLock.make<ProjectId>();
  const moves = yield* ThreadMoveLock.ThreadMoveLock;
  const studio = makeStudioProjection({ store, threads, tickets, designs });

  const readThread = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(unreadable));

  const readSettings = serverSettings.getSettings.pipe(
    Effect.mapError(() => refuse("Could not read the settings. Retry the request.")),
  );

  const applyPolicy = (projectId: ProjectId) =>
    readSettings.pipe(
      Effect.flatMap((settings) => gateway.rolesChanged(settings, projectId, store)),
      Effect.provideService(ProjectionStoreV2, projections),
      Effect.ignore({ log: true }),
    );
  const update =
    <A extends { readonly projectId: ProjectId }>(
      change: (input: A) => Effect.Effect<ProjectRole, RoleError>,
    ) =>
    (input: A) =>
      locks.withLock(
        input.projectId,
        change(input).pipe(
          Effect.tap(() => applyPolicy(input.projectId)),
          Effect.uninterruptible,
        ),
      );

  /** Asks only for what this thread can do. Null when the project has no Knowledge. */
  const reviewPrompt = Effect.fn("RoleService.reviewPrompt")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
  ) {
    const settings = yield* readSettings;
    if (!hasKnowledgeMapping(settings, role.projectId)) return null;
    const canEdit =
      role.permissionMode !== "read-only" &&
      thread.interactionMode !== "plan" &&
      thread.design?.mode !== "design" &&
      hasKnowledgeWriteMapping(settings, role.projectId);
    return `${REVIEW_NOTES} ${canEdit ? PROPOSE_EDITS : REPORT_EDITS}`;
  });

  const requireProject = Effect.fn("RoleService.requireProject")(function* (projectId: ProjectId) {
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(unreadable));
    if (Option.isNone(project)) return yield* refuse("This project no longer exists.");
    return project.value;
  });

  const requireRole = Effect.fn("RoleService.requireRole")(function* (
    roles: readonly ProjectRole[],
    roleId: string,
  ) {
    const role = roles.find(({ id }) => id === roleId);
    if (!role) return yield* refuse("This role is not in this project.");
    if (role.archived) return yield* refuse("This role is archived. Restore it first.");
    return role;
  });

  const activeRole = (projectId: ProjectId, roleId: string) =>
    store.team({ projectId }).pipe(Effect.flatMap(({ roles }) => requireRole(roles, roleId)));

  const launchDefaults = Effect.fn("RoleService.launchDefaults")(function* (role: ProjectRole) {
    const { projectId } = role;
    const project = yield* requireProject(projectId);
    const { settings } = resolveProjectSettings(yield* readSettings, projectId, project);
    const selection = resolveRoleModelSelection({
      explicitSelection: role.modelSelection,
      providers: yield* providers.getProviders,
      managedPolicy: serverSettings.managedPolicy,
      settings,
      projectId,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
    if (!selection) {
      return yield* refuse(`Choose a model for ${role.name} or a default model for this project.`);
    }
    // Read-only is enforced per role. The thread also starts in the lowest mode there is.
    const mode = role.permissionMode === "read-only" ? "approval-required" : role.permissionMode;
    const ceiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
    return {
      modelSelection: selection,
      runtimeMode: ceiling !== undefined && isRuntimeModeAbove(mode, ceiling) ? ceiling : mode,
      design: role.workspaceMode === "design" && settings.features.design,
    };
  });

  const launch = Effect.fn("RoleService.launch")(function* (
    role: ProjectRole,
    defaults: Effect.Success<ReturnType<typeof launchDefaults>>,
    inStudio = false,
  ) {
    const { projectId } = role;
    const id = yield* randomUuidV4;
    // No first message: the thread must belong to its role before any turn reads the role's policy.
    const { threadId } = yield* launches
      .launch({
        commandId: CommandId.make(`role-open:${id}`),
        projectId,
        title: inStudio ? `Studio · ${role.name}` : role.name,
        modelSelection: defaults.modelSelection,
        runtimeMode: defaults.runtimeMode,
        interactionMode: "default",
        ...(defaults.design ? { design: { mode: "design" as const } } : {}),
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Role chat launch failed", error._tag)),
        Effect.mapError((error) =>
          refuse(
            error._tag === "ThreadManagementProviderInstanceDisabledError"
              ? `${role.name}'s provider is off for this project. Choose another model.`
              : `Could not start a chat for ${role.name}. Retry the request.`,
          ),
        ),
      );
    const binding = { projectId, threadId, roleId: role.id };
    yield* store.bind(inStudio ? { ...binding, studio: true } : binding).pipe(
      Effect.tapError(() =>
        threads
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`role-open:${id}:discard`),
            threadId,
            onlyIfUnused: true,
          })
          .pipe(Effect.ignoreCause({ log: true })),
      ),
    );
    yield* applyPolicy(projectId);
    return threadId;
  });

  /** Every open and handoff goes through here, so a role never has two current chats. */
  const chatFor = Effect.fn("RoleService.chatFor")(function* (role: ProjectRole) {
    const { projectId, primaryThreadId: threadId } = role;
    if (threadId === null) return yield* launch(role, yield* launchDefaults(role));
    // Records a chat standing in for a missing one, so later activity elsewhere cannot replace it.
    yield* store.bind({ projectId, threadId, roleId: role.id });
    return threadId;
  });

  const open = Effect.fn("RoleService.open")(
    function* ({ projectId, roleId }: RoleOpenInput) {
      return yield* chatFor(yield* activeRole(projectId, roleId));
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const isCurrentChat = (role: ProjectRole, threadId: ThreadId, inStudio: boolean) =>
    inStudio
      ? store
          .team({ projectId: role.projectId })
          .pipe(
            Effect.map(
              ({ roles, bindings }) =>
                roles.some(({ id, archived }) => id === role.id && !archived) &&
                StudioDispatch.studioThread(bindings, role.id) === threadId,
            ),
          )
      : store
          .forThread({ projectId: role.projectId, threadId })
          .pipe(
            Effect.map(
              (bound) =>
                bound?.id === role.id && !bound.archived && bound.primaryThreadId === threadId,
            ),
          );

  const setArchived = Effect.fn("RoleService.setArchived")(function* (
    threadId: ThreadId,
    archived: boolean,
  ) {
    yield* threads.dispatch({
      type: archived ? "thread.archive" : "thread.unarchive",
      commandId: CommandId.make(`role-chat:${yield* randomUuidV4}`),
      threadId,
    });
  });

  /** Archiving a chat takes its open side chats with it. */
  const openSideChats = Effect.fn("RoleService.openSideChats")(function* (threadId: ThreadId) {
    const { contextTransfers } = yield* threads
      .getThreadRecords(threadId, ["contextTransfers"])
      .pipe(Effect.mapError(unreadable));
    const forks = contextTransfers.flatMap(({ type, sourceThreadId, targetThreadId }) =>
      type === "fork" && sourceThreadId === threadId ? [targetThreadId] : [],
    );
    const shells = yield* Effect.forEach(new Set(forks), readThread);
    return shells.filter(
      (shell): shell is OrchestrationV2ThreadShell =>
        shell !== null &&
        shell.lineage.sideChat === true &&
        shell.deletedAt === null &&
        shell.archivedAt === null,
    );
  });

  /** `who` starts the refusal, since a side chat can be the busy one. */
  const requireThreadIdle = Effect.fn("RoleService.requireThreadIdle")(function* (
    thread: OrchestrationV2ThreadShell,
    who: string,
  ) {
    if (thread.pendingRuntimeRequest !== null || (thread.pendingGuestMessageCount ?? 0) > 0) {
      return yield* refuse(`${who} is waiting for your answer. Answer it, then retry.`);
    }
    const { runs, subagents } = yield* threads
      .getThreadRecords(thread.id, ["runs", "subagents"], {
        runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
        subagentStatuses: ["idle", "pending", "running", "waiting"],
      })
      .pipe(Effect.mapError(unreadable));
    if (runs.some(ThreadManagementService.isActiveRun)) {
      return yield* refuse(`${who} is still working. Stop it or let it finish, then retry.`);
    }
    if (runs.length > 0) {
      return yield* refuse(
        `${who} has a queued message. Send it or remove it from the queue, then retry.`,
      );
    }
    // An idle app task is held in its queue. An idle provider child is finished unless it is parked.
    const delegated = subagents.some((task) =>
      task.origin === "app_owned"
        ? task.childThreadId !== null || task.remoteChild !== undefined
        : task.parked === true,
    );
    if (delegated || (thread.runningSubagentCount ?? 0) > 0) {
      return yield* refuse(
        `${who} has unfinished delegated tasks. Stop them or let them finish, then retry.`,
      );
    }
    const background = thread.pendingBackgroundTasks ?? [];
    if (background.some((task) => !isPullRequestWatchTask(task))) {
      return yield* refuse(
        `${who} has background tasks running. Stop them or let them finish, then retry.`,
      );
    }
    if (background.length > 0) {
      return yield* refuse(`${who} is watching a pull request. Stop watching it, then retry.`);
    }
  });

  /** The role's Studio Room chat, set up as the role's card says now. */
  const studioChatFor = Effect.fn("RoleService.studioChatFor")(function* (role: ProjectRole) {
    const { projectId } = role;
    const defaults = yield* launchDefaults(role);
    const { modelSelection } = defaults;
    const { bindings } = yield* store.team({ projectId });
    const current = StudioDispatch.studioThread(bindings, role.id);
    if (current === undefined) {
      return { threadId: yield* launch(role, defaults, true), modelSelection };
    }
    const thread = yield* readThread(current);
    // The caller reports a chat that closed or is moving.
    if (!isLive(thread, projectId)) return { threadId: current, modelSelection };
    const changes = StudioDispatch.cardChanges(thread, defaults);
    if (changes.length > 0) {
      // Work already under way keeps the access and mode it was sent with.
      yield* requireThreadIdle(thread, role.name);
      // Design support is checked against the chat's provider, so a new one goes first.
      const switched =
        thread.modelSelection.instanceId === modelSelection.instanceId
          ? []
          : [{ type: "thread.model-selection.set" as const, modelSelection }];
      for (const change of [...switched, ...changes]) {
        const commandId = CommandId.make(`studio-chat:${yield* randomUuidV4}`);
        yield* threads.dispatch({ ...change, commandId, threadId: current }).pipe(
          Effect.tapError((error) => Effect.logWarning("Studio chat setup failed", error._tag)),
          Effect.mapError(() =>
            refuse(`Could not apply ${role.name}'s current settings. Check its card, then retry.`),
          ),
        );
      }
    }
    return { threadId: current, modelSelection };
  });

  const requireOpenChat = Effect.fn("RoleService.requireOpenChat")(function* (
    role: ProjectRole,
    threadId: ThreadId,
    what: string,
  ) {
    const thread = yield* readThread(threadId);
    if (isLive(thread, role.projectId)) return thread;
    return yield* refuse(
      thread && isMoving(thread)
        ? `${role.name}'s chat is moving to another machine. Wait and retry.`
        : `${role.name}'s chat closed before the ${what} was sent. Retry.`,
    );
  });

  /** Archiving a chat cancels its queued messages and ends its tasks, so it must be at rest. */
  const requireIdle = Effect.fn("RoleService.requireIdle")(function* (
    role: ProjectRole,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (!thread) return yield* changedChat(role);
    if (isMoving(thread)) {
      return yield* refuse(`${role.name}'s chat is moving to another machine. Wait and retry.`);
    }
    yield* requireThreadIdle(thread, role.name);
    for (const sideChat of yield* openSideChats(threadId)) {
      yield* requireThreadIdle(sideChat, `A side chat in ${role.name}'s chat`);
    }
    const board = yield* tickets
      .read(threadId)
      .pipe(Effect.mapError(() => refuse("Could not read this role's Swarm. Retry.")));
    // A board without a spec has no plan or tasks to lose.
    if (board?.spec && isSwarmOpen(board)) {
      return yield* refuse(
        `${role.name}'s Swarm has unfinished tasks. Finish or cancel them, then retry.`,
      );
    }
    const { bindings } = yield* store.team({ projectId: role.projectId });
    if (bindings.some((binding) => binding.threadId === threadId && binding.pendingHandoffs)) {
      return yield* refuse("Approve or dismiss the handoff waiting in this chat, then retry.");
    }
  });

  const resetChat = Effect.fn("RoleService.resetChat")(
    function* ({ projectId, roleId, expectedThreadId }: ResetRoleChatInput) {
      const role = yield* activeRole(projectId, roleId);
      if (role.primaryThreadId !== expectedThreadId) return yield* changedChat(role);
      yield* requireIdle(role, expectedThreadId);
      const defaults = yield* launchDefaults(role);
      yield* store.bind({ projectId, roleId, threadId: expectedThreadId });
      yield* setArchived(expectedThreadId, true).pipe(
        Effect.tapError((error) => Effect.logWarning("Role chat reset failed", error._tag)),
        Effect.mapError(() => refuse(`Could not archive ${role.name}'s chat. Retry.`)),
      );
      return yield* launch(role, defaults).pipe(
        Effect.onError(() =>
          setArchived(expectedThreadId, false).pipe(Effect.ignoreCause({ log: true })),
        ),
      );
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  /** Discards a chat nobody used. Handoffs keep a chat even when it has no messages. */
  const retire = Effect.fn("RoleService.retire")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    const used =
      thread?.latestRunId !== null ||
      (yield* threads.getMessageCount(threadId)) > 0 ||
      (yield* store.team({ projectId, threadId })).handoffs.length > 0;
    if (used) return yield* setArchived(threadId, true);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make(`role-chat:${yield* randomUuidV4}`),
      threadId,
      onlyIfUnused: true,
    });
  });

  const restoreChat = Effect.fn("RoleService.restoreChat")(
    function* ({ projectId, roleId, threadId, expectedThreadId }: RestoreRoleChatInput) {
      const role = yield* activeRole(projectId, roleId);
      const thread = yield* readThread(threadId);
      const owner = yield* store.forThread({ projectId, threadId });
      if (owner?.id !== role.id || !isKept(thread, projectId)) {
        return yield* refuse(`This chat is no longer one of ${role.name}'s chats.`);
      }
      const { bindings } = yield* store.team({ projectId });
      if (StudioDispatch.isStudioThread(bindings, threadId)) {
        return yield* refuse(
          `This chat belongs to Studio Room, so it can't be ${role.name}'s own.`,
        );
      }
      const replaced = role.primaryThreadId;
      if (replaced === threadId) return yield* chatFor(role);
      if (replaced !== expectedThreadId) return yield* changedChat(role);
      if (replaced !== null) yield* requireIdle(role, replaced);
      const archived = thread.archivedAt !== null;
      if (archived) {
        yield* setArchived(threadId, false).pipe(
          Effect.tapError((error) => Effect.logWarning("Role chat restore failed", error._tag)),
          Effect.mapError(() => refuse(`Could not restore ${role.name}'s chat. Retry.`)),
        );
      }
      yield* store
        .bind({ projectId, threadId, roleId })
        .pipe(
          Effect.onError(() =>
            archived
              ? setArchived(threadId, true).pipe(Effect.ignoreCause({ log: true }))
              : Effect.void,
          ),
        );
      if (replaced !== null) {
        yield* retire(projectId, replaced).pipe(Effect.ignoreCause({ log: true }));
      }
      return threadId;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const checkCommit = Effect.fn("RoleService.checkCommit")(function* (
    source: OrchestrationV2ThreadShell,
    revision: string,
  ) {
    const { workspaceRoot } = yield* requireProject(source.projectId);
    const resolve = (cwd: string) => git.resolveCommit({ cwd, revision });
    const { commitSha } = yield* resolve(source.worktreePath ?? workspaceRoot).pipe(
      // The source's worktree may be gone. Its commits stay in the project's repository.
      Effect.catch(() => resolve(workspaceRoot)),
      Effect.mapError(() => refuse("This commit is not in the project's repository.")),
    );
    // Git also resolves a branch or tag whose name looks like a commit.
    if (!commitSha.toLowerCase().startsWith(revision.toLowerCase())) {
      return yield* refuse("This commit is not in the project's repository.");
    }
    return commitSha;
  });

  // Use the same live, closed and deleted Lead rules as the project's board picker.
  const sharedReceiptBoard = Effect.fn("RoleService.sharedReceiptBoard")(function* (
    projectId: ProjectId,
  ) {
    const listed = yield* tickets.listBoards(projectId);
    const leads = yield* Effect.forEach(
      listed.boards,
      (board) =>
        readThread(board.threadId).pipe(
          Effect.map(
            (lead) =>
              [
                board.threadId,
                !lead || lead.deletedAt !== null
                  ? "gone"
                  : isLiveLead(board, lead)
                    ? "live"
                    : "closed",
              ] as const,
          ),
        ),
      { concurrency: 4 },
    );
    return TicketStore.pickShared(listed, new Map(leads));
  });

  const checkReceipt = Effect.fn("RoleService.checkReceipt")(function* (
    source: OrchestrationV2ThreadShell,
    receiptId: string,
    leadId: ThreadId = source.id,
    attached?: RoleHandoff,
  ) {
    const own = leadId === source.id;
    const board = yield* (
      own || attached ? tickets.read(leadId) : sharedReceiptBoard(source.projectId)
    ).pipe(Effect.mapError(() => refuse("Could not read the Swarm. Retry the request.")));
    const lead = own
      ? source
      : board?.projectId === source.projectId && board.threadId === leadId
        ? yield* readThread(leadId)
        : null;
    const ticket =
      board?.projectId === source.projectId &&
      board.threadId === leadId &&
      isLive(lead, source.projectId)
        ? board.tickets.find(({ id }) => id === receiptId)
        : undefined;
    if (
      !board?.spec ||
      !ticket?.verification ||
      !isTicketSettled(board.spec.version, ticket) ||
      (attached &&
        (attached.receiptSpecVersion !== board.spec.version ||
          attached.commitSha !== ticket.verification.headSha))
    ) {
      return yield* refuse(
        attached
          ? "Swarm verification changed or is missing. Dismiss this handoff and attach the verified task again."
          : "Use a verified task ID from this thread's Swarm (for example, T-1).",
      );
    }
    const title = lead?.title
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim()
      .slice(0, 120)
      .toWellFormed();
    return {
      receiptId,
      ...(!own && { receiptLeadId: leadId }),
      ...(!own && title && { receiptLeadTitle: title }),
      receiptSpecVersion: board.spec.version,
      commitSha: ticket.verification.headSha,
    };
  });

  /** The design's note in Knowledge, or null where there is none. */
  const checkDesign = Effect.fn("RoleService.checkDesign")(function* (
    { projectId, threadId, targetRoleId }: ProposeRoleHandoffInput,
    snapshotId: DesignSnapshotId,
    origin: RoleHandoff["origin"],
  ) {
    if (origin !== "human") return yield* refuse("Only a person can start building a design.");
    yield* requireBuilder(yield* activeRole(projectId, targetRoleId));
    const index = yield* designs
      .snapshotIndex(threadId)
      .pipe(Effect.mapError(({ message }) => refuse(message)));
    if (!index?.ids.has(snapshotId)) return yield* refuse("That saved design no longer exists.");
    return yield* designs.ensureKnowledgeNote({ projectId, threadId, snapshotId });
  });

  /** Marks a design approved once its builder has it. The build no longer depends on this. */
  const approveDesign = Effect.fn("RoleService.approveDesign")(function* (
    threadId: ThreadId,
    snapshotId: DesignSnapshotId | undefined,
  ) {
    if (snapshotId === undefined) return;
    yield* designs
      .setReference({ threadId, snapshotId })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("A sent design could not be marked approved.", { cause }),
        ),
      );
  });

  /** Compare follows the chat's latest design, so a queued one would change what it shows now. */
  const requireBuilderIdle = Effect.fn("RoleService.requireBuilderIdle")(function* (
    role: ProjectRole,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (thread) yield* requireThreadIdle(thread, role.name);
  });

  const propose = Effect.fn("RoleService.propose")(function* (
    input: ProposeRoleHandoffInput,
    origin: RoleHandoff["origin"],
  ) {
    const { projectId, threadId, receiptId } = input;
    const source = yield* readThread(threadId);
    if (!isLive(source, projectId)) return yield* closedSource();
    const verified =
      receiptId === undefined
        ? undefined
        : yield* checkReceipt(source, receiptId, input.receiptLeadId);
    const requested =
      input.commitSha === undefined ? undefined : yield* checkCommit(source, input.commitSha);
    if (verified && requested && verified.commitSha !== requested) {
      return yield* refuse("This task was verified on a different commit.");
    }
    const noteIds = Array.from(new Set(input.noteIds));
    yield* Effect.forEach(
      noteIds,
      Effect.fnUntraced(function* (noteId) {
        if (RoleStore.isRoleMemoryNote(noteId)) return yield* privateMemory();
        const { note } = yield* vault
          .read({ projectId, noteId })
          .pipe(Effect.mapError(() => refuse("A cited note is not in this project's Knowledge.")));
        if (note.roleMemory !== undefined) return yield* privateMemory();
      }),
      { discard: true },
    );
    const { designSnapshotId } = input;
    if (designSnapshotId !== undefined) {
      const noteId = yield* checkDesign(input, designSnapshotId, origin);
      if (noteId !== null && !noteIds.includes(noteId)) {
        if (noteIds.length >= MAX_HANDOFF_NOTES) {
          return yield* refuse(
            `A message can carry ${MAX_HANDOFF_NOTES} notes, and the design adds its own. Remove one, then retry.`,
          );
        }
        noteIds.push(noteId);
      }
    }
    // A move, reset or restore can take this chat away while the evidence is checked.
    return yield* Effect.gen(function* () {
      if (!isLive(yield* readThread(threadId), projectId)) return yield* closedSource();
      // The store checks that both roles belong to this project, are active and differ.
      return yield* store.propose(
        {
          projectId,
          threadId,
          targetRoleId: input.targetRoleId,
          summary: input.summary,
          ...(requested === undefined ? {} : { commitSha: requested }),
          ...verified,
          ...(noteIds.length > 0 ? { noteIds } : {}),
          ...(designSnapshotId === undefined ? {} : { designSnapshotId }),
        },
        origin,
      );
    }).pipe(
      (save) => locks.withLock(projectId, save),
      (save) => moves.withLock(threadId, save),
    );
  });

  const receiptOf = (commandId: CommandId) =>
    receipts.getByCommandId(commandId).pipe(Effect.mapError(unreadable));

  /** Where an earlier attempt delivered this handoff, or the command the next attempt uses. */
  const findDelivery = Effect.fn("RoleService.findDelivery")(function* (handoffId: string) {
    for (let attempt = 1; ; attempt++) {
      const commandId = CommandId.make(`role-handoff:${handoffId}:${attempt}`);
      const receipt = yield* receiptOf(commandId);
      if (Option.isNone(receipt)) return { commandId, threadId: null };
      // A refused command replays its refusal forever, so a retry needs a new one.
      if (receipt.value.status === "accepted") {
        return { commandId, threadId: receipt.value.threadId };
      }
    }
  });

  // A teammate message can discuss an active project Swarm without starting a competing one.
  const canStartSwarm = Effect.fn("RoleService.canStartSwarm")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
    text: string,
  ) {
    const unavailable = () => refuse("Could not read this role's Swarm. Retry.");
    const own = yield* tickets.read(threadId).pipe(Effect.mapError(unavailable));
    if (own && (own.projectId !== projectId || isSwarmOpen(own))) return false;
    if (!swarmRequest(text)) {
      // A follow-up can queue before the first run has even written its board.
      if (own) return false;
      const { runs } = yield* threads
        .getThreadRecords(threadId, ["runs"], {
          runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
        })
        .pipe(Effect.mapError(unavailable));
      if (runs.length) return false;
    }
    const shared = yield* tickets.activeShared(projectId).pipe(Effect.mapError(unavailable));
    if (!shared || !isSwarmOpen(shared)) return true;
    const lead = yield* readThread(shared.threadId);
    return !isLive(lead, projectId) || (!shared.spec && lead.activeRunId === null);
  });

  const startsSwarm = Effect.fn("RoleService.startsSwarm")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
    text: string,
  ) {
    return (
      role.workspaceMode === "swarm" &&
      role.permissionMode !== "read-only" &&
      (yield* readSettings).features.swarm &&
      thread.interactionMode === "default" &&
      thread.design?.mode !== "design" &&
      (yield* canStartSwarm(role.projectId, thread.id, text))
    );
  });

  const send = Effect.fn("RoleService.send")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
    commandId: CommandId,
    handoff: RoleHandoff,
    sender: string,
    design: DesignSnapshot | null,
    /** Set when the chat is the role's Studio Room chat. */
    studioModel: ModelSelection | undefined,
  ) {
    const { projectId } = role;
    const noteIds = handoff.noteIds ?? [];
    // A note can go missing after it was cited, which must not block the message.
    const notes = yield* Effect.forEach(
      noteIds,
      (id) =>
        vault.read({ projectId, noteId: id }).pipe(
          Effect.map(({ note }) => ({ id, title: note.title })),
          Effect.orElseSucceed(() => ({ id, title: knowledgeCitation(id).slice(2, -2) })),
        ),
      { concurrency: 4 },
    );
    const threadId = thread.id;
    const message = {
      commandId,
      threadId,
      messageId: MessageId.make(`message:${commandId}`),
      text: handoffText(
        handoff,
        sender,
        role.autoRefreshMemory ? yield* reviewPrompt(role, thread) : null,
        design,
      ),
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      ...(studioModel === undefined ? {} : { modelSelection: studioModel }),
    } as const;
    // A turn that builds a design never starts a Swarm, as in the role's own chat.
    const swarm = design === null && (yield* startsSwarm(role, thread, handoff.summary));
    // `sendToThread` carries no message context, which is what starts a Swarm.
    const delivery = swarm
      ? threads
          .dispatch({
            ...message,
            type: "message.dispatch",
            context: {
              version: 1,
              tickets: { autoDispatch: !requestsDispatchHold(handoff.summary) },
              records: [],
            },
            dispatchMode: { type: "queue_after_active" },
            explicitQueue: true,
          })
          .pipe(Effect.asVoid)
      : threads
          .sendToThread({
            ...message,
            projectId,
            mode: "queue",
            ...(design === null ? {} : { implementDesign: design.id }),
          })
          .pipe(Effect.asVoid);
    yield* delivery.pipe(
      Effect.provideService(MessageTargetCheck, {
        commandId,
        roleHandoff: {
          handoffId: handoff.id,
          origin: handoff.origin,
          sourceRoleId: handoff.sourceRoleId,
          sourceName: sender,
          sourceThreadId: handoff.threadId,
          summary: handoff.summary,
          notes,
          ...(handoff.designSnapshotId && { designSnapshotId: handoff.designSnapshotId }),
          ...(handoff.commitSha ? { commitSha: handoff.commitSha } : {}),
          ...(handoff.receiptId ? { receiptId: handoff.receiptId } : {}),
          ...(handoff.receiptLeadTitle ? { receiptLeadTitle: handoff.receiptLeadTitle } : {}),
        },
        valid: isCurrentChat(role, threadId, studioModel !== undefined).pipe(
          // A turn can start while the design is copied.
          Effect.tap(() => (design === null ? Effect.void : requireBuilderIdle(role, threadId))),
          Effect.orElseSucceed(() => false),
        ),
      }),
      Effect.tapError((error) => Effect.logWarning("Role handoff delivery failed", error._tag)),
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A send can fail after its message was saved.
          const receipt = yield* receiptOf(commandId);
          if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
          if (design !== null) yield* requireBuilderIdle(role, threadId);
          return yield* refuse(
            error._tag === "OrchestratorRuntimeModeAboveCeilingError"
              ? error.message
              : `Could not send this handoff to ${role.name}. It still waits for your approval.`,
          );
        }),
      ),
    );
  });

  /** Never fails, so a sent handoff stays sent whatever happens to its sender's memory. */
  const remember = Effect.fn("RoleService.remember")(
    function* (handoff: RoleHandoff) {
      const { projectId, threadId } = handoff;
      const role = yield* store.forThread({ projectId, threadId });
      if (!role?.autoRefreshMemory || role.archived) return;
      yield* memory.capture({ role, threadId, trigger: "handoff", handoff });
    },
    Effect.ignoreCause({ log: true }),
  );

  const decide = Effect.fn("RoleService.decide")(
    function* (input: DecideRoleHandoffInput) {
      const { projectId, threadId, handoffId, decision } = input;
      const handoff = yield* store.handoffForDecision(input);
      // Reporting success would hide that another recipient has the work.
      const sentElsewhere =
        decision === "approve" &&
        input.targetRoleId !== undefined &&
        input.targetRoleId !== handoff.targetRoleId;
      const alreadySent = () =>
        refuse(`This handoff was already sent to @${handoff.targetRoleId}.`);
      if (handoff.status !== "pending") {
        if (handoff.status === "sent" && sentElsewhere) return yield* alreadySent();
        if (handoff.status === (decision === "approve" ? "sent" : "dismissed")) return handoff;
        return yield* refuse(`This handoff was already ${handoff.status}.`);
      }

      const { commandId, threadId: deliveredTo } = yield* findDelivery(handoff.id);
      if (deliveredTo) {
        yield* approveDesign(threadId, handoff.designSnapshotId);
        const recovered = yield* store
          .recoverDelivery(handoff, deliveredTo)
          .pipe(Effect.tap(remember));
        return sentElsewhere ? yield* alreadySent() : recovered;
      }
      if (decision === "dismiss") return yield* store.decide(input, null);
      if (input.expectedSummary !== handoff.summary) {
        return yield* refuse("This handoff changed. Review its current summary before approving.");
      }
      // Older clients send neither field and can only approve the saved recipient.
      if (
        (input.targetRoleId !== undefined || input.expectedTargetRoleId !== undefined) &&
        input.expectedTargetRoleId !== handoff.targetRoleId
      ) {
        return yield* refuse(
          "This handoff's recipient changed. Review who it goes to before approving.",
        );
      }
      const targetRoleId = input.targetRoleId ?? handoff.targetRoleId;
      if (targetRoleId === handoff.sourceRoleId) {
        return yield* refuse("A role cannot hand off work to itself.");
      }

      const source = yield* readThread(threadId);
      if (source?.projectId !== projectId || source.deletedAt !== null) {
        return yield* refuse("The thread that proposed this handoff no longer exists.");
      }
      const { roles, bindings } = yield* store.team({ projectId });
      // A chat that moved to another machine is not listed, so its kind is unknown here.
      if (!bindings.some((binding) => binding.threadId === threadId)) {
        return yield* refuse("This chat moved to another machine. Dismiss this handoff here.");
      }
      const inStudio = StudioDispatch.isStudioThread(bindings, threadId);
      if (inStudio) yield* StudioDispatch.requireStudio(yield* readSettings);
      const sender = roles.find(({ id }) => id === handoff.sourceRoleId);
      if (sender?.archived) {
        return yield* refuse(
          `${sender.name} is archived. Restore it to approve this handoff, or dismiss the handoff.`,
        );
      }
      if (handoff.receiptId)
        yield* checkReceipt(source, handoff.receiptId, handoff.receiptLeadId, handoff);
      const role = yield* requireRole(roles, targetRoleId);
      const { designSnapshotId } = handoff;
      // The recipient, its card or the choice of recipient can have changed since the proposal.
      if (designSnapshotId !== undefined) yield* requireBuilder(role);
      const summary = input.summary ?? handoff.summary;
      // Studio Room work stays in the room, so it never enters the recipient's own chat.
      const { threadId: targetThreadId, modelSelection: studioModel } = inStudio
        ? yield* studioChatFor(role)
        : { threadId: yield* chatFor(role), modelSelection: undefined };
      const target = yield* requireOpenChat(role, targetThreadId, "handoff");
      if (designSnapshotId !== undefined) yield* requireBuilderIdle(role, targetThreadId);
      // Saved before the send, so recovery after a lost response keeps what went out and to whom.
      const deliver = Effect.gen(function* () {
        const approved =
          summary === handoff.summary && targetRoleId === handoff.targetRoleId
            ? handoff
            : yield* store.saveApproval(handoff, { summary, targetRoleId });
        const design =
          designSnapshotId === undefined
            ? null
            : yield* pictures
                .copySnapshot({
                  sourceThreadId: threadId,
                  targetThreadId,
                  snapshotId: designSnapshotId,
                })
                .pipe(Effect.mapError(({ message }) => refuse(message)));
        yield* send(
          role,
          target,
          commandId,
          approved,
          sender?.name ?? handoff.sourceRoleId,
          design,
          studioModel,
        );
        yield* approveDesign(threadId, designSnapshotId);
      });
      // Opening the destination can take time. Exclude source edits from the check through dispatch.
      yield* handoff.receiptId
        ? tickets.withLeadLock(
            handoff.receiptLeadId ?? threadId,
            checkReceipt(source, handoff.receiptId, handoff.receiptLeadId, handoff).pipe(
              Effect.andThen(deliver),
            ),
          )
        : deliver;
      return yield* store
        .decide({ projectId, threadId, handoffId, decision }, targetThreadId)
        .pipe(Effect.tap(remember));
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const studioSend = Effect.fn("RoleService.studioSend")(
    function* (input: StudioSendInput) {
      const { projectId } = input;
      yield* StudioDispatch.requireStudio(yield* readSettings);
      const { commandId, threadId: deliveredTo } = yield* StudioDispatch.findStudioDelivery(
        receipts,
        input,
      );
      if (deliveredTo) return deliveredTo;
      const { roles } = yield* store.team({ projectId });
      const recipient = resolveStudioRecipient(roles, input.text);
      if ("error" in recipient) {
        return yield* refuse(StudioDispatch.RECIPIENT_PROBLEMS[recipient.error]);
      }
      const { text } = recipient;
      const role = yield* requireRole(roles, recipient.role.id);
      const noteIds = yield* StudioDispatch.checkStudioNotes(vault, projectId, input.noteIds ?? []);
      const { threadId, modelSelection } = yield* studioChatFor(role);
      const thread = yield* requireOpenChat(role, threadId, "message");
      const swarm = yield* startsSwarm(role, thread, text);
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId,
          threadId,
          messageId: MessageId.make(`message:${commandId}`),
          text,
          modelSelection,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          ...(swarm || noteIds.length > 0
            ? {
                context: {
                  version: 1,
                  ...(swarm ? { tickets: { autoDispatch: !requestsDispatchHold(text) } } : {}),
                  ...(noteIds.length > 0 ? { knowledge: { include: noteIds, exclude: [] } } : {}),
                  records: [],
                },
              }
            : {}),
          dispatchMode: { type: "queue_after_active" },
          explicitQueue: true,
        })
        .pipe(
          Effect.provideService(MessageTargetCheck, {
            commandId,
            valid: isCurrentChat(role, threadId, true).pipe(Effect.orElseSucceed(() => false)),
          }),
          Effect.tapError((error) => Effect.logWarning("Studio message failed", error._tag)),
          Effect.catch((error) =>
            Effect.gen(function* () {
              // A send can fail after its message was saved.
              const receipt = yield* receiptOf(commandId);
              if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
              return yield* refuse(
                error._tag === "OrchestratorRuntimeModeAboveCeilingError"
                  ? error.message
                  : error._tag === "ThreadManagementProviderInstanceDisabledError"
                    ? `${role.name}'s provider is off for this project. Choose another model.`
                    : `Could not send this message to ${role.name}. Retry.`,
              );
            }),
          ),
        );
      return threadId;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const refreshMemory = Effect.fn("RoleService.refreshMemory")(function* ({
    projectId,
    threadId,
  }: RoleThreadRef) {
    const thread = yield* readThread(threadId);
    const role = yield* store.forThread({ projectId, threadId });
    if (!role || !isLive(thread, projectId)) {
      return yield* refuse("Open one of this role's threads first.");
    }
    if (role.archived) return yield* refuse("This role is archived. Restore it first.");
    // A pass can wait on a model, so it must not hold the project's lock.
    return yield* memory.refresh({ role, threadId, trigger: "manual" });
  });

  return RoleService.of({
    save: update(store.save),
    archive: update(store.archive),
    open,
    resetChat,
    restoreChat,
    propose,
    decide,
    refreshMemory,
    refresh: Effect.fn("RoleService.refresh")(function* (input) {
      yield* refreshMemory(input);
    }),
    studioChanges: studio.changes,
    studioSend,
  });
});

export const layer = Layer.effect(RoleService, make).pipe(Layer.provide(ThreadMoveLock.layer));
