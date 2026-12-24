import { useAtomValue } from "@effect/atom-react";
import {
  environmentSessionGenerationAtom,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionId,
  type MachineHandoff,
  type MachineHandoffInput,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useNowMinute } from "../../hooks/useNowMinute";
import { subscribeDocumentReturn } from "../../lib/documentActivity";
import { authEnvironment } from "../../state/auth";
import { machineHandoffEnvironment } from "../../state/machineHandoff";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  formatHandoffError,
  handoffListsEqual,
  isUnsupportedHandoffError,
  type InboxRefreshTrigger,
  type MachineHandoffTarget,
  resolveHandoffSessions,
  shouldRefreshInbox,
  validateHandoffSend,
} from "./machineHandoff.logic";
import type { Machine, MachineWorkspaceProps } from "./types";

const EMPTY_INBOX: readonly MachineHandoff[] = [];

export interface UseMachineHandoffResult {
  readonly viewerLabel: string;
  readonly targets: readonly { readonly id: AuthSessionId; readonly label: string }[];
  readonly send: (input: MachineHandoffInput) => Promise<void>;
  readonly busy: boolean;
  readonly error: string | null;
}

export interface UseMachineInboxResult {
  readonly items: readonly MachineHandoff[];
  readonly refresh: () => void;
  readonly dismiss: (id: string) => Promise<void>;
  readonly busy: boolean;
  readonly error: string | null;
}

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

export function useMachineHandoff(props: MachineWorkspaceProps): UseMachineHandoffResult {
  const resolve = useMessages();
  const environmentId = props.machine.id;
  const projectId = props.project.id;
  const threadId = props.thread.id;
  const workspaceKey = `${environmentId}\n${projectId}\n${threadId}`;
  const connected = props.machine.environment.connection.phase === "connected";
  const canReadOrchestration = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canOperateOrchestration = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const accessChangesAtom =
    connected && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null;
  const authAccessChanges = useEnvironmentQuery(accessChangesAtom, resolve);
  const sendCommand = useAtomCommand(machineHandoffEnvironment.send, {
    reportFailure: false,
    reportDefect: false,
  });

  const nowMinuteMs = Date.parse(`${useNowMinute()}:00Z`);
  const snapshot =
    authAccessChanges.data?.type === "snapshot" ? authAccessChanges.data.payload : null;
  const { viewerLabel, targets, targetsKnown } = resolveHandoffSessions({
    snapshot,
    nowMs: nowMinuteMs,
    resolve,
  });
  const [lastViewer, setLastViewer] = useState<{ key: string; name: string } | null>(null);
  if (snapshot && (lastViewer?.key !== workspaceKey || lastViewer.name !== viewerLabel)) {
    setLastViewer({ key: workspaceKey, name: viewerLabel });
  }

  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);

  const mountedRef = useRef(false);
  const activeKeyRef = useRef(workspaceKey);
  const sendingKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount and active workspace identity so late send settlements never update a different host or unmounted hook
  useEffect(() => {
    mountedRef.current = true;
    activeKeyRef.current = workspaceKey;
    return () => {
      mountedRef.current = false;
    };
  }, [workspaceKey]);

  const send = async (input: MachineHandoffInput): Promise<void> => {
    const callKey = workspaceKey;
    const callEnvironmentId = environmentId;
    if (sendingKeyRef.current === callKey) {
      const message = resolve(msg("A transfer is already in progress."));
      throw new Error(message);
    }

    const validation = validateHandoffSend({
      handoff: input,
      projectId,
      threadId,
      connected,
      canReadOrchestration,
      canReadAccess,
      canOperateOrchestration,
      targetsKnown,
      targets: targets satisfies readonly MachineHandoffTarget[],
      resolve,
    });
    if (!validation.ok) {
      if (mountedRef.current && activeKeyRef.current === callKey) {
        setErrorState({ key: callKey, message: validation.message });
      }
      throw new Error(validation.message);
    }

    sendingKeyRef.current = callKey;
    setErrorState((previous) => (previous?.key === callKey ? null : previous));
    setSendingKey(callKey);
    return sendCommand({ environmentId: callEnvironmentId, input })
      .then((result) => {
        if (AsyncResult.isFailure(result)) {
          const message = formatHandoffError(result.cause, "send", resolve);
          if (mountedRef.current && activeKeyRef.current === callKey) {
            setErrorState({ key: callKey, message });
          }
          throw new Error(message);
        }
        if (mountedRef.current && activeKeyRef.current === callKey) {
          setErrorState((previous) => (previous?.key === callKey ? null : previous));
        }
      })
      .finally(() => {
        if (sendingKeyRef.current === callKey) {
          sendingKeyRef.current = null;
        }
        if (mountedRef.current) {
          setSendingKey((previous) => (previous === callKey ? null : previous));
        }
      });
  };

  const actionError = errorState?.key === workspaceKey ? errorState.message : null;
  const error = actionError ?? authAccessChanges.error;

  return {
    viewerLabel: !connected && lastViewer?.key === workspaceKey ? lastViewer.name : viewerLabel,
    targets,
    send,
    busy: sendingKey === workspaceKey,
    error,
  };
}

