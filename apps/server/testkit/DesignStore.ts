import {
  EventId,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesignSandbox from "../src/design/DesignSandbox.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as Settings from "../src/serverSettings.ts";
import { seedProject } from "./projectFixtures.ts";

export const designProjectId = ProjectId.make("project-design");
const instanceId = ProviderInstanceId.make("codex");

/** The real design store, over an empty in-memory database, with the caller's settings. */
export const layerWithSettings = DesignSandbox.layer.pipe(
  Layer.provideMerge(Layer.merge(ProjectionStore.layer, ProjectStore.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

export const layer = layerWithSettings.pipe(Layer.provide(Settings.layerTest()));

export const putThread = Effect.fn("DesignStore.putThread")(function* (
  threadId: ThreadId,
  options: {
    readonly worktreePath?: string;
    readonly deleted?: boolean;
    readonly projectId?: ProjectId;
  } = {},
) {
  const { projectId = designProjectId } = options;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  yield* seedProject(projectId);
  const thread: OrchestrationV2AppThread = {
    id: threadId,
    projectId,
    title: "Design",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: options.worktreePath ?? null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: options.deleted === true ? now : null,
  };
  yield* store.apply({
    id: EventId.make(`event:${threadId}:${options.deleted === true ? "deleted" : "created"}`),
    type: options.deleted === true ? "thread.deleted" : "thread.created",
    threadId,
    occurredAt: now,
    payload: thread,
  });
});
