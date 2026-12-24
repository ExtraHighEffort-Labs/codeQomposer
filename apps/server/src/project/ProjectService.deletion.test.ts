import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { projectConnectorsPatch } from "@t3tools/shared/projectConnectors";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestrationEffectRequestV2 } from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import { planThreadDeletion } from "../orchestration-v2/ThreadDeletion.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSettingsOverrideSweep from "../provider/ProjectSettingsOverrideSweep.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const layerEventPersistence = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ),
  ),
);
const layerServicesWith = (layerSettings = ServerSettings.layerTest()) =>
  Layer.mergeAll(
    LegacyV1ThreadImporter.layer.pipe(Layer.provideMerge(layerEventPersistence)),
    ProjectionReplay.layer.pipe(Layer.provide(layerEventPersistence)),
    ProjectStore.layer,
    IdAllocator.layer,
    ThreadCommandExecutor.layer,
    Layer.succeed(WorkspacePaths.WorkspacePaths, {
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
      resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
        Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
    }),
  ).pipe(
    Layer.provideMerge(
      ProjectEnrichmentService.layer.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
              resolve: () => Effect.succeed(null),
            }),
            Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
              invalidate: () => Effect.void,
              resolvePath: () => Effect.succeed(null),
            }),
          ),
        ),
      ),
    ),
    Layer.provideMerge(layerSettings),
    Layer.provideMerge(NodeCrypto.layerSecureRandom),
  );
const layerServices = layerServicesWith();
const layerDatabase = SqlitePersistence.layerMemory.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "project-deletion-test-" })),
  Layer.provideMerge(NodeServices.layer),
);
const codexInstanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId: codexInstanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed to create or delete threads"),
} as ProviderAdapter.ProviderAdapter["Service"];
/** The project service and the orchestrator over one database, event sink and set of thread locks. */
const layerWithOrchestrator = (
  wrapProjectionStore?: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape,
) =>
  Layer.mergeAll(
    layerServices.pipe(Layer.provideMerge(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "project-deletion" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        seedProjects: false,
        ...(wrapProjectionStore === undefined ? {} : { wrapProjectionStore }),
      },
    ),
  );
const createThread = (threadId: ThreadId, projectId: ProjectId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: threadId,
      modelSelection: { instanceId: codexInstanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    }),
  );
const liveThreadIds = (projectId: ProjectId) =>
  ProjectionStore.ProjectionStoreV2.use((projections) =>
    projections.getShellSnapshot({ projectId }),
  ).pipe(
    Effect.map(({ threads, archivedThreads }) =>
      [...threads, ...archivedThreads].map((thread) => thread.id),
    ),
  );

const decodeEffectRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationEffectRequestV2),
);

