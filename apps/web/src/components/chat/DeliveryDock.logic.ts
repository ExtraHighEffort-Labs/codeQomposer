import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  heldMessageAttachmentTruth,
  isFirstMessage,
  type HeldAttachmentTruth,
  type HeldMessage,
} from "./messageDelivery";

export type DeliveryDockIconKind = "alert" | "help" | "offline" | "online";
export type DeliveryDockPrimaryKind = "add-to-draft" | "send-again" | "check-delivery";

export interface DeliveryDockView {
  readonly icon: DeliveryDockIconKind;
  readonly title: string;
  readonly badge: string | null;
  readonly hint: string;
  readonly attachmentNote: string | null;
  readonly primary: {
    readonly kind: DeliveryDockPrimaryKind;
    readonly label: string;
    readonly blocked: boolean;
  };
  readonly busy: boolean;
  readonly showAddToDraft: boolean;
  readonly addToDraftLabel: string;
  readonly showDismiss: boolean;
  readonly showCopy: boolean;
  readonly attachmentTruth: HeldAttachmentTruth;
}

export interface DeliveryDockInput {
  readonly message: HeldMessage;
  readonly offline: boolean;
  readonly canRead: boolean;
  readonly canOperate: boolean;
}

/**
 * Pure presentation and action-gating state for an undelivered or uncertain message.
 * Keeps copy honest about crashes, disconnects, revoked scopes, and missing local attachments.
 */
export function resolveDeliveryDockView(
  input: DeliveryDockInput,
  resolve: MessageResolver = mSource,
): DeliveryDockView {
  const { message, offline, canRead, canOperate } = input;
  const { connectionLost, inDraft, reason, snapshot, status } = message;
  const attachmentTruth = heldMessageAttachmentTruth(message);
  const failureKind =
    message.failureKind ??
    (status === "refused" ? "refused" : connectionLost ? "connection-lost" : "unanswered");
  const refused = status === "refused";
  const notFound = status === "missing" || status === "sending";
  const busy = status === "checking" || status === "sending";
  const canReplayTurn = message.turn !== null && !message.inlineAttachmentsDropped;
  const addToDraftLabel = inDraft ? resolve(msg("Edit in draft")) : resolve(msg("Add to draft"));

  let icon: DeliveryDockIconKind;
  let title: string;
  let badge: string | null = null;
  let hint: string;

  if (refused) {
    icon = "alert";
    title = resolve(msg("Message not sent"));
    hint =
      reason ??
      (failureKind === "interrupted-before-send"
        ? resolve(msg("The app closed before this message was sent."))
        : inDraft
          ? resolve(msg("Edit it in your draft before sending again."))
          : resolve(msg("Your new draft was kept.")));
  } else if (notFound) {
    icon = "help";
    title = resolve(msg("Message not found"));
    hint = !canReplayTurn
      ? resolve(msg("Images were not kept across restart. Add to draft and attach them again."))
      : offline
        ? resolve(msg("Reconnect to send this message again."))
        : !canOperate
          ? resolve(msg("This connection cannot send messages."))
          : (reason ?? resolve(msg("Sending it again will not create a duplicate.")));
  } else if (offline) {
    icon = "offline";
    title = resolve(msg("Offline"));
    badge = resolve(msg("Delivery unknown"));
    hint = resolve(msg("You can check delivery once the connection is back."));
  } else if (!canRead) {
    icon = "alert";
    title = resolve(msg("Delivery unknown"));
    hint = resolve(msg("This connection cannot check message delivery."));
  } else if (status === "unanswered") {
    icon = failureKind === "connection-lost" ? "online" : "help";
    title =
      failureKind === "connection-lost"
        ? resolve(msg("Back online"))
        : resolve(msg("Delivery unknown"));
    badge = failureKind === "connection-lost" ? resolve(msg("Delivery unknown")) : null;
    hint = resolve(msg("Could not check the original message. Try again in a moment."));
  } else if (failureKind === "app-interrupted") {
    icon = "help";
    title = resolve(msg("App closed while sending"));
    badge = resolve(msg("Delivery unknown"));
    hint = resolve(msg("Check whether the server received this message before sending it again."));
  } else if (failureKind === "connection-lost") {
    icon = "online";
    title = resolve(msg("Back online"));
    badge = resolve(msg("Delivery unknown"));
    hint = isFirstMessage(message)
      ? resolve(msg("Message may not have been sent. Check first to avoid sending it twice."))
      : resolve(msg("Check the original message first to avoid sending it twice."));
  } else {
    icon = "help";
    title = resolve(msg("Delivery unknown"));
    hint = isFirstMessage(message)
      ? resolve(msg("Message may not have been sent. Check first to avoid sending it twice."))
      : resolve(
          msg("The server did not confirm this message. Check delivery before sending it again."),
        );
  }

  const primary: DeliveryDockView["primary"] =
    refused || (notFound && !canReplayTurn)
      ? {
          kind: "add-to-draft",
          label: addToDraftLabel,
          blocked: busy,
        }
      : notFound
        ? {
            kind: "send-again",
            label: status === "sending" ? resolve(msg("Sending…")) : resolve(msg("Send again")),
            blocked: busy || offline || !canOperate,
          }
        : {
            kind: "check-delivery",
            label:
              status === "checking" ? resolve(msg("Checking…")) : resolve(msg("Check delivery")),
            blocked: busy || offline || !canRead,
          };

  const { missingImageCount, missingFileCount } = attachmentTruth;
  const attachmentNote =
    missingImageCount > 0 && missingFileCount > 0
      ? resolve(msg("Some images and files need to be reattached before sending from draft."))
      : missingImageCount > 0 && (refused || !canReplayTurn || notFound)
        ? resolve(msg("Images need to be reattached before sending from draft."))
        : missingFileCount > 0
          ? resolve(msg("Unavailable files need to be reattached before sending from draft."))
          : null;

  return {
    icon,
    title,
    badge,
    hint,
    attachmentNote,
    primary,
    busy,
    showAddToDraft: notFound && canReplayTurn,
    addToDraftLabel,
    showDismiss: refused || notFound || status === "unanswered" || !canRead,
    showCopy: !inDraft && snapshot.draftText.length > 0,
    attachmentTruth,
  };
}
