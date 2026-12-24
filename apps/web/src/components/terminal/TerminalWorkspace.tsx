import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  AuthOrchestrationReadScope,
  type OrchestrationV2ProjectedTurnItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useGT, useMessages } from "gt-react";
import { Check, Radio, SquareTerminal, X } from "lucide-react";
import { createContext, useState, type ReactNode } from "react";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { focusTerminal } from "~/lib/terminalFocus";
import { useTimelineVisibleTurnItems } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { commandResultState } from "./TerminalCommandResult.logic";
import { useTerminalActions } from "./TerminalCommand";
import "./terminalWorkspace.css";

type Report = OrchestrationV2ProjectedTurnItem;
export const TerminalWorkspaceContext = createContext<{
  panel: boolean;
  following: boolean;
  reading: boolean;
  report: Report | null;
  clear: () => void;
  sessions: (close: () => void, label: (id: string) => string) => ReactNode;
} | null>(null);

export function TerminalWorkspace({
  threadRef,
  visible,
  known,
  activeId,
  drawer,
  projectName,
  children,
}: {
  threadRef: ScopedThreadRef;
  visible: boolean;
  known: readonly KnownTerminalSession[] | null;
  activeId: string;
  projectName: string;
  drawer?: { ids: readonly string[]; activate: (id: string) => void };
  children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const actions = useTerminalActions(threadRef);
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const timeline = useTimelineVisibleTurnItems(visible && actions && canRead ? threadRef : null);
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const [selection, select] = useState<{ shell: string; item: string | null } | null>(null);
  if (selection && (selection.shell !== activeId || (drawer && actions?.report))) select(null);
  const commands = timeline.filter(
    (entry) =>
      entry.sourceThreadId === threadRef.threadId && entry.item.type === "command_execution",
  );
  const report =
    selection && selection.shell === activeId
      ? ((selection.item === null
          ? commands.at(-1)
          : commands.find((entry) => entry.sourceItemId === selection.item)) ?? null)
      : null;
  const clear = () => {
    select(null);
    if (drawer) actions?.show(null);
  };
  const choose = (item: string | null) => {
    if (drawer) actions?.show(null);
    select({ shell: activeId, item });
  };
  const shells = drawer
    ? drawer.ids.map((id) => ({ id, activate: () => drawer.activate(id) }))
    : surfaces.flatMap((surface) =>
        surface.kind === "terminal"
          ? surface.terminalIds.map((id) => ({
              id,
              activate: () => {
                useRightPanelStore.getState().activateTerminal(threadRef, surface.id, id);
                focusTerminal(threadRef, id);
              },
            }))
          : [],
      );
  const sessions = (close: () => void, label: (id: string) => string) => (
    <div data-cq-session-list="">
      <strong data-cq-terminal-project="">{projectName}</strong>
      <h3>{gt`Sessions`}</h3>
      {shells.map(({ id, activate }) => {
        const summary = known?.find((session) => session.target.terminalId === id)?.state.summary;
        const name =
          drawer || id === activeId
            ? label(id)
            : resolveTerminalSessionLabel(id, summary ?? null, messages);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={!selection && !(drawer && actions?.report) && activeId === id}
            onClick={() => {
              clear();
              close();
              activate();
            }}
          >
            <SquareTerminal size={14} />
            <span>
              <strong>{name}</strong>
              <small>
                {summary?.hasRunningSubprocess ? gt`Running` : (summary?.cwd ?? gt`Shell`)}
              </small>
            </span>
            {summary?.hasRunningSubprocess && <i className="cq-term-led" />}
          </button>
        );
      })}
      {actions && canRead ? (
        <>
          <button
            type="button"
            aria-pressed={selection?.item === null}
            onClick={() => {
              choose(null);
              close();
            }}
          >
            <Radio size={14} />
            <span>
              <strong>{gt`Follow agent`}</strong>
              <small>{gt`Latest command`}</small>
            </span>
          </button>
          {commands.length ? (
            <details>
              <summary>{gt`Command history`}</summary>
              {commands
                .slice(-20)
                .reverse()
                .map((entry) => {
                  if (entry.item.type !== "command_execution") return null;
                  const state = commandResultState(entry.item);
                  const command = commandDisplayText(entry.item.input);
                  const status =
                    state === "failed"
                      ? gt`Failed`
                      : state === "passed"
                        ? gt`Passed`
                        : state === "running"
                          ? gt`Running`
                          : gt`Stopped`;
                  return (
                    <button
                      type="button"
                      key={entry.sourceItemId}
                      data-state={state}
                      aria-pressed={selection?.item === entry.sourceItemId}
                      onClick={() => {
                        choose(entry.sourceItemId);
                        close();
                      }}
                    >
                      {state === "passed" ? (
                        <Check size={13} />
                      ) : state === "failed" ? (
                        <X size={13} />
                      ) : (
                        <SquareTerminal size={13} />
                      )}
                      <code>{command}</code>
                      <span className="sr-only">{status}</span>
                    </button>
                  );
                })}
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
  return (
    <TerminalWorkspaceContext
      value={{
        panel: !drawer,
        following: selection?.item === null,
        reading: selection !== null,
        report,
        clear,
        sessions,
      }}
    >
      {children}
    </TerminalWorkspaceContext>
  );
}
