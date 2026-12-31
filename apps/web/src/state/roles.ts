import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import { roleThreadIndex } from "@t3tools/client-runtime/state/role-cards";
import { createRoleAtoms } from "@t3tools/client-runtime/state/roles";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const roleEnvironment = createRoleAtoms(connectionAtomRuntime);

export const sidebarTeamsAtom = Atom.family((keys: string) =>
  Atom.make((get) => {
    const available = new Set<string>();
    const teams = [];
    for (const key of keys.split("\n")) {
      const project = parseScopedProjectKey(key);
      if (!project) continue;
      const { environmentId, projectId } = project;
      const features = get(serverEnvironment.featuresAtom(environmentId));
      if (!features.roles) continue;
      const grants = get(environmentSession.sessionStateAtom(environmentId));
      if (
        !sessionHasScope(grants, AuthOrchestrationReadScope) ||
        !sessionHasScope(grants, AuthFilesystemReadScope)
      ) {
        continue;
      }
      available.add(key);
      const result = get(roleEnvironment.state({ environmentId, input: { projectId } }));
      if (result._tag === "Success" && result.value.projectId === projectId) {
        teams.push({ environmentId, team: result.value, studioRoom: features.studioRoom });
      }
    }
    return { available, byThread: roleThreadIndex(teams) };
  }).pipe(Atom.withLabel("sidebar-teams")),
);
