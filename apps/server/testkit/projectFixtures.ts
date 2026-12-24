import { EventId, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";

const createdAt = "2026-01-01T00:00:00.000Z";

/** Adds the project row a thread needs, without a log event. Any existing row, deleted or not, stays. */
export const seedProject = Effect.fn("ProjectFixtures.seedProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* ProjectStore.make;
  if (Option.isSome(yield* projects.get(projectId, { includeDeleted: true }))) return;
  yield* projects.apply({
    sequence: 0,
    eventId: EventId.make(`seed:${projectId}`),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Test project",
      workspaceRoot: `/work/${projectId}`,
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
});

/**
 * Gives each new thread's project a row before the real orchestrator sees the command. For tests that
 * only name a project; tests about projects create their own.
 */
export const layerSeededOrchestrator = Layer.effect(
  Orchestrator.OrchestratorV2,
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    return Orchestrator.OrchestratorV2.of({
      ...orchestrator,
      dispatch: (command) =>
        command.type === "thread.create"
          ? seedProject(command.projectId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.orDie,
              Effect.andThen(orchestrator.dispatch(command)),
            )
          : orchestrator.dispatch(command),
    });
  }),
);
