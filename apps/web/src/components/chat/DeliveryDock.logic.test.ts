import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { snapshotComposerSend } from "../ChatView.logic";
import { resolveDeliveryDockView } from "./DeliveryDock.logic";
import type { HeldMessage, MessageTurn } from "./messageDelivery";

const environmentId = EnvironmentId.make("environment-desk");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-recovery"));
const messageId = MessageId.make("message-recovery");

const turn: MessageTurn = {
  environmentId,
  input: {
    commandId: CommandId.make("command-recovery"),
    threadId: threadRef.threadId,
    message: { messageId, role: "user", text: "Ship the fix", attachments: [] },
    runtimeMode: "full-access",
    interactionMode: "default",
    resendAfterSocketLoss: false,
  },
};

function makeHeld(overrides: Partial<HeldMessage> = {}): HeldMessage {
  return {
    messageId,
    threadRef,
    draftTarget: threadRef,
    snapshot: snapshotComposerSend({
      prompt: "Ship the fix",
      images: [],
      files: [],
      terminalContexts: [],
      sendableTerminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
      replyTo: null,
    }),
    turn,
    status: "unknown",
    inDraft: false,
    connectionLost: false,
    ...overrides,
  };
}

describe("resolveDeliveryDockView", () => {
  it("distinguishes app crash before send, app crash mid-send, disconnect, and live timeout", () => {
    const beforeSend = resolveDeliveryDockView({
      message: makeHeld({
        status: "refused",
        failureKind: "interrupted-before-send",
        turn: null,
      }),
      offline: false,
      canRead: true,
      canOperate: true,
    });
    expect(beforeSend.title).toBe("Message not sent");
    expect(beforeSend.hint).toMatch(/app closed before this message was sent/i);
    expect(beforeSend.primary).toEqual({
      kind: "add-to-draft",
      label: "Add to draft",
      blocked: false,
    });
    expect(beforeSend.showDismiss).toBe(true);

    const midSendCrash = resolveDeliveryDockView({
      message: makeHeld({ status: "unknown", failureKind: "app-interrupted" }),
      offline: false,
      canRead: true,
      canOperate: true,
    });
    expect(midSendCrash.title).toBe("App closed while sending");
    expect(midSendCrash.badge).toBe("Delivery unknown");
    expect(midSendCrash.primary).toEqual({
      kind: "check-delivery",
      label: "Check delivery",
      blocked: false,
    });

    const disconnected = resolveDeliveryDockView({
      message: makeHeld({
        status: "unknown",
        connectionLost: true,
        failureKind: "connection-lost",
      }),
      offline: false,
      canRead: true,
      canOperate: true,
    });
    expect(disconnected.title).toBe("Back online");
    expect(disconnected.badge).toBe("Delivery unknown");

    const offlineView = resolveDeliveryDockView({
      message: makeHeld({
        status: "unknown",
        connectionLost: true,
        failureKind: "connection-lost",
      }),
      offline: true,
      canRead: true,
      canOperate: true,
    });
    expect(offlineView.title).toBe("Offline");
    expect(offlineView.primary.blocked).toBe(true);
  });

  it("preserves read and operate scopes on check delivery and manual retry", () => {
    const viewOnly = resolveDeliveryDockView({
      message: makeHeld({ status: "missing" }),
      offline: false,
      canRead: true,
      canOperate: false,
    });
    expect(viewOnly.primary).toEqual({
      kind: "send-again",
      label: "Send again",
      blocked: true,
    });
    expect(viewOnly.hint).toMatch(/cannot send messages/i);
    expect(viewOnly.showAddToDraft).toBe(true);
    expect(viewOnly.showDismiss).toBe(true);
    expect(viewOnly.showCopy).toBe(true);

    const revoked = resolveDeliveryDockView({
      message: makeHeld({ status: "unknown", connectionLost: true }),
      offline: false,
      canRead: false,
      canOperate: false,
    });
    expect(revoked.primary).toEqual({
      kind: "check-delivery",
      label: "Check delivery",
      blocked: true,
    });
    expect(revoked.hint).toMatch(/cannot check message delivery/i);
    expect(revoked.showDismiss).toBe(true);
  });

  it("switches to add-to-draft and flags missing attachments when local bytes did not survive reload", () => {
    const droppedInline = resolveDeliveryDockView({
      message: makeHeld({
        status: "missing",
        inlineAttachmentsDropped: true,
        missingImages: [{ id: "img-1", name: "shot.png" }],
        snapshot: snapshotComposerSend({
          prompt: "Check this",
          images: [],
          files: [
            {
              type: "file",
              id: "file-1",
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 10,
              file: null,
            },
          ],
          terminalContexts: [],
          sendableTerminalContexts: [],
          previewAnnotations: [],
          reviewComments: [],
          threadContexts: [],
          environmentContexts: [],
          replyTo: null,
        }),
      }),
      offline: false,
      canRead: true,
      canOperate: true,
    });

    expect(droppedInline.primary).toEqual({
      kind: "add-to-draft",
      label: "Add to draft",
      blocked: false,
    });
    expect(droppedInline.showAddToDraft).toBe(false);
    expect(droppedInline.attachmentNote).toMatch(/images and files need to be reattached/i);
    expect(droppedInline.attachmentTruth.missingImageCount).toBe(1);
    expect(droppedInline.attachmentTruth.missingFileCount).toBe(1);
  });

  it("uses Edit in draft when a refused message is already present in the composer", () => {
    const view = resolveDeliveryDockView({
      message: makeHeld({ status: "refused", turn: null, inDraft: true }),
      offline: false,
      canRead: true,
      canOperate: true,
    });

    expect(view.primary).toEqual({
      kind: "add-to-draft",
      label: "Edit in draft",
      blocked: false,
    });
    expect(view.showCopy).toBe(false);
    expect(view.showDismiss).toBe(true);
  });
});