const seedProject = Effect.fn("ProjectDeletionTest.seedProject")(function* (projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at
    ) VALUES (
      ${projectId}, 'Deletion test', ${`/work/${projectId}`}, NULL,
      '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
    )
  `;
});

function nativeThreadCreated(projectId: ProjectId, threadId: ThreadId) {
  return threadCreatedEvent(
    `created:${threadId}`,
    makeThread(threadId, DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"), {
      projectId,
      title: threadId,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    }),
  );
}

it.effect("retries a partial project deletion without repeating child events or cleanup", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("project:partial-deletion");
    const threadIds = [ThreadId.make("thread:delete-a"), ThreadId.make("thread:delete-b")] as const;
    const commandId = CommandId.make("command:partial-project-delete");
    yield* seedProject(projectId);
    yield* TestClock.setTime(Date.parse("2026-09-04T12:00:00.000Z"));

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* eventSink.write({
        events: threadIds.map((threadId) => nativeThreadCreated(projectId, threadId)),
      });
      const attempts: ThreadId[] = [];
      const failingEventSink = EventSink.EventSinkV2.of({
        ...eventSink,
        commitCommand: Effect.fn("ProjectDeletionTest.failSecondChild")(function* (
          input: Parameters<EventSink.EventSinkV2Shape["commitCommand"]>[0],
        ) {
          attempts.push(input.threadId);
          if (attempts.length === 2) {
            return yield* new EventSink.EventSinkWriteError({
              commandId: input.commandId,
              eventCount: input.events.length,
              cause: new Error("Injected failure for the second child"),
            });
          }
          return yield* eventSink.commitCommand(input);
        }),
      });
      const service = yield* ProjectService.make.pipe(
        Effect.provideService(EventSink.EventSinkV2, failingEventSink),
      );
      const input = { commandId, projectId, force: true };
      const failure = yield* service.delete(input).pipe(Effect.flip);
      assert.instanceOf(failure, ProjectService.ProjectOperationError);
      if (failure._tag !== "ProjectOperationError") return assert.fail("Expected a child failure");
      assert.equal(failure.operation, "delete-thread");
      assert.lengthOf(attempts, 2);
      const firstThreadId = attempts[0] ?? assert.fail("The first child was not attempted");
      const failedThreadId = attempts[1] ?? assert.fail("The second child was not attempted");
      assert.notEqual(firstThreadId, failedThreadId);
      assert.isTrue(Option.isSome(yield* service.getById(projectId)));
      assert.isNotNull((yield* projections.getThreadProjection(firstThreadId)).thread.deletedAt);
      assert.isNull((yield* projections.getThreadProjection(failedThreadId)).thread.deletedAt);

      const readDeletions = sql<{
        readonly sequence: number;
        readonly stream_id: string;
        readonly command_id: string;
        readonly event_type: string;
      }>`
        SELECT sequence, stream_id, command_id, event_type
        FROM orchestration_events
        WHERE event_type IN ('thread.deleted', 'project.deleted')
          AND stream_id IN (${threadIds[0]}, ${threadIds[1]}, ${projectId})
        ORDER BY sequence ASC
      `;
      const readCleanup = sql<{
        readonly effect_id: string;
        readonly thread_id: string;
        readonly command_id: string;
        readonly effect_type: string;
      }>`
        SELECT effect_id, thread_id, command_id, effect_type
        FROM orchestration_v2_effect_outbox
        WHERE thread_id IN (${threadIds[0]}, ${threadIds[1]})
        ORDER BY effect_id ASC
      `;
      const partialEvents = yield* readDeletions;
      const partialCleanup = yield* readCleanup;
      assert.lengthOf(partialEvents, 1);
      assert.equal(partialEvents[0]?.stream_id, firstThreadId);
      assert.equal(partialEvents[0]?.event_type, "thread.deleted");
      assert.deepEqual(
        partialCleanup.map((effect) => [effect.thread_id, effect.effect_type]),
        [
          [firstThreadId, "preview.cleanup"],
          [firstThreadId, "scheduled-tasks.cleanup"],
          [firstThreadId, "terminal.cleanup"],
          [firstThreadId, "thread-content.purge"],
        ],
      );

      const deletedProject = yield* service.delete(input);
      assert.isNotNull(deletedProject.deletedAt);
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
      assert.deepEqual(attempts, [firstThreadId, failedThreadId, failedThreadId]);
      for (const threadId of threadIds) {
        assert.isNotNull((yield* projections.getThreadProjection(threadId)).thread.deletedAt);
      }
      const finalEvents = yield* readDeletions;
      assert.deepEqual(
        finalEvents.map((event) => [event.stream_id, event.event_type]),
        [
          [firstThreadId, "thread.deleted"],
          [failedThreadId, "thread.deleted"],
          [projectId, "project.deleted"],
        ],
      );
      assert.deepEqual(finalEvents[0], partialEvents[0]);
      assert.equal(finalEvents[2]?.command_id, commandId);
      const finalCleanup = yield* readCleanup;
      assert.lengthOf(finalCleanup, 8);
      assert.deepEqual(
        finalCleanup.filter((effect) => effect.thread_id === firstThreadId),
        partialCleanup,
      );
      for (const threadId of threadIds) {
        const expectedCommandId = `${commandId}:delete-thread:${threadId}`;
        assert.deepEqual(
          finalCleanup.filter((effect) => effect.thread_id === threadId),
          [
            {
              effect_id: `effect:${expectedCommandId}:preview.cleanup`,
              thread_id: threadId,
              command_id: expectedCommandId,
              effect_type: "preview.cleanup",
            },
            {
              effect_id: `effect:${expectedCommandId}:scheduled-tasks.cleanup`,
              thread_id: threadId,
              command_id: expectedCommandId,
              effect_type: "scheduled-tasks.cleanup",
            },
            {
              effect_id: `effect:${expectedCommandId}:terminal.cleanup`,
              thread_id: threadId,
              command_id: expectedCommandId,
              effect_type: "terminal.cleanup",
            },
            {
              effect_id: `effect:${expectedCommandId}:thread-content.purge`,
              thread_id: threadId,
              command_id: expectedCommandId,
              effect_type: "thread-content.purge",
            },
          ],
        );
      }
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "hydrates a migrated transcript before deleting its project and cleaning attachments",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:legacy-deletion");
      const threadId = ThreadId.make("thread:legacy-deletion");
      const commandId = CommandId.make("command:legacy-project-delete");
      yield* seedProject(projectId);
      yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json,
        runtime_mode, interaction_mode, branch, worktree_path, latest_turn_id,
        created_at, updated_at, archived_at, deleted_at
      ) VALUES (
        ${threadId}, ${projectId}, 'Legacy thread', '{"instanceId":"codex","model":"gpt-5.4"}',
        'full-access', 'default', NULL, NULL, NULL,
        '2026-01-01T00:00:00.000Z', '2026-01-04T00:00:00.000Z', NULL, NULL
      )
    `;
      yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, turn_id, role, text, attachments_json,
        is_streaming, created_at, updated_at
      ) VALUES
        (
          'message:legacy-delete:1', ${threadId}, NULL, 'user', 'First question with screenshot',
          '[{"type":"image","id":"legacy_screenshot","name":"screenshot.png","mimeType":"image/png","sizeBytes":128}]',
          0, '2026-01-01T01:00:00.000Z', '2026-01-01T01:00:00.000Z'
        ),
        (
          'message:legacy-delete:2', ${threadId}, NULL, 'assistant', 'First answer', '[]',
          0, '2026-01-02T01:00:00.000Z', '2026-01-02T01:00:00.000Z'
        ),
        (
          'message:legacy-delete:3', ${threadId}, NULL, 'user', 'Follow-up question', '[]',
          0, '2026-01-03T01:00:00.000Z', '2026-01-03T01:00:00.000Z'
        ),
        (
          'message:legacy-delete:4', ${threadId}, NULL, 'assistant', 'Follow-up answer', '[]',
          0, '2026-01-04T01:00:00.000Z', '2026-01-04T01:00:00.000Z'
        )
    `;
      yield* TestClock.setTime(Date.parse("2026-09-04T12:00:00.000Z"));

      yield* Effect.gen(function* () {
        const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        const maintenance = yield* ProjectionReplay.ProjectionReplay;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const service = yield* ProjectService.make;
        assert.deepEqual(yield* importer.reconcileShells, {
          importedThreadCount: 1,
          importedMessageCount: 2,
        });
        assert.equal(yield* importer.pendingThreadCount, 1);
        assert.isTrue((yield* maintenance.rebuild).valid);
        const shellProjection = yield* projections.getThreadProjection(threadId);
        assert.deepEqual(
          shellProjection.messages.map((message) => message.id),
          ["message:legacy-delete:3", "message:legacy-delete:4"],
        );
        assert.deepEqual(
          shellProjection.messages.flatMap((message) => message.attachments),
          [],
        );

        const deletedProject = yield* service.delete({ commandId, projectId, force: true });
        assert.isNotNull(deletedProject.deletedAt);
        assert.isTrue(Option.isNone(yield* service.getById(projectId)));
        const projection = yield* projections.getThreadProjection(threadId);
        assert.isNotNull(projection.thread.deletedAt);
        assert.lengthOf(projection.messages, 4);
        assert.equal(yield* importer.pendingThreadCount, 0);
        const rows = yield* sql<{
          readonly v2_deleted_at: string | null;
          readonly project_deleted_at: string | null;
        }>`
        SELECT v2.deleted_at AS v2_deleted_at,
          project.deleted_at AS project_deleted_at
        FROM orchestration_v2_projection_threads AS v2
        JOIN projection_projects AS project ON project.project_id = v2.project_id
        WHERE v2.thread_id = ${threadId}
      `;
        assert.lengthOf(rows, 1);
        assert.isNotNull(rows[0]?.v2_deleted_at);
        assert.isNotNull(rows[0]?.project_deleted_at);
        const legacyEvents = yield* sql`
          SELECT sequence FROM orchestration_events
          WHERE application_event_version = 1 AND stream_id = ${threadId}
        `;
        assert.deepEqual(legacyEvents, []);

        const cleanup = yield* sql<{
          readonly command_id: string;
          readonly payload_json: string;
          readonly status: string;
        }>`
        SELECT command_id, payload_json, status
        FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId} AND effect_type = 'attachment.cleanup'
      `;
        assert.lengthOf(cleanup, 1);
        assert.equal(cleanup[0]?.command_id, `${commandId}:delete-thread:${threadId}`);
        assert.equal(cleanup[0]?.status, "pending");
        const request = yield* decodeEffectRequest(cleanup[0]?.payload_json);
        assert.deepEqual(request, {
          type: "attachment.cleanup",
          attachmentIds: ["legacy_screenshot"],
        });
      }).pipe(Effect.provide(layerServices));
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each([{ force: true }, { force: false }])(
  "keeps the project and a thread that joins after its deletion listed the threads (force: $force)",
  ({ force }) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:joined");
      const early = ThreadId.make("thread:early");
      const late = ThreadId.make("thread:late");
      yield* seedProject(projectId);
      if (force) yield* createThread(early, projectId);

      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadsListed = yield* Deferred.make<void>();
      const threadJoined = yield* Deferred.make<void>();
      const commits = yield* Ref.make(0);
      const service = yield* ProjectService.make.pipe(
        Effect.provideService(EventSink.EventSinkV2, {
          ...eventSink,
          commitProjectCommand: (input) =>
            Ref.update(commits, (count) => count + 1).pipe(
              Effect.andThen(Deferred.succeed(threadsListed, undefined)),
              Effect.andThen(Deferred.await(threadJoined)),
              Effect.andThen(eventSink.commitProjectCommand(input)),
            ),
        }),
      );
      const input = { commandId: CommandId.make("command:joined-delete"), projectId };
      const deleting = yield* Effect.forkChild(Effect.result(service.delete({ ...input, force })));
      yield* Deferred.await(threadsListed);
      yield* createThread(late, projectId);
      const joined = yield* projections.getThread(late);
      yield* Deferred.succeed(threadJoined, undefined);
      const deleted = yield* Fiber.join(deleting);

      assert.isTrue(Result.isFailure(deleted));
      if (Result.isFailure(deleted)) {
        assert.instanceOf(deleted.failure, ProjectService.ProjectNotEmptyError);
        assert.equal(
          deleted.failure.message,
          "This project still has conversations. Refresh, review them, and try again.",
        );
      }
      assert.equal(yield* Ref.get(commits), 1);
      assert.isTrue(Option.isSome(yield* service.getById(projectId)));
      assert.deepEqual(yield* liveThreadIds(projectId), [late]);
      assert.deepEqual(yield* projections.getThread(late), joined);
      if (force) assert.isNotNull((yield* projections.getThread(early)).deletedAt);

      // The refusal left no receipt, so even the same command can delete the project once asked again.
      yield* service.delete({ ...input, force: true });
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
      assert.deepEqual(yield* liveThreadIds(projectId), []);
      assert.isNotNull((yield* projections.getThread(late)).deletedAt);
    }).pipe(Effect.provide(layerWithOrchestrator())),
);

it.effect.each([
  { force: true, change: "a new conversation" },
  { force: false, change: "a new conversation" },
  { force: true, change: "an archived one" },
])(
  "deletes nothing when $change joined after the user reviewed the list (force: $force)",
  ({ force, change }) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:reviewed");
      const reviewed = ThreadId.make("thread:reviewed");
      const unseen = ThreadId.make("thread:unseen");
      yield* seedProject(projectId);
      yield* createThread(reviewed, projectId);
      const review = { threadIds: [reviewed], olderSettledCount: 0 };
      yield* createThread(unseen, projectId);
      if (change === "an archived one") {
        yield* (yield* Orchestrator.OrchestratorV2).dispatch({
          type: "thread.archive",
          commandId: CommandId.make("command:archive-unseen"),
          threadId: unseen,
        });
      }
      const service = yield* ProjectService.make;
      const input = { commandId: CommandId.make("command:reviewed-delete"), projectId, force };
      const refused = yield* service
        .delete({ ...input, reviewedThreads: review })
        .pipe(Effect.flip);

      assert.equal(
        refused.message,
        "The conversations in this project changed since you reviewed them. Nothing was deleted. Review them and try again.",
      );
      assert.sameMembers(yield* liveThreadIds(projectId), [reviewed, unseen]);
      assert.isTrue(Option.isSome(yield* service.getById(projectId)));

      // The refusal left no receipt, so the same command deletes once the new list is reviewed.
      yield* service.delete({
        ...input,
        reviewedThreads: { ...review, threadIds: [reviewed, unseen] },
      });
      assert.deepEqual(yield* liveThreadIds(projectId), []);
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
    }).pipe(Effect.provide(layerWithOrchestrator())),
);

it.effect("deletes a project whose only threads are ones the user never sees listed", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:hidden-only");
    const parentId = ThreadId.make("thread:deleted-parent");
    const childId = ThreadId.make("thread:idle-subagent");
    yield* seedProject(projectId);
    yield* createThread(parentId, projectId);
    yield* (yield* Orchestrator.OrchestratorV2).dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:delete-parent"),
      threadId: parentId,
    });
    // Older versions left a deleted conversation's subagents behind, and no list shows them.
    const child = nativeThreadCreated(projectId, childId);
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({
      events: [
        {
          ...child,
          payload: {
            ...child.payload,
            lineage: {
              parentThreadId: parentId,
              relationshipToParent: "subagent",
              rootThreadId: parentId,
            },
          },
        },
      ],
    });
    assert.deepEqual(yield* liveThreadIds(projectId), [childId]);

    const service = yield* ProjectService.make;
    yield* service.delete({
      commandId: CommandId.make("command:hidden-only-delete"),
      projectId,
      force: false,
      reviewedThreads: { threadIds: [], olderSettledCount: 0 },
    });
    assert.isTrue(Option.isNone(yield* service.getById(projectId)));
    assert.deepEqual(yield* liveThreadIds(projectId), []);
  }).pipe(Effect.provide(layerWithOrchestrator())),
);

it.effect("accepts older settled conversations the client reviewed only by count", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:older-settled");
    const olderId = ThreadId.make("thread:older-settled");
    yield* seedProject(projectId);
    const eventSink = yield* EventSink.EventSinkV2;
    const older = nativeThreadCreated(projectId, olderId);
    yield* eventSink.write({
      events: [
        {
          ...older,
          payload: { ...older.payload, settledOverride: "settled", settledAt: older.occurredAt },
        },
      ],
    });
    const service = yield* ProjectService.make;
    const input = { commandId: CommandId.make("command:older-settled"), projectId, force: true };
    const refused = yield* service
      .delete({ ...input, reviewedThreads: { threadIds: [], olderSettledCount: 0 } })
      .pipe(Effect.flip);
    assert.equal(refused._tag, "ProjectNotEmptyError");
    assert.deepEqual(yield* liveThreadIds(projectId), [olderId]);

    yield* service.delete({ ...input, reviewedThreads: { threadIds: [], olderSettledCount: 1 } });
    assert.deepEqual(yield* liveThreadIds(projectId), []);
  }).pipe(Effect.provide(layerWithOrchestrator())),
);

it.effect("refuses a thread whose project is deleted while it is being created", () =>
  Effect.gen(function* () {
    const late = ThreadId.make("thread:late");
    const createPlanned = yield* Deferred.make<void>();
    const projectDeleted = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const projectId = ProjectId.make("project:deleted-first");
      const siblingId = ProjectId.make("project:sibling");
      const accepted = ThreadId.make("thread:accepted");
      const sibling = ThreadId.make("thread:sibling");
      yield* seedProject(projectId);
      yield* seedProject(siblingId);
      const service = yield* ProjectService.make;
      const first = yield* createThread(accepted, projectId);

      const creating = yield* Effect.forkChild(Effect.flip(createThread(late, projectId)));
      yield* Deferred.await(createPlanned);
      yield* service.delete({
        commandId: CommandId.make("command:deleted-first"),
        projectId,
        force: true,
      });
      yield* Deferred.succeed(projectDeleted, undefined);

      const refusals = [
        yield* Fiber.join(creating),
        yield* Effect.flip(createThread(late, projectId)),
        yield* Effect.flip(createThread(ThreadId.make("thread:after"), projectId)),
        yield* Effect.flip(
          createThread(ThreadId.make("thread:ghost"), ProjectId.make("project:never-existed")),
        ),
      ];
      assert.deepEqual(
        refusals.map(userFacingDispatchErrorMessage),
        refusals.map(() => EventSink.MISSING_PROJECT_REJECTION),
      );
      assert.deepEqual(yield* liveThreadIds(projectId), []);
      assert.deepEqual(yield* liveThreadIds(ProjectId.make("project:never-existed")), []);

      const replayed = yield* createThread(accepted, projectId);
      assert.isTrue(replayed.replayed);
      assert.equal(replayed.sequence, first.sequence);

      yield* service.update({
        commandId: CommandId.make("command:archive-sibling"),
        projectId: siblingId,
        archived: true,
      });
      yield* createThread(sibling, siblingId);
      assert.deepEqual(yield* liveThreadIds(siblingId), [sibling]);
    }).pipe(
      Effect.provide(
        layerWithOrchestrator((store) => ({
          ...store,
          findThread: (threadId) =>
            store
              .findThread(threadId)
              .pipe(
                Effect.tap(() =>
                  threadId === late
                    ? Deferred.succeed(createPlanned, undefined).pipe(
                        Effect.andThen(Deferred.await(projectDeleted)),
                      )
                    : Effect.void,
                ),
              ),
        })),
      ),
    );
  }),
);

it.effect("keeps a thread that an older version left in a deleted project", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:old-orphan");
    const orphanId = ThreadId.make("thread:old-orphan");
    yield* seedProject(projectId);
    const service = yield* ProjectService.make;
    const deletion = { commandId: CommandId.make("command:old-orphan"), projectId };
    yield* service.delete(deletion);
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({ events: [nativeThreadCreated(projectId, orphanId)] });

    yield* service.delete(deletion);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("command:rename-orphan"),
      threadId: orphanId,
      title: "Still here",
    });
    const replay = yield* ProjectionReplay.ProjectionReplay;
    assert.isTrue((yield* replay.rebuild).valid);
    assert.deepEqual(yield* liveThreadIds(projectId), [orphanId]);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    assert.equal((yield* projections.getThread(orphanId)).title, "Still here");
  }).pipe(Effect.provide(layerWithOrchestrator())),
);

it.effect("deletes a project without force once its imported threads were deleted in V2", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("project:imported-emptied");
    const threadId = ThreadId.make("thread:imported-emptied");
    yield* seedProject(projectId);
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json,
        runtime_mode, interaction_mode, branch, worktree_path, latest_turn_id,
        created_at, updated_at, archived_at, deleted_at
      ) VALUES (
        ${threadId}, ${projectId}, 'Imported thread', '{"instanceId":"codex","model":"gpt-5.4"}',
        'full-access', 'default', NULL, NULL, NULL,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL
      )
    `;
    yield* TestClock.setTime(Date.parse("2026-09-04T12:00:00.000Z"));

    yield* Effect.gen(function* () {
      const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const service = yield* ProjectService.make;
      yield* importer.reconcileShells;
      const early = yield* service
        .delete({ commandId: CommandId.make("command:emptied:early"), projectId })
        .pipe(Effect.flip);
      assert.equal(early._tag, "ProjectNotEmptyError");

      yield* importer.ensureTranscript(threadId);
      const command = {
        type: "thread.delete" as const,
        commandId: CommandId.make("command:emptied:thread-delete"),
        threadId,
      };
      const now = yield* DateTime.now;
      const plan = yield* planThreadDeletion({
        command,
        projection: yield* projections.getThreadRecords(threadId, [
          "runs",
          "attempts",
          "nodes",
          "providerTurns",
          "runtimeRequests",
          "subagents",
          "providerSessions",
        ]),
        attachmentIds: [],
        now,
        idAllocator,
      });
      yield* eventSink.commitCommand({
        commandId: command.commandId,
        commandType: command.type,
        threadId,
        acceptedAt: now,
        events: plan.events,
        effects: plan.effects,
      });
      const legacy = yield* sql<{ readonly deleted_at: string | null }>`
        SELECT deleted_at FROM projection_threads WHERE thread_id = ${threadId}
      `;
      assert.deepEqual(legacy, [{ deleted_at: null }]);

      const deleted = yield* service.delete({
        commandId: CommandId.make("command:emptied:project-delete"),
        projectId,
      });
      assert.isNotNull(deleted.deletedAt);
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each([
  { policy: "no", worktreeCleanup: undefined },
  { policy: "its off", worktreeCleanup: { mode: "off" } as const },
])(
  "clears a deleted project's settings overrides, keeping $policy worktree cleanup policy, so a machine-disabled instance cannot stay alive",
  ({ worktreeCleanup }) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:overrides-cleanup");
      const liveProjectId = ProjectId.make("project:still-live");
      const instanceId = ProviderInstanceId.make("codex_work");
      yield* seedProject(projectId);
      yield* seedProject(liveProjectId);
      const overrides = {
        providerInstances: { [instanceId]: { enabled: true } },
        defaultAutoPull: true,
        workflow: {
          allowExternalConnectors: false,
          reviewer: { instanceId, model: "review-model" },
        },
        settingOfANewerBuild: "kept",
        ...(worktreeCleanup === undefined ? {} : { worktreeCleanup }),
      };
      const live = {
        [liveProjectId]: { defaultAutoPull: true, workflow: { allowExternalConnectors: false } },
      };
      const expected =
        worktreeCleanup === undefined
          ? live
          : { ...live, [projectId]: { worktreeCleanup, providerInstances: {} } };

      yield* Effect.gen(function* () {
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        // Another client allows connectors just before the deletion clears the project.
        const chosenMeanwhile = serverSettings.getSettings.pipe(
          Effect.flatMap((settings) =>
            serverSettings.updateSettings(
              projectConnectorsPatch(settings, [projectId], true, false),
            ),
          ),
        );
        const service = yield* ProjectService.make.pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, {
            ...serverSettings,
            updateSettings: (patch) =>
              Effect.andThen(chosenMeanwhile, serverSettings.updateSettings(patch)),
            updateSettingsFrom: (plan) =>
              Effect.andThen(chosenMeanwhile, serverSettings.updateSettingsFrom(plan)),
          }),
        );
        yield* service.delete({
          commandId: CommandId.make("command:overrides-cleanup:project-delete"),
          projectId,
        });
        assert.deepStrictEqual(
          (yield* serverSettings.getSettings).projectSettingsOverrides,
          expected,
        );
      }).pipe(
        Effect.provide(
          layerServicesWith(
            ServerSettings.layerTest({
              projectSettingsOverrides: { ...live, [projectId]: overrides },
            }),
          ),
        ),
      );

      // Older deletions or interrupted best-effort cleanup can leave the original overrides on restart.
      yield* Effect.gen(function* () {
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        let writes = 0;
        const counted = <A, E, R>(write: Effect.Effect<A, E, R>) =>
          Effect.suspend(() => {
            writes += 1;
            return write;
          });
        const sweep = ProjectSettingsOverrideSweep.sweep.pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, {
            ...serverSettings,
            updateSettings: (patch) => counted(serverSettings.updateSettings(patch)),
            updateSettingsFrom: (plan) => counted(serverSettings.updateSettingsFrom(plan)),
          }),
        );
        yield* sweep;
        yield* sweep;
        assert.deepStrictEqual(
          (yield* serverSettings.getSettings).projectSettingsOverrides,
          expected,
        );
        assert.equal(writes, 1);
      }).pipe(
        Effect.provide(
          layerServicesWith(
            ServerSettings.layerTest({
              projectSettingsOverrides: {
                ...live,
                [projectId]: overrides,
                [ProjectId.make("project:missing")]: {
                  ...overrides,
                  worktreeCleanup: { mode: "off" },
                },
              },
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect("force-deletes a project without reading its threads' finished-run history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("project:bounded-force-delete");
    const threadId = ThreadId.make("thread:bounded-force-delete");
    const requestId = RuntimeRequestId.make("request:bounded-force-delete:pending");
    const createdAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    yield* seedProject(projectId);

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const service = yield* ProjectService.make;
      yield* eventSink.write({
        events: [
          nativeThreadCreated(projectId, threadId),
          {
            id: EventId.make("event:bounded-force-delete:pending-request"),
            type: "runtime-request.updated",
            threadId,
            nodeId: NodeId.make("old-node"),
            occurredAt: createdAt,
            payload: {
              id: requestId,
              nodeId: NodeId.make("old-node"),
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt,
              resolvedAt: null,
            },
          },
        ],
      });
      // Rows of a long-finished run and a resolved request; reading them fails, so a bounded delete never does.
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_thread_id, status, payload_json)
        VALUES ('obsolete-attempt', ${threadId}, 'old-run', 1, 'old-node', 'codex',
          'old-provider-thread', 'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_nodes
        (node_id, thread_id, run_id, root_node_id, kind, status, payload_json)
        VALUES ('obsolete-tool-call', ${threadId}, 'old-run', 'old-node', 'tool_call',
          'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests
        (runtime_request_id, thread_id, node_id, kind, status, created_at, resolved_at,
          payload_json)
        VALUES ('obsolete-resolved-request', ${threadId}, 'old-node', 'user_input', 'resolved',
          '2026-01-01T00:01:00.000Z', '2026-01-01T00:02:00.000Z', '{"obsolete":true}')`;

      yield* service.delete({
        commandId: CommandId.make("command:bounded-force-delete"),
        projectId,
        force: true,
      });
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
      assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
      const { runtimeRequests } = yield* projections.getThreadRecords(
        threadId,
        ["runtimeRequests"],
        { runtimeRequestStatuses: ["cancelled"] },
      );
      assert.deepEqual(
        runtimeRequests.map((request) => request.id),
        [requestId],
      );
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("force-delete refuses threads that changed after the confirm's snapshot", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:expected-threads");
    const shown = ThreadId.make("thread:expected-shown");
    const older = ThreadId.make("thread:expected-older-settled");
    const added = ThreadId.make("thread:expected-added-backdated");
    yield* seedProject(projectId);
    yield* TestClock.setTime(Date.parse("2026-09-04T12:00:00.000Z"));

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const service = yield* ProjectService.make;
      // An imported session arrives settled at its old time, like a thread a shell leaves out.
      const settled = (threadId: ThreadId, settledAt: string) => {
        const event = nativeThreadCreated(projectId, threadId);
        return {
          ...event,
          payload: {
            ...event.payload,
            settledOverride: "settled" as const,
            settledAt: DateTime.makeUnsafe(settledAt),
          },
        };
      };
      yield* eventSink.write({
        events: [nativeThreadCreated(projectId, shown), settled(older, "2026-01-02T00:00:00.000Z")],
      });
      const confirmedAt = yield* eventSink.latestSequence();
      yield* eventSink.write({ events: [settled(added, "2026-01-03T00:00:00.000Z")] });

      const refused = yield* service
        .delete({
          commandId: CommandId.make("command:expected-threads:stale"),
          projectId,
          force: true,
          expectedThreadIds: [shown],
          snapshotSequence: confirmedAt,
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "ProjectInvalidError");
      assert.isTrue(Option.isSome(yield* service.getById(projectId)));
      for (const threadId of [shown, older, added]) {
        assert.isNull((yield* projections.getThread(threadId)).deletedAt);
      }

      yield* service.delete({
        commandId: CommandId.make("command:expected-threads:current"),
        projectId,
        force: true,
        expectedThreadIds: [shown],
        snapshotSequence: yield* eventSink.latestSequence(),
      });
      assert.isTrue(Option.isNone(yield* service.getById(projectId)));
      for (const threadId of [shown, older, added]) {
        assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
      }
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);
