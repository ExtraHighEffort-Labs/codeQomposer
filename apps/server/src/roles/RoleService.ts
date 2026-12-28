import {
  CommandId,
  type DecideRoleHandoffInput,
  hasKnowledgeMapping,
  hasKnowledgeWriteMapping,
  isDelegatedAppThread,
  isListedThreadLineage,
  isRuntimeModeAbove,
  isTicketSettled,
  knowledgeCitation,
  MessageId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  RoleError,
  type RoleHandoff,
  type RoleOpenInput,
  type RoleThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { requestsDispatchHold } from "@t3tools/shared/swarmDispatch";
import { resolveRoleModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import { McpGateway } from "../mcp/McpGateway.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { promptTitle } from "../mcp/firstLineTitle.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import { MessageTargetCheck } from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as RoleStore from "./RoleStore.ts";

export class RoleService extends Context.Service<
  RoleService,
  {
    readonly save: RoleStore.RoleStore["Service"]["save"];
    readonly archive: RoleStore.RoleStore["Service"]["archive"];
    /** The role's chat, started with the role's defaults when it has none that fits. */
    readonly open: (input: RoleOpenInput) => Effect.Effect<ThreadId, RoleError>;
    /** Saves a proposal for a person to review. Nothing is sent. */
    readonly propose: (
      input: ProposeRoleHandoffInput,
      origin: RoleHandoff["origin"],
    ) => Effect.Effect<RoleHandoff, RoleError>;
    /** A person's decision. Agents must never reach this. Repeating a decision returns its result. */
    readonly decide: (input: DecideRoleHandoffInput) => Effect.Effect<RoleHandoff, RoleError>;
    /** Asks the agent in a role's thread to review its project notes. */
    readonly refresh: (input: RoleThreadRef) => Effect.Effect<void, RoleError>;
  }
>()("t3/roles/RoleService") {}

const REFRESH_PREFIX = "role-refresh:";
const REVIEW_NOTES = "Review the project Knowledge notes this work relies on.";
const PROPOSE_EDITS =
  "If one is out of date, propose an edit. Do not add a note that repeats an existing one.";
const REPORT_EDITS = "You cannot edit notes here, so say which are out of date and why.";

const refuse = (message: string) => new RoleError({ message });
const unreadable = () => refuse("Could not read this project's threads. Retry the request.");

function isLive(
  thread: OrchestrationV2ThreadShell | null,
  projectId: ProjectId,
): thread is OrchestrationV2ThreadShell {
  return (
    thread !== null &&
    thread.projectId === projectId &&
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    (!thread.handoff || thread.handoff.state === "failed") &&
    !thread.linkOrigin &&
    !isDelegatedAppThread(thread) &&
    isListedThreadLineage(thread.lineage)
  );
}

function handoffText(handoff: RoleHandoff, source: string, review: string | null) {
  const evidence = [
    ...(handoff.commitSha ? [`- Commit: ${handoff.commitSha}`] : []),
    ...(handoff.receiptId && handoff.receiptSpecVersion
      ? [`- Verified Swarm task: ${handoff.receiptId} (source spec v${handoff.receiptSpecVersion})`]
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
  // Two clicks must not start two chats or deliver one handoff twice.
  const locks = yield* KeyedLock.make<ProjectId>();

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
    options: { readonly primary: boolean; readonly title: string },
  ) {
    const { projectId } = role;
    const id = yield* randomUuidV4;
    // No first message: the thread must belong to its role before any turn reads the role's policy.
    const { threadId } = yield* launches
      .launch({
        commandId: CommandId.make(`role-open:${id}`),
        projectId,
        title: options.title,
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
    yield* store.bind({ projectId, threadId, roleId: role.id, primary: options.primary }).pipe(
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

  const boundChat = Effect.fn("RoleService.boundChat")(function* (
    role: ProjectRole,
    threadId: ThreadId,
  ) {
    const { projectId } = role;
    const thread = yield* readThread(threadId);
    return isLive(thread, projectId) &&
      (yield* store.forThread({ projectId, threadId }))?.id === role.id
      ? thread
      : null;
  });

  const threadFor = Effect.fn("RoleService.threadFor")(function* (
    role: ProjectRole,
    fresh: boolean,
    freshTitle: string,
  ) {
    const { primaryThreadId } = role;
    const continuous = role.sessionCadence === "continuous";
    const primary = primaryThreadId === null ? null : yield* boundChat(role, primaryThreadId);
    if (primary && !fresh) return primary.id;

    const defaults = yield* launchDefaults(role);
    // A one-off task never reuses a continuous chat, even before its first message.
    if (
      !continuous &&
      primary &&
      primary.latestRunId === null &&
      primary.runtimeMode === defaults.runtimeMode &&
      primary.interactionMode === "default" &&
      (primary.design?.mode === "design") === defaults.design &&
      modelSelectionsEqual(primary.modelSelection, defaults.modelSelection) &&
      (yield* threads.getMessageCount(primary.id).pipe(Effect.mapError(unreadable))) === 0
    ) {
      return primary.id;
    }
    return yield* launch(role, defaults, {
      // A one-off session leaves a continuous role's familiar chat in place.
      primary: !continuous || !fresh,
      title: continuous && !fresh ? role.name : freshTitle,
    });
  });

  const open = Effect.fn("RoleService.open")(
    function* ({ projectId, roleId, fresh }: RoleOpenInput) {
      const { roles, bindings } = yield* store.team({ projectId });
      const role = yield* requireRole(roles, roleId);
      const startFresh = fresh ?? role.sessionCadence === "fresh-per-task";
      if (fresh !== true) {
        // Only a person opening a chat follows unread work. A delivery still follows the cadence.
        for (const binding of bindings) {
          if (binding.roleId !== roleId || !binding.unread) continue;
          const unread = yield* boundChat(role, binding.threadId);
          if (unread) return unread.id;
        }
        if (!startFresh && role.primaryThreadId === null) {
          for (const binding of bindings) {
            if (binding.roleId !== roleId) continue;
            const recent = yield* boundChat(role, binding.threadId);
            if (recent) return recent.id;
          }
        }
      }
      return yield* threadFor(
        role,
        startFresh,
        // The first message replaces this title.
        "New thread",
      );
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

  const checkReceipt = Effect.fn("RoleService.checkReceipt")(function* (
    source: OrchestrationV2ThreadShell,
    receiptId: string,
    attached?: RoleHandoff,
  ) {
    const board = yield* tickets
      .read(source.id)
      .pipe(
        Effect.mapError(() => refuse("Could not read this thread's Swarm. Retry the request.")),
      );
    const ticket =
      board?.projectId === source.projectId && board.threadId === source.id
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
    return {
      receiptId,
      receiptSpecVersion: board.spec.version,
      commitSha: ticket.verification.headSha,
    };
  });

  const propose = Effect.fn("RoleService.propose")(function* (
    input: ProposeRoleHandoffInput,
    origin: RoleHandoff["origin"],
  ) {
    const { projectId, threadId, receiptId } = input;
    const source = yield* readThread(threadId);
    if (!isLive(source, projectId)) {
      return yield* refuse("Hand off work from an open thread in this project.");
    }
    const verified = receiptId === undefined ? undefined : yield* checkReceipt(source, receiptId);
    const requested =
      input.commitSha === undefined ? undefined : yield* checkCommit(source, input.commitSha);
    if (verified && requested && verified.commitSha !== requested) {
      return yield* refuse("This task was verified on a different commit.");
    }
    const noteIds = Array.from(new Set(input.noteIds));
    yield* Effect.forEach(
      noteIds,
      (noteId) =>
        vault
          .read({ projectId, noteId })
          .pipe(Effect.mapError(() => refuse("A cited note is not in this project's Knowledge."))),
      { discard: true },
    );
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
      },
      origin,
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

  const send = Effect.fn("RoleService.send")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
    commandId: CommandId,
    handoff: RoleHandoff,
    sender: string,
  ) {
    const { projectId } = role;
    const threadId = thread.id;
    const message = {
      commandId,
      threadId,
      messageId: MessageId.make(`message:${commandId}`),
      text: handoffText(
        handoff,
        sender,
        role.autoRefreshMemory ? yield* reviewPrompt(role, thread) : null,
      ),
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    } as const;
    const startsSwarm =
      role.workspaceMode === "swarm" &&
      role.permissionMode !== "read-only" &&
      (yield* readSettings).features.swarm &&
      thread.interactionMode === "default" &&
      thread.design?.mode !== "design" &&
      (yield* tickets
        .read(threadId)
        .pipe(Effect.mapError(() => refuse("Could not read this role's Swarm. Retry.")))) === null;
    // `sendToThread` carries no message context, which is what starts a Swarm.
    const delivery = startsSwarm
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
      : threads.sendToThread({ ...message, projectId, mode: "queue" }).pipe(Effect.asVoid);
    yield* delivery.pipe(
      Effect.provideService(MessageTargetCheck, {
        commandId,
        valid: store.forThread({ projectId, threadId }).pipe(
          Effect.map((bound) => bound?.id === role.id && !bound.archived),
          Effect.orElseSucceed(() => false),
        ),
      }),
      Effect.tapError((error) => Effect.logWarning("Role handoff delivery failed", error._tag)),
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A send can fail after its message was saved.
          const receipt = yield* receiptOf(commandId);
          if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
          return yield* refuse(
            error._tag === "OrchestratorRuntimeModeAboveCeilingError"
              ? error.message
              : `Could not send this handoff to ${role.name}. It still waits for your approval.`,
          );
        }),
      ),
    );
  });

  const decide = Effect.fn("RoleService.decide")(
    function* (input: DecideRoleHandoffInput) {
      const { projectId, threadId, handoffId, decision } = input;
      const handoff = yield* store.handoffForDecision(input);
      if (handoff.status !== "pending") {
        if (handoff.status === (decision === "approve" ? "sent" : "dismissed")) return handoff;
        return yield* refuse(`This handoff was already ${handoff.status}.`);
      }

      const { commandId, threadId: deliveredTo } = yield* findDelivery(handoff.id);
      if (deliveredTo) return yield* store.recoverDelivery(handoff, deliveredTo);
      if (decision === "dismiss") return yield* store.decide(input, null);
      if (input.expectedSummary !== handoff.summary) {
        return yield* refuse("This handoff changed. Review its current summary before approving.");
      }

      const source = yield* readThread(threadId);
      if (source?.projectId !== projectId || source.deletedAt !== null) {
        return yield* refuse("The thread that proposed this handoff no longer exists.");
      }
      if (handoff.receiptId) yield* checkReceipt(source, handoff.receiptId, handoff);
      const { roles } = yield* store.team({ projectId });
      const role = yield* requireRole(roles, handoff.targetRoleId);
      const summary = input.summary ?? handoff.summary;
      const targetThreadId = yield* threadFor(
        role,
        role.sessionCadence === "fresh-per-task",
        promptTitle(summary) || role.name,
      );
      const target = yield* readThread(targetThreadId);
      if (!isLive(target, projectId)) {
        return yield* refuse(`${role.name}'s chat closed before the handoff was sent. Retry.`);
      }
      const sender = roles.find(({ id }) => id === handoff.sourceRoleId);
      const approved =
        summary === handoff.summary ? handoff : yield* store.saveSummary(handoff, summary);
      const delivery = send(
        role,
        target,
        commandId,
        approved,
        sender?.name ?? handoff.sourceRoleId,
      );
      // Opening the destination can take time. Exclude source edits through dispatch.
      if (approved.receiptId) {
        yield* tickets.withLeadLock(
          threadId,
          checkReceipt(source, approved.receiptId, approved).pipe(Effect.andThen(delivery)),
        );
      } else {
        yield* delivery;
      }
      return yield* store.decide({ projectId, threadId, handoffId, decision }, targetThreadId);
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const refresh = Effect.fn("RoleService.refresh")(
    function* ({ projectId, threadId }: RoleThreadRef) {
      const thread = yield* readThread(threadId);
      const role = yield* store.forThread({ projectId, threadId });
      if (!role || !isLive(thread, projectId)) {
        return yield* refuse("Open one of this role's threads first.");
      }
      if (role.archived) return yield* refuse("This role is archived. Restore it first.");
      const { runs } = yield* threads
        .getThreadRecords(threadId, ["runs"], {
          runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
        })
        .pipe(Effect.mapError(unreadable));
      if (runs.some(({ userMessageId }) => userMessageId.startsWith(REFRESH_PREFIX))) return;
      const review = yield* reviewPrompt(role, thread);
      if (!review) return yield* refuse("Turn on Knowledge for this project first.");
      const id = `${REFRESH_PREFIX}${yield* randomUuidV4}`;
      yield* threads
        .sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          text: `Refresh this role's project memory. ${review} Then list what changed in a few lines. Do not start other work.`,
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(
          Effect.tapError((error) => Effect.logWarning("Role refresh failed", error._tag)),
          Effect.mapError(() => refuse(`Could not ask ${role.name} to review its notes. Retry.`)),
        );
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  return RoleService.of({
    save: update(store.save),
    archive: update(store.archive),
    open,
    propose,
    decide,
    refresh,
  });
});

export const layer = Layer.effect(RoleService, make);
