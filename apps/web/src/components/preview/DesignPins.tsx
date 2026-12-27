import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type DesignCaptureFrameInput,
  type DesignSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { getMessages, useGT } from "gt-react";
import { MapPinPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { designEnvironment } from "~/state/design";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  captureView,
  DESIGN_PIN_TAB,
  designHints,
  designPinFrame,
  type DesignPinView,
} from "./designPins.logic";
import { feedbackKindLabel } from "./feedbackHints";
import { FeedbackPicture, usePreviewFeedback } from "./FeedbackWorkspace";
import { StudioTool } from "./StudioTool";
import "./DesignPins.css";

export type { DesignPinView } from "./designPins.logic";

export interface DesignPinTarget {
  readonly threadRef: ScopedThreadRef;
  /** The saved design on screen, or null for the working draft. */
  readonly snapshot: Pick<DesignSnapshot, "id" | "number"> | null;
  /** The draft revision on screen. Zero means nothing is drawn yet. */
  readonly revision: number;
  readonly appearance: DesignCaptureFrameInput["appearance"];
  /** The Design tab is the one showing. */
  readonly visible: boolean;
}

export interface DesignPins {
  /** False without permission to pin here; show no pin control then. */
  readonly available: boolean;
  /** The frozen picture covers the design: make the frame behind `DesignPinCover` inert. */
  readonly open: boolean;
  readonly disabled: boolean;
  /** The picture is being drawn. */
  readonly busy: boolean;
  /** Unsent pins in this chat, wherever they were made; null when none are open. */
  readonly unsent: number | null;
  /** Freezes what the frame shows and starts pinning, or resumes the unsent pins. */
  readonly launch: (view: DesignPinView | null) => void;
}

/** Pins on a design, using the chat's own notes, review, receipts and delivery. */
export function useDesignPins({
  threadRef,
  snapshot,
  revision,
  appearance,
  visible,
}: DesignPinTarget): DesignPins {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const feedback = usePreviewFeedback();
  const workspace =
    feedback?.ref.environmentId === environmentId && feedback.ref.threadId === threadId
      ? feedback
      : null;
  const canPin = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canCapture = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const snapshotId = snapshot?.id ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a picture still being drawn must not open over another chat, design or tab
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- changing what is on screen or losing access cancels the capture in flight
    [environmentId, threadId, snapshotId, appearance, visible, canPin, canCapture],
  );

  const draft = workspace?.state.draft ?? null;
  const blocked =
    !workspace?.submit ||
    !workspace.state.ready ||
    workspace.state.busy ||
    !visible ||
    (!draft && snapshot === null && revision === 0);

  async function capture(view: DesignPinView) {
    if (!workspace || pending.current) return;
    if (
      !readEnvironmentScope(environmentId, AuthPreviewOperateScope) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    const [m, result] = await Promise.all([
      getMessages(),
      runAtomCommand(
        appAtomRegistry,
        designEnvironment.captureFrame,
        {
          environmentId,
          input: {
            threadId,
            ...(snapshot ? { snapshotId: snapshot.id } : {}),
            revision,
            appearance,
            ...view,
          },
        },
        { signal: request.signal },
      ),
    ]);
    if (pending.current !== request) return;
    pending.current = null;
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const detail = thrownErrorMessage(squashAtomCommandFailure(result), m);
      toastManager.add({
        type: "error",
        title: gt`Could not freeze this design for pins.`,
        ...(detail ? { description: detail } : {}),
      });
      return;
    }
    workspace.start({
      frame: designPinFrame(result.value.frame),
      tabId: DESIGN_PIN_TAB,
      version: null,
      design: { number: snapshot?.number ?? null, snapshotId },
      hints: designHints(result.value.elements, (kind) => feedbackKindLabel(kind, m)),
    });
  }

  return {
    available: canPin && canCapture && workspace !== null,
    open: Boolean(
      visible && workspace?.beside && draft?.design && workspace.state.mode !== "resume",
    ),
    disabled: blocked,
    busy,
    unsent: draft ? draft.pins.length : null,
    launch: (view) => {
      if (blocked || busy) return;
      if (draft) {
        workspace.resume();
        return;
      }
      const frame = captureView(view);
      if (frame) void capture(frame);
      else
        toastManager.add({
          type: "info",
          title: gt`The design has not loaded yet. Try again in a moment.`,
        });
    },
  };
}

/** The dock's pin button. `getView` is read on press, so scrolling the frame renders nothing here. */
export function DesignPinButton({
  pins,
  getView,
}: {
  pins: DesignPins;
  getView: () => DesignPinView | null;
}) {
  const gt = useGT();
  if (!pins.available) return null;
  const text =
    pins.unsent !== null
      ? gt`Resume notes`
      : gt({ context: "button that pins comments on a design" })`Pin`;
  return (
    <StudioTool
      label={pins.busy ? gt`Freezing the design…` : text}
      data-feedback-launch=""
      data-design-pin-busy={pins.busy ? "" : undefined}
      disabled={pins.disabled}
      aria-disabled={pins.busy || undefined}
      onClick={() => pins.launch(getView())}
    >
      {pins.busy ? <Spinner aria-hidden="true" /> : <MapPinPlus aria-hidden="true" />}
      <span>{text}</span>
      {pins.unsent !== null ? <b>{pins.unsent}</b> : null}
    </StudioTool>
  );
}

/** Covers its positioned parent with the frozen design while pins are placed. */
export function DesignPinCover({ pins }: { pins: DesignPins }) {
  return pins.open ? (
    <div data-design-pin-cover="" data-keybinding-capture="">
      <FeedbackPicture />
    </div>
  ) : null;
}
