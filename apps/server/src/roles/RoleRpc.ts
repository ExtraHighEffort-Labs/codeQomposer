import {
  RoleError,
  type ProposeRoleHandoffInput,
  type RoleRef,
  type RoleTeamInput,
  visibleFeatures,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import type { RoleMemory } from "./RoleMemory.ts";
import type { RoleStore } from "./RoleStore.ts";
import type { RoleService } from "./RoleService.ts";

const unavailable = () =>
  new RoleError({ message: "Agent Team is unavailable for this project or chat." });

export function makeRoleRpc(
  store: RoleStore["Service"],
  service: RoleService["Service"],
  memory: RoleMemory["Service"],
  projects: Pick<ProjectStoreV2["Service"], "get">,
  threads: Pick<ThreadManagementService["Service"], "getThreadShell">,
  settings: Pick<ServerSettingsService["Service"], "getSettings">,
) {
  const check = Effect.fn("RoleRpc.check")(function* ({ projectId, threadId }: RoleTeamInput) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    if (!current.features.roles) return yield* unavailable();
    const project = yield* projects.get(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* unavailable();
    if (threadId !== undefined) {
      const thread = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (thread?.projectId !== projectId || thread.deletedAt !== null) return yield* unavailable();
    }
  });

  const checkStudio = Effect.fn("RoleRpc.checkStudio")(function* (input: RoleTeamInput) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    if (!visibleFeatures(current.features).studioRoom) return yield* unavailable();
    yield* check(input);
  });

  const command =
    <A extends RoleTeamInput, B>(
      execute: (input: A) => Effect.Effect<B, RoleError>,
      allow: (input: A) => Effect.Effect<void, RoleError> = check,
    ) =>
    (input: A) =>
      allow(input).pipe(Effect.andThen(() => execute(input)));
  const watch =
    <A extends RoleTeamInput, B>(
      changes: (input: A) => Stream.Stream<B, RoleError>,
      allow: (input: A) => Effect.Effect<void, RoleError> = check,
    ) =>
    (input: A) =>
      Stream.unwrap(
        allow(input).pipe(Effect.map(() => changes(input).pipe(Stream.tap(() => allow(input))))),
      );
  return {
    changes: watch(store.changes),
    save: command(service.save),
    archive: command(service.archive),
    open: command(service.open),
    propose: command((input: ProposeRoleHandoffInput) => service.propose(input, "human")),
    decide: command(service.decide),
    read: command(store.markRead),
    refresh: command(service.refresh),
    resetChat: command(service.resetChat),
    restoreChat: command(service.restoreChat),
    memoryChanges: watch((input: RoleRef) => memory.changes(input)),
    saveMemory: command(memory.save),
    refreshMemory: command(service.refreshMemory),
    studioChanges: watch(service.studioChanges, checkStudio),
    studioSend: command(service.studioSend, checkStudio),
    studioStop: command(service.studioStop, checkStudio),
  };
}