export function useMachineInbox(machine: Machine): UseMachineInboxResult {
  const resolve = useMessages();
  const environmentId = machine.id;
  const connected = machine.environment.connection.phase === "connected";
  const canReadOrchestration = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const sessionGeneration = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const sessionKey = `${environmentId}\n${sessionGeneration}`;

  const inboxCommand = useAtomCommand(machineHandoffEnvironment.inbox, {
    reportFailure: false,
    reportDefect: false,
  });
  const dismissCommand = useAtomCommand(machineHandoffEnvironment.dismiss, {
    reportFailure: false,
    reportDefect: false,
  });

  const [itemsState, setItemsState] = useState<{
    readonly key: string;
    readonly items: readonly MachineHandoff[];
  }>({ key: sessionKey, items: EMPTY_INBOX });
  const [busyState, setBusyState] = useState<{
    readonly key: string;
    readonly count: number;
  }>({ key: environmentId, count: 0 });
  const [errorState, setErrorState] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);

  const mountedRef = useRef(false);
  const activeEnvRef = useRef<string>(environmentId);
  const activeSessionKeyRef = useRef<string>(sessionKey);
  const seenEnvRef = useRef<string | null>(null);
  const lastSessionKeyRef = useRef<string | null>(null);
  const lastAttemptRef = useRef<{ readonly envId: string; readonly atMs: number } | null>(null);
  const inFlightRef = useRef<{ readonly key: string; readonly id: number } | null>(null);
  const unsupportedSessionKeyRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const inboxVersionRef = useRef(0);
  const dismissingRef = useRef<Map<string, Promise<void>>>(new Map());

  const beginBusy = (envId: string) => {
    setBusyState((previous) =>
      previous.key === envId ? { key: envId, count: previous.count + 1 } : { key: envId, count: 1 },
    );
  };

  const endBusy = (envId: string) => {
    if (!mountedRef.current) return;
    setBusyState((previous) =>
      previous.key === envId ? { key: envId, count: Math.max(0, previous.count - 1) } : previous,
    );
  };

  const runRefresh = (trigger: InboxRefreshTrigger) => {
    const callEnvId = environmentId;
    const callSessionKey = sessionKey;
    const nowMs = Date.now();
    const lastAttemptAtMs =
      lastAttemptRef.current?.envId === callEnvId ? lastAttemptRef.current.atMs : null;

    if (
      !shouldRefreshInbox({
        trigger,
        connected,
        canReadOrchestration,
        visible: isDocumentVisible(),
        inFlight: inFlightRef.current?.key === callSessionKey,
        unsupported: unsupportedSessionKeyRef.current === callSessionKey,
        nowMs,
        lastAttemptAtMs,
      })
    ) {
      return;
    }

    const requestId = ++requestSeqRef.current;
    const startedVersion = inboxVersionRef.current;
    lastAttemptRef.current = { envId: callEnvId, atMs: nowMs };
    inFlightRef.current = { key: callSessionKey, id: requestId };
    beginBusy(callEnvId);

    void inboxCommand({ environmentId: callEnvId, input: {} })
      .then((result) => {
        if (!mountedRef.current || activeSessionKeyRef.current !== callSessionKey) return;
        if (AsyncResult.isSuccess(result)) {
          if (unsupportedSessionKeyRef.current === callSessionKey) {
            unsupportedSessionKeyRef.current = null;
          }
          setErrorState((previous) => (previous?.key === callEnvId ? null : previous));
          if (startedVersion !== inboxVersionRef.current) return;
          const nextItems = result.value.length === 0 ? EMPTY_INBOX : result.value;
          setItemsState((previous) => {
            if (previous.key === callSessionKey && handoffListsEqual(previous.items, nextItems)) {
              return previous;
            }
            return { key: callSessionKey, items: nextItems };
          });
          return;
        }

        if (isAtomCommandInterrupted(result)) return;
        if (isUnsupportedHandoffError(result.cause)) {
          unsupportedSessionKeyRef.current = callSessionKey;
          setErrorState((previous) => (previous?.key === callEnvId ? null : previous));
          setItemsState((previous) =>
            previous.key === callSessionKey && previous.items.length === 0
              ? previous
              : { key: callSessionKey, items: EMPTY_INBOX },
          );
          return;
        }

        const message = formatHandoffError(result.cause, "inbox", resolve);
        setErrorState({ key: callEnvId, message });
      })
      .finally(() => {
        if (inFlightRef.current?.id === requestId) {
          inFlightRef.current = null;
        }
        endBusy(callEnvId);
      });
  };

  const refreshFromEffect = useEffectEvent((trigger: InboxRefreshTrigger) => {
    runRefresh(trigger);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes inbox checks with host connection changes and window focus/visibility events
  useEffect(() => {
    mountedRef.current = true;
    activeEnvRef.current = environmentId;
    activeSessionKeyRef.current = sessionKey;

    if (!connected || !canReadOrchestration) {
      return () => {
        mountedRef.current = false;
      };
    }

    if (lastSessionKeyRef.current !== sessionKey) {
      const sameHost = seenEnvRef.current === environmentId;
      seenEnvRef.current = environmentId;
      lastSessionKeyRef.current = sessionKey;
      if (unsupportedSessionKeyRef.current !== sessionKey) {
        unsupportedSessionKeyRef.current = null;
      }
      refreshFromEffect(sameHost ? "connection" : "mount");
    }

    const unsubscribe = subscribeDocumentReturn(() => {
      refreshFromEffect("focus");
    });
    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, [environmentId, connected, canReadOrchestration, sessionKey]);

  const refresh = () => {
    runRefresh("manual");
  };

  const dismiss = (id: string): Promise<void> => {
    const callEnvId = environmentId;
    if (!connected) {
      const message = resolve(msg("Reconnect to this machine before dismissing this transfer."));
      if (mountedRef.current && activeEnvRef.current === callEnvId) {
        setErrorState({ key: callEnvId, message });
      }
      return Promise.reject(new Error(message));
    }
    if (!canReadOrchestration) {
      const message = resolve(
        msg("This connection does not have permission to dismiss transfers."),
      );
      if (mountedRef.current && activeEnvRef.current === callEnvId) {
        setErrorState({ key: callEnvId, message });
      }
      return Promise.reject(new Error(message));
    }
    if (id.trim().length === 0) {
      const message = resolve(msg("Transfer id is missing."));
      if (mountedRef.current && activeEnvRef.current === callEnvId) {
        setErrorState({ key: callEnvId, message });
      }
      return Promise.reject(new Error(message));
    }

    const dismissKey = `${sessionKey}\n${id}`;
    const existing = dismissingRef.current.get(dismissKey);
    if (existing !== undefined) return existing;

    inboxVersionRef.current += 1;
    beginBusy(callEnvId);

    const promise = dismissCommand({ environmentId: callEnvId, input: { id } })
      .then((result) => {
        if (AsyncResult.isFailure(result)) {
          const message = formatHandoffError(result.cause, "dismiss", resolve);
          if (mountedRef.current && activeEnvRef.current === callEnvId) {
            setErrorState({ key: callEnvId, message });
          }
          throw new Error(message);
        }
        inboxVersionRef.current += 1;
        if (mountedRef.current && activeSessionKeyRef.current === sessionKey) {
          setErrorState((previous) => (previous?.key === callEnvId ? null : previous));
          setItemsState((previous) => {
            if (previous.key !== sessionKey) return previous;
            const next = previous.items.filter((item) => item.id !== id);
            return next.length === previous.items.length
              ? previous
              : { key: sessionKey, items: next.length === 0 ? EMPTY_INBOX : next };
          });
        }
      })
      .finally(() => {
        dismissingRef.current.delete(dismissKey);
        endBusy(callEnvId);
      });

    dismissingRef.current.set(dismissKey, promise);
    return promise;
  };

  return {
    items:
      connected && canReadOrchestration && itemsState.key === sessionKey
        ? itemsState.items
        : EMPTY_INBOX,
    refresh,
    dismiss,
    busy: busyState.key === environmentId && busyState.count > 0,
    error: canReadOrchestration && errorState?.key === environmentId ? errorState.message : null,
  };
}
