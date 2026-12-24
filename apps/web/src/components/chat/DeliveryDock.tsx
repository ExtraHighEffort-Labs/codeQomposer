import "./DeliveryDock.css";

import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_V2_WS_METHODS,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  CheckIcon,
  CircleHelpIcon,
  CopyIcon,
  PaperclipIcon,
  PencilIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  WifiIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useId } from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { threadTitlesRead } from "../../state/orchestration";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { queuedMessagePreview } from "./queuedMessageEdit";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { resolveDeliveryDockView, type DeliveryDockIconKind } from "./DeliveryDock.logic";
import {
  checkDelivery,
  dismissMessage,
  heldMessageAttachmentTruth,
  returnToDraft,
  sendAgain,
  type HeldMessage,
} from "./messageDelivery";
import { settledThreadRefusal } from "./settledThread";

const threadProjectionRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-projection-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
});

const COPY_TARGET = {
  target: "failed message",
  unavailableMessage: msg("Clipboard API is unavailable while copying failed message."),
  failureMessage: msg("Failed to copy failed message to the clipboard."),
};

const DOCK_ICONS: Record<DeliveryDockIconKind, typeof CircleHelpIcon> = {
  alert: TriangleAlertIcon,
  help: CircleHelpIcon,
  offline: WifiOffIcon,
  online: WifiIcon,
};

export function UnconfirmedMessage({
  message,
  timestampFormat,
}: {
  message: HeldMessage;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const text = queuedMessagePreview(message.snapshot.draftText);
  const sent = message.turn?.input.createdAt;
  const { attachments } = heldMessageAttachmentTruth(message);
  return (
    <div className="chat-content-lane" data-delivery-preview="">
      <div dir="auto">
        {text && <span>{text}</span>}
        {attachments.map((file) => (
          <small key={file.id} data-missing={file.missingBytes ? "" : undefined}>
            <PaperclipIcon size={13} aria-hidden />
            <bdi>{file.name}</bdi>
            {file.missingBytes && <em>{gt`Needs reattach`}</em>}
          </small>
        ))}
      </div>
      <p>
        <CircleHelpIcon size={13} aria-hidden />
        {message.status === "missing"
          ? gt`Message not found`
          : message.status === "sending"
            ? gt`Sending…`
            : message.status === "checking"
              ? gt`Checking…`
              : gt`Delivery unknown`}
        {sent && <time dateTime={sent}> · {formatShortTimestamp(sent, timestampFormat)}</time>}
      </p>
    </div>
  );
}

export function DeliveryDock({
  messages,
  offline,
}: {
  messages: ReadonlyArray<HeldMessage>;
  offline: boolean;
}) {
  if (messages.length === 0) return null;
  return messages.map((message) => (
    <MessageDelivery key={message.messageId} message={message} offline={offline} />
  ));
}

function MessageDelivery({ message, offline }: { message: HeldMessage; offline: boolean }) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const hintId = useId();
  const composerRef = useComposerHandleContext();
  const environmentId = message.threadRef.environmentId;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const readTitles = useAtomCommand(threadTitlesRead, { reportFailure: false });
  const readThread = useAtomCommand(threadProjectionRead, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const requests = { readTitles, readThread, startTurn, refusal: settledThreadRefusal };
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: COPY_TARGET,
    onError: (error) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy message`,
          description: error.message,
        }),
      ),
  });

  const view = resolveDeliveryDockView({ message, offline, canRead, canOperate }, resolveMessage);
  const Icon = DOCK_ICONS[view.icon];
  const text = message.snapshot.draftText;

  const addToDraft = () => {
    if (view.busy || !returnToDraft(message, resolveMessage)) return;
    // The composer takes the restored text on its next render.
    requestAnimationFrame(() => composerRef?.current?.focusAtEnd());
  };

  const runPrimary = () => {
    if (view.primary.blocked) return;
    if (view.primary.kind === "add-to-draft") {
      addToDraft();
      return;
    }
    if (view.primary.kind === "send-again") {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
      void sendAgain(message, requests);
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    void checkDelivery(message, requests);
  };

  return (
    <section data-delivery-dock="" aria-label={gt`Message delivery`}>
      <div data-delivery-body="">
        <span data-delivery-symbol="" aria-hidden>
          <Icon size={17} />
        </span>
        <p data-delivery-title="" role="status">
          <strong>{view.title}</strong>
          {view.badge && <span>{view.badge}</span>}
        </p>
        <p id={hintId} data-delivery-hint="">
          {view.hint}
          {view.attachmentNote && (
            <>
              {" "}
              <span>{view.attachmentNote}</span>
            </>
          )}
        </p>
        <button
          type="button"
          data-delivery-primary=""
          aria-disabled={view.primary.blocked}
          aria-describedby={view.primary.blocked ? hintId : undefined}
          onClick={runPrimary}
        >
          {view.primary.kind === "add-to-draft" ? (
            <PencilIcon size={15} aria-hidden />
          ) : view.primary.kind === "send-again" ? (
            <ArrowUpIcon size={15} aria-hidden />
          ) : (
            <RefreshCwIcon size={15} aria-hidden />
          )}
          {view.primary.label}
        </button>
        <div data-delivery-actions="">
          {view.showAddToDraft && (
            <button type="button" aria-disabled={view.busy} onClick={addToDraft}>
              <PencilIcon size={14} aria-hidden />
              {view.addToDraftLabel}
            </button>
          )}
          {view.showDismiss && (
            <button
              type="button"
              aria-disabled={view.busy}
              onClick={() => {
                if (!view.busy) dismissMessage(message.messageId);
              }}
            >
              <XIcon size={14} aria-hidden />
              {gt`Dismiss`}
            </button>
          )}
          {view.showCopy && (
            <button type="button" onClick={() => copyToClipboard(text)}>
              {isCopied ? <CheckIcon size={14} aria-hidden /> : <CopyIcon size={14} aria-hidden />}
              {gt`Copy message`}
            </button>
          )}
        </div>
        <span className="sr-only" role="status">
          {isCopied ? gt`Copied` : null}
        </span>
      </div>
    </section>
  );
}
