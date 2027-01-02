import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { delegatedRunId, type StudioTeamTurn } from "@t3tools/client-runtime/state/studio-desks";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useQuietThreadShellSelector } from "~/state/entities";
import { roleEnvironment } from "~/state/roles";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button, type ButtonSize, type ButtonVariant } from "../ui/button";
import { toastManager } from "../ui/toast";
import { canInterruptTurn, useStudioCollaboration } from "./useStudioCollaboration";

/** Stop goes away with the turn. If it holds focus then, a neighbour or the field takes it. */
function passFocusFrom(button: HTMLButtonElement) {
  if (button.ownerDocument.activeElement !== button) return;
  // Stop team sits beside Auto-collaborate, which a second Enter must not switch.
  const composer = button.closest("[data-studio-collaboration]")
    ? button.closest("[data-studio-talk]")?.querySelector("[data-studio-composer]")
    : button.closest("[data-studio-composer]");
  const around = button.closest("[data-studio-reply], [data-studio-desk]");
  const next =
    composer?.querySelector<HTMLElement>("textarea") ??
    [...(around?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])].find(
      (other) => other !== button,
    );
  next?.focus({ preventScroll: true });
}

/** A ref for a button its own action takes away. */
export const passFocusOnRemoval = (button: HTMLButtonElement) => () => passFocusFrom(button);

/**
 * How a stop reaches the host. `studio.stop` also holds back handoffs the stopped turn still sends.
 * It covers Team Chat only, so a private chat and an older host get the chat's own Stop.
 */
function useStops(environmentId: EnvironmentId, inTeamChat: boolean) {
  const collaborates = useStudioCollaboration(environmentId);
  const permitted = useAtomValue(roleEnvironment.studioStop.permissionAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const studioStop = useAtomCommand(roleEnvironment.studioStop, { reportFailure: false });
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const guarded = collaborates && inTeamChat;
  return { guarded, canStop: guarded ? permitted : canOperate, studioStop, interruptTurn };
}

/** Stops the turn a teammate is running, or what it delegated. Absent while neither runs. */
export function StudioStop({
  environmentId,
  threadId,
  name,
  privateChat = false,
  finishedRunId,
  size = "xs",
  variant = "outline",
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The teammate, for the button's accessible name. */
  readonly name: string;
  /** The role's chat is not part of Team Chat. */
  readonly privateChat?: boolean;
  /** Limits this to work a finished turn delegated, for a message that is already answered. */
  readonly finishedRunId?: RunId | undefined;
  readonly size?: ButtonSize;
  readonly variant?: ButtonVariant;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { guarded, canStop, studioStop, interruptTurn } = useStops(environmentId, !privateChat);
  // Undefined while nothing runs. Null while the run has no ID here yet.
  const runId = useQuietThreadShellSelector(scopeThreadRef(environmentId, threadId), (shell) => {
    if (!shell) return undefined;
    if (canInterruptTurn(shell.runtime)) {
      return finishedRunId === undefined ? (shell.runtime?.activeRunId ?? null) : undefined;
    }
    // Interrupting a turn, all an older host can do, leaves its delegated work running.
    const delegated = guarded ? delegatedRunId(shell, canInterruptTurn) : undefined;
    return finishedRunId === undefined || finishedRunId === delegated ? delegated : undefined;
  });
  const projectId = useQuietThreadShellSelector(
    scopeThreadRef(environmentId, threadId),
    (shell) => shell?.projectId,
  );
  const inFlight = useRef(false);
  const [stopped, setStopped] = useState<typeof runId>();
  if (runId === undefined || projectId === undefined || !canStop) return null;
  const stopping = stopped !== undefined && stopped === runId;

  async function stop(project: ProjectId) {
    if (inFlight.current || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return;
    }
    inFlight.current = true;
    setStopped(runId);
    const input = { threadId, ...(runId && { expectedLatestRunId: runId }) };
    const result = guarded
      ? await studioStop({ environmentId, input: { projectId: project, ...input } })
      : await interruptTurn({ environmentId, input });
    inFlight.current = false;
    if (result._tag === "Success") return;
    setStopped(undefined);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Could not stop ${{ role: name }}`,
      description: atomCommandFailureMessage(result, messages),
    });
  }

  return (
    <Button
      ref={passFocusOnRemoval}
      size={size}
      variant={variant}
      aria-label={stopping ? gt`Stopping ${{ role: name }}` : gt`Stop ${{ role: name }}`}
      onClick={() => void stop(projectId)}
    >
      <SquareIcon aria-hidden className="size-2.5 fill-current" />
      {stopping ? gt`Stopping…` : gt`Stop`}
    </Button>
  );
}

/** Stops everyone answering in Team Chat, and the handoffs between them. Absent while none works. */
export function StudioStopTeam({
  environmentId,
  projectId,
  turns: all,
  size = "xs",
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly turns: readonly StudioTeamTurn[];
  readonly size?: "xs" | "sm-touch";
}) {
  const gt = useGT();
  const messages = useMessages();
  const { guarded, canStop, studioStop, interruptTurn } = useStops(environmentId, true);
  const inFlight = useRef(false);
  const [stopped, setStopped] = useState<ReadonlySet<string>>(new Set());
  const turns = guarded ? all : all.filter(({ run }) => run !== undefined);
  if (turns.length === 0 || !canStop) return null;
  const stopping = turns.every(({ key }) => stopped.has(key));

  async function stop() {
    if (inFlight.current || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return;
    }
    inFlight.current = true;
    setStopped(new Set(turns.map(({ key }) => key)));
    const runs = new Map(turns.map(({ threadId, run }) => [threadId, run?.id]));
    const results = guarded
      ? [await studioStop({ environmentId, input: { projectId } })]
      : await Promise.all(
          Array.from(runs, ([threadId, runId]) =>
            interruptTurn({
              environmentId,
              input: { threadId, ...(runId && { expectedLatestRunId: runId }) },
            }),
          ),
        );
    inFlight.current = false;
    const failures = results.filter((result) => result._tag === "Failure");
    if (failures.length === 0) return;
    setStopped(new Set());
    const failure = failures.find((result) => !isAtomCommandInterrupted(result));
    if (!failure) return;
    toastManager.add({
      type: "error",
      title: gt`Could not stop the team`,
      description: atomCommandFailureMessage(failure, messages),
    });
  }

  return (
    <Button
      ref={passFocusOnRemoval}
      size={size}
      variant="outline"
      aria-label={stopping ? gt`Stopping the team` : gt`Stop team`}
      onClick={() => void stop()}
    >
      <SquareIcon aria-hidden className="size-2.5 fill-current" />
      {stopping ? gt`Stopping…` : gt`Stop team`}
    </Button>
  );
}
