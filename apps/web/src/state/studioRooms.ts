import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type RoleTeam,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { roleEnvironment } from "./roles";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

/** The teams of the projects that have a Studio Room to open, null while one loads. */
export const studioTeamsAtom = Atom.family((keys: string) =>
  Atom.make((get): ReadonlyMap<string, RoleTeam | null> => {
    const teams = new Map<string, RoleTeam | null>();
    for (const key of keys.split("\n")) {
      const project = parseScopedProjectKey(key);
      if (!project) continue;
      const { environmentId, projectId } = project;
      const { roles, studioRoom } = get(serverEnvironment.featuresAtom(environmentId));
      const grants = get(environmentSession.sessionStateAtom(environmentId));
      if (
        !roles ||
        !studioRoom ||
        !sessionHasScope(grants, AuthOrchestrationReadScope) ||
        !sessionHasScope(grants, AuthFilesystemReadScope)
      ) {
        continue;
      }
      const result = get(roleEnvironment.state({ environmentId, input: { projectId } }));
      const loaded = result._tag === "Success" && result.value.projectId === projectId;
      teams.set(key, loaded ? result.value : null);
    }
    return teams;
  }).pipe(Atom.withLabel("studio-teams")),
);
