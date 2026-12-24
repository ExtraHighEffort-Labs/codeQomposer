import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationReadScope, type MachineHandoff } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Inbox, RefreshCw, X } from "lucide-react";
import { useRef } from "react";
import { useComposerDraftStore, useComposerThreadDraft } from "~/composerDraftStore";
import { readThreadShell } from "~/state/entities";
import { readEnvironment } from "~/state/environments";
import { readEnvironmentScope } from "~/state/session";
import { rememberTimelinePosition } from "../chat/timelineScrollAnchoring";
import { receivedPrompt } from "./Harbor.logic";
import type { Machine } from "./types";
import { useMachineInbox } from "./useMachineHandoff";

interface InboxProps {
  readonly machine: Machine;
  readonly onReceive: (item: MachineHandoff) => void;
}

function IncomingWorkspace({
  machine,
  item,
  onReceive,
  busy,
  onDismiss,
}: InboxProps & {
  item: MachineHandoff;
  busy: boolean;
  onDismiss: () => void;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(machine.id, item.threadId);
  const draft = useComposerThreadDraft(threadRef);
  const thread = machine.threads.find(
    (t) => t.id === item.threadId && t.projectId === item.projectId,
  );
  const project = machine.projects.find((p) => p.id === item.projectId);
  const apply = (withText: boolean) => {
    const state = useComposerDraftStore.getState();
    if (
      !thread ||
      !project ||
      busy ||
      readEnvironment(machine.id)?.connection.phase !== "connected" ||
      !readEnvironmentScope(machine.id, AuthOrchestrationReadScope) ||
      readThreadShell(threadRef)?.projectId !== item.projectId
    )
      return;
    if (withText) {
      const current = state.getComposerDraft(threadRef) ?? { prompt: "" };
      if (current.prompt !== draft.prompt) return;
      const next = receivedPrompt(current.prompt, item.draft);
      if (next !== current.prompt) state.setPrompt(threadRef, next);
      if (useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt !== next) return;
    }
    if (item.timeline) rememberTimelinePosition(scopedThreadKey(threadRef), item.timeline, false);
    onReceive(withText ? item : { ...item, draft: null });
  };
  return (
    <article data-harbor-incoming="">
      <span>
        {gt`From ${{ device: item.sourceLabel }} · ${{
          time: new Date(item.sentAtMs).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          }),
        }}`}
      </span>
      <strong>
        {thread && project
          ? gt`${{ project: project.title }} / ${{ thread: thread.title }}`
          : gt`Conversation unavailable`}
      </strong>
      {thread && item.file ? (
        <code>
          {item.file.path}
          {item.file.line ? " · " + item.file.line : null}
        </code>
      ) : null}
      {thread && item.draft ? (
        <>
          <blockquote>{item.draft}</blockquote>
          <p>
            {draft.prompt
              ? gt`Your current draft stays. You can append this text or open without it.`
              : gt`You can keep this text as an unsent draft.`}
          </p>
        </>
      ) : null}
      <div data-harbor-actions="">
        <button type="button" disabled={busy} onClick={onDismiss}>
          {gt`Dismiss`}
        </button>
        {thread && project && (
          <button type="button" disabled={busy} onClick={() => apply(false)}>
            {item.draft ? gt`Open without draft` : gt`Open workspace`}
          </button>
        )}
        {thread && project && item.draft && (
          <button
            type="button"
            data-mc-button="primary"
            disabled={busy}
            onClick={() => apply(true)}
          >
            {draft.prompt ? gt`Append draft and open` : gt`Open with draft`}
          </button>
        )}
      </div>
    </article>
  );
}

export function HarborInbox({ machine, onReceive }: InboxProps) {
  const gt = useGT();
  const dialog = useRef<HTMLDialogElement>(null);
  const { items, error, busy, refresh, dismiss } = useMachineInbox(machine);
  const label = gt`Incoming workspaces`;
  const remove = (item: MachineHandoff) => void dismiss(item.id).catch(() => undefined);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        data-harbor-inbox=""
        data-empty={items.length === 0}
        onClick={() => {
          dialog.current?.showModal();
          refresh();
        }}
      >
        <Inbox size={16} aria-hidden />
        <span>{label}</span>
        {items.length > 0 && <strong>{items.length}</strong>}
      </button>
      <dialog data-harbor-dialog="" ref={dialog} aria-label={label}>
        <header>
          <h2>{label}</h2>
          <button type="button" aria-label={gt`Refresh`} disabled={busy} onClick={refresh}>
            <RefreshCw size={16} aria-hidden />
          </button>
          <button type="button" aria-label={gt`Close`} onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <p>{gt`Files and running work stay on ${{ host: machine.label }}.`}</p>
        {error ? <p role="alert">{error}</p> : null}
        {!items.length && !error ? (
          <p role="status">{busy ? gt`Checking for workspaces…` : gt`No incoming workspaces.`}</p>
        ) : null}
        {items.map((item) => (
          <IncomingWorkspace
            key={item.id}
            machine={machine}
            item={item}
            busy={busy}
            onDismiss={() => remove(item)}
            onReceive={(received) => {
              dialog.current?.close();
              remove(item);
              onReceive(received);
            }}
          />
        ))}
      </dialog>
    </>
  );
}
