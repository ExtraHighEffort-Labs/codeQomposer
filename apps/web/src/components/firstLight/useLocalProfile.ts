import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useShallow } from "zustand/react/shallow";

import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentShell } from "../../state/shell";
import { collectLocalProfile, type LocalProfileResult } from "./useLocalProfile.logic";

export function useLocalProfile(environmentId: EnvironmentId): LocalProfileResult {
  const shell = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { draftsByThreadKey, draftThreadsByThreadKey } = useComposerDraftStore(
    useShallow((state) => ({
      draftsByThreadKey: state.draftsByThreadKey,
      draftThreadsByThreadKey: state.draftThreadsByThreadKey,
    })),
  );

  const machine =
    serverConfig?.hostname?.trim() ||
    serverConfig?.environment.label.trim() ||
    presentation?.entry.target.label.trim() ||
    "";
  const snapshot = Option.getOrNull(shell.snapshot);

  return collectLocalProfile({
    environmentId,
    machine,
    user: null,
    status: shell.status,
    snapshot,
    draftsByThreadKey,
    draftThreadsByThreadKey,
    hasUserContent: composerDraftHasUserContent,
  });
}
