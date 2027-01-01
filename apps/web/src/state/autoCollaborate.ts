import { useAtomValue } from "@effect/atom-react";
import {
  autoCollaboratePatch,
  type AutoCollaborateState,
  resolveAutoCollaborate,
} from "@t3tools/client-runtime/state/auto-collaborate";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentConnectedWithConfig } from "./environments";
import { useFeatures } from "./features";
import { serverEnvironment } from "./server";

const NO_SAVES_ATOM = Atom.make(0).pipe(Atom.withLabel("web-auto-collaborate-saves:empty"));

/** Saves awaiting an answer, shared so the palette and Team Chat agree. */
const savesInFlightAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`web-auto-collaborate-saves:${environmentId}`)),
);

export interface AutoCollaborateControl extends AutoCollaborateState {
  /** False without permission, while disconnected, and where an administrator locked it. */
  readonly canEdit: boolean;
  /** Whether a save is waiting for the server's answer. */
  readonly pending: boolean;
  /** Saves the project's own choice. Null makes it follow the machine again. */
  readonly save: (value: boolean | null) => void;
}

/** One project's Auto-collaborate choice. Null where its server or features do not offer it. */
export function useAutoCollaborate(
  project: ScopedProjectRef | null,
): AutoCollaborateControl | null {
  const environmentId = project?.environmentId ?? null;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { roles: rolesEnabled } = useFeatures(project?.environmentId);
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const permitted = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const pending =
    useAtomValue(environmentId === null ? NO_SAVES_ATOM : savesInFlightAtom(environmentId)) > 0;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);

  if (project === null) return null;
  const state = resolveAutoCollaborate(config, rolesEnabled, project.projectId);
  if (state === null) return null;
  const canEdit = connected && permitted && state.managedBy === null;

  const save = (value: boolean | null) => {
    const savesInFlight = savesInFlightAtom(project.environmentId);
    const settings = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(project.environmentId),
    );
    if (!canEdit || settings === null || appAtomRegistry.get(savesInFlight) > 0) return;
    const settled = () => appAtomRegistry.update(savesInFlight, (count) => count - 1);
    appAtomRegistry.update(savesInFlight, (count) => count + 1);
    // Checks the grant again as it sends, and says why a save was refused.
    updateSettings(autoCollaboratePatch(settings, project.projectId, value), {
      onSaved: settled,
      onFailed: settled,
    });
  };

  return { ...state, canEdit, pending, save };
}
