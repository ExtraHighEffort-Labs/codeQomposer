import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type RunId, type ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { msg, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readEnvironment,
  readEnvironmentProviders,
  useEnvironment,
} from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  useEnvironmentThread,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { draftSendState } from "../chat/chatViewSend";
import { readFreshSessionArm, useFreshSessionArmed } from "../chat/freshSessionArms";
import { finishSiteTurn, watchForFinishedSite } from "../preview/finishedSiteTurns";
import {
  evaluateRunResume,
  evaluateRunResumeChoice,
  shouldWatchFinishedSite,
} from "./runResume.logic";
import { retryChoiceAvailable } from "./runsAccounts.logic";
import type { RetryChoice, RunItem } from "./types";

function readLiveProviderEntries(
  environmentId: RunItem["shell"]["environmentId"],
  projectId: RunItem["shell"]["projectId"],
  serverConfig: Pick<ServerConfig, "settings"> | null,
): readonly ProviderInstanceEntry[] | null {
  const providers = readEnvironmentProviders(environmentId);
  if (providers === undefined) return null;
  const derived = deriveProviderInstanceEntries(providers);
  return serverConfig === null
    ? derived
    : applyProviderInstanceSettings(derived, serverConfig.settings, projectId);
}

async function withSendLock(
  lock: { current: boolean },
  work: () => Promise<void>,
  failed: () => void,
) {
  lock.current = true;
  try {
    await work();
  } catch (error) {
    failed();
    throw error;
  } finally {
    lock.current = false;
  }
}

export function useRunResume(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
): {
  readonly allowed: boolean;
  readonly resume: (
    choice: RetryChoice,
    expected: RunId,
    preserveThreadModel?: boolean,
  ) => Promise<void>;
} {
  const m = useMessages();
  const environmentId = item.shell.environmentId;
  const threadId = item.shell.id;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(threadRef);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const environment = useEnvironment(environmentId);
  const threadState = useEnvironmentThread(environmentId, threadId);
  const managedPolicy = useManagedPolicy(environmentId);
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );
  const isFreshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const liveShell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const allowed =
    entries.some((entry) => entry.enabled && entry.isAvailable) &&
    evaluateRunResume({
      item,
      canOperate,
      environmentConnected: environment !== null && environment.connection.phase === "connected",
      threadState: {
        status: threadState.status,
        error: Option.getOrNull(Option.map(threadState.error, (error) => error.message)),
        projection: Option.getOrNull(threadState.data),
      },
      liveShell,
      sendInFlight: draftSendState(routeThreadKey).sendInFlight.current,
      isRevertingCheckpoint,
      isFreshSessionArmed,
      managedPolicy,
      resolve: m,
    }).ok;

  const resume = async (
    choice: RetryChoice,
    expected: RunId,
    preserveThreadModel?: boolean,
  ): Promise<void> => {
    const liveEnvironment = readEnvironment(environmentId);
    const liveThreadState = appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef));
    const liveProjection = Option.getOrNull(liveThreadState.data);
    const liveCurrentShell = appAtomRegistry.get(
      environmentThreadShells.quietThreadShellAtom(threadRef),
    );
    const liveServerConfig =
      appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
    if (preserveThreadModel && liveServerConfig?.environment.capabilities.runScopedModel !== true) {
      throw new Error(m(msg("Update this environment to switch accounts for one run.")));
    }
    const liveEntries = readLiveProviderEntries(
      environmentId,
      liveProjection?.thread.projectId ?? item.shell.projectId,
      liveServerConfig,
    );
    if (liveEntries === null) {
      throw new Error(m(msg("Provider status is still loading for this environment.")));
    }
    const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
    const checked = evaluateRunResumeChoice({
      item,
      expected,
      choice,
      liveEntries,
      isChoiceAvailable: (candidate, availableEntries) =>
        retryChoiceAvailable(item, availableEntries, candidate),
      canOperate: readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      environmentConnected:
        liveEnvironment !== null && liveEnvironment.connection.phase === "connected",
      threadState: {
        status: liveThreadState.status,
        error: Option.getOrNull(Option.map(liveThreadState.error, (error) => error.message)),
        projection: liveProjection,
      },
      liveShell: liveCurrentShell,
      sendInFlight: sendInFlightRef.current,
      isRevertingCheckpoint: useComposerDraftStore
        .getState()
        .rewindingThreadKeys.has(routeThreadKey),
      isFreshSessionArmed: readFreshSessionArm(routeThreadKey) !== undefined,
      managedPolicy: liveServerConfig?.managedPolicy,
      resolve: m,
    });
    if (!checked.ok) {
      throw new Error(checked.reason);
    }

    const messageId = newMessageId();
    const watching = shouldWatchFinishedSite(checked.projection);
    await withSendLock(
      sendInFlightRef,
      async () => {
        if (watching) {
          watchForFinishedSite(threadRef, messageId, checked.projection.thread.runtimeMode);
        }
        const result = await startThreadTurn({
          environmentId,
          input: {
            threadId,
            manualContinuationOfRunId: checked.resumableRunId,
            ...(preserveThreadModel ? { preserveThreadModel: true } : {}),
            modelSelection: checked.selection,
            message: {
              messageId,
              role: "user",
              text: "",
              attachments: [],
            },
            runtimeMode: checked.projection.thread.runtimeMode,
            interactionMode: checked.projection.thread.interactionMode,
            dispatchMode: "start",
          },
        });
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) {
            throw new Error(
              m(msg("Resuming was interrupted. Check the conversation before trying again.")),
            );
          }
          const error = squashAtomCommandFailure(result);
          throw new Error(thrownErrorMessage(error, m) ?? m(msg("Could not resume this run.")));
        }
      },
      () => {
        if (watching) finishSiteTurn(messageId);
      },
    );
  };

  return { allowed, resume };
}
