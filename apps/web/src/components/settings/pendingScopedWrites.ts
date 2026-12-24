import type { EnvironmentId, ServerSettings, ServerSettingsPatch } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironment } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import {
  createPendingScopedWritesAtom,
  createScopedSettingsWriter,
  type PendingScopedWrite,
  type planScopedSettingsPatch,
  settlePendingScopedWrites,
} from "./scopedSettings";

export const pendingScopedWritesAtom = createPendingScopedWritesAtom(
  environmentPresentations.serverConfigsAtom,
);

const readSettings = (id: EnvironmentId) => readEnvironment(id)?.serverConfig?.settings;

export const createPendingSettingsWriter = () =>
  createScopedSettingsWriter(
    (id) => readSettings(id) ?? null,
    () => appAtomRegistry.get(pendingScopedWritesAtom),
  );

export function beginScopedSettingsSave(
  serverWrites: ReturnType<typeof planScopedSettingsPatch>["serverWrites"],
  planner: NonNullable<PendingScopedWrite["plan"]>,
) {
  const save = {};
  appAtomRegistry.update(pendingScopedWritesAtom, (writes) => [
    ...writes,
    ...serverWrites.map((write) => ({ ...write, save, plan: planner })),
  ]);
  return {
    /** Shows the patch as it was sent instead of planning it again. */
    markSent: (environmentId: EnvironmentId, patch: ServerSettingsPatch) =>
      appAtomRegistry.update(pendingScopedWritesAtom, (writes) =>
        writes.map((write) =>
          write.save === save && write.environmentId === environmentId
            ? { ...write, patch, plan: undefined }
            : write,
        ),
      ),
    settle: (environmentId: EnvironmentId, saved?: ServerSettings) =>
      appAtomRegistry.update(pendingScopedWritesAtom, (writes) =>
        settlePendingScopedWrites(writes, { save, environmentId }, readSettings, saved),
      ),
  };
}
