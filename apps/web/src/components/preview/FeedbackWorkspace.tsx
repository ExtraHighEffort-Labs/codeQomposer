import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { createContext, lazy, Suspense, use, useEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { useComposerDraftStore } from "~/composerDraftStore";
import { withCurrentAnnotationLabels } from "~/lib/composerContextRecords";
import { requestConfirmDialog } from "~/confirmDialog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useRightPanelStore } from "~/rightPanelStore";
import { environmentThreadDetails } from "~/state/threads";
import { acceptedReviewedFeedback } from "../chat/reviewedFeedbackSend";
import { toastManager } from "../ui/toast";
import { FeedbackReceipts } from "./FeedbackReceipts";
import { createFeedbackSession, type FeedbackSource, type FeedbackSubmit } from "./feedbackSession";
import type { FeedbackDraft } from "./feedbackTypes";
import { FeedbackConnector } from "./FeedbackConnector";
import "./FeedbackWorkspace.css";

type FeedbackSession = ReturnType<typeof createFeedbackSession>;

const FeedbackReview = lazy(() =>
  import("./FeedbackReview").then((module) => ({ default: module.FeedbackReview })),
);
const FeedbackComposer = lazy(() =>
  import("./FeedbackComposer").then((module) => ({ default: module.FeedbackComposer })),
);
const FeedbackCanvas = lazy(() =>
  import("./FeedbackCanvas").then((module) => ({ default: module.FeedbackCanvas })),
);

interface FeedbackWorkspace {
  ref: ScopedThreadRef;
  session: FeedbackSession;
  state: ReturnType<FeedbackSession["store"]["getState"]>;
  beside: boolean;
  submit: FeedbackSubmit | null;
  agentLabel: string | null;
  start: (source: FeedbackSource) => boolean;
  resume: () => void;
  pause: () => void;
  review: (draft: FeedbackDraft) => void;
  discard: () => void;
}

const Context = createContext<FeedbackWorkspace | null>(null);

function openSession(ref: ScopedThreadRef) {
  return createFeedbackSession(ref, (id) =>
    acceptedReviewedFeedback(
      appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection.messages ?? [],
      id,
    ),
  );
}

export function usePreviewFeedback() {
  return use(Context);
}

export function FeedbackProvider({
  threadRef,
  panelSheet,
  openSurface,
  agentLabel,
  onSubmit,
  onOpen,
  children,
}: {
  threadRef: ScopedThreadRef;
  panelSheet: boolean;
  /** The feedback surface showing beside the chat, if any. */
  openSurface: "preview" | "design" | null;
  agentLabel: string | null;
  onSubmit: FeedbackSubmit | null;
  onOpen: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const [session, setSession] = useState(() => openSession(threadRef));
  if (session.ref.environmentId !== environmentId || session.ref.threadId !== threadId)
    setSession(openSession(threadRef));
  const state = useStore(session.store);
  // Notes sit beside the picture only on the surface that shows it, and cover the chat otherwise.
  const pictureOpen = openSurface === (state.draft?.design ? "design" : "preview");
  const beside = pictureOpen && !panelSheet;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open the device's private draft and receipts once per scoped conversation
  useEffect(() => {
    void session.load();
  }, [session]);

  function reveal() {
    onOpen();
    const panels = useRightPanelStore.getState();
    panels.setMaximized(threadRef, false);
    if (panelSheet && openSurface) panels.close(threadRef);
  }
  function start(source: FeedbackSource) {
    if (!onSubmit || !session.start(source)) return false;
    reveal();
    return true;
  }
  function pause() {
    if (state.busy) return;
    session.pause();
    if (panelSheet && state.draft?.tabId) {
      const panels = useRightPanelStore.getState();
      panels.show(threadRef);
    }
    requestAnimationFrame(() => {
      const button = document.querySelector<HTMLElement>(
        "[data-feedback-resume-actions] button, [data-feedback-launch]",
      );
      button?.focus({ preventScroll: true });
    });
  }
  function resume() {
    if (!state.draft || state.busy) return;
    reveal();
    session.resume();
  }
  function review(draft: FeedbackDraft) {
    if (state.busy) return;
    if (state.mode !== "review") reveal();
    void session.review(draft, gt`Couldn’t prepare the screenshot. Try again.`);
  }
  async function discard() {
    const draft = state.draft;
    if (!draft || state.busy) return;
    if (
      draft.pins.length &&
      !(await requestConfirmDialog(gt`Discard these comments and their saved screenshot?`, {
        variant: "destructive",
      }))
    )
      return;
    session.discard(draft.id);
  }
  return (
    <FeedbackReceipts value={state.receipts}>
      <Context
        value={{
          ref: threadRef,
          session,
          state,
          beside,
          submit: onSubmit,
          agentLabel,
          start,
          resume,
          pause,
          review,
          discard,
        }}
      >
        {children}
        {beside && state.mode === "edit" && state.showPins && state.selected ? (
          <FeedbackConnector pin={state.selected} />
        ) : null}
      </Context>
    </FeedbackReceipts>
  );
}

function focusNote(id: string | null) {
  if (!id) return;
  document
    .querySelector<HTMLElement>(`[data-feedback-note="${CSS.escape(id)}"]`)
    ?.focus({ preventScroll: true });
}

export function FeedbackPicture() {
  const workspace = usePreviewFeedback();
  if (!workspace?.state.draft) return null;
  const { session, state, pause, resume } = workspace;
  const { draft, mode, selected, showPins, prepared } = state;
  if (!draft || mode === "resume") return null;
  return (
    <Suspense fallback={null}>
      <FeedbackCanvas
        draft={draft}
        review={mode === "review"}
        reviewSrc={prepared?.attachment.previewUrl ?? null}
        selected={selected}
        showPins={showPins}
        onPlace={session.place}
        onPlaceArea={(area) => session.place(area.x, area.y, area)}
        onMove={session.move}
        onArea={session.mark}
        onUndo={session.undo}
        onRemove={session.remove}
        onSelect={(id) => {
          session.store.setState({ selected: id });
          focusNote(id);
        }}
        onComments={() => {
          if (mode === "review") resume();
          else focusNote(selected ?? draft.pins[0]?.id ?? null);
        }}
        onClose={pause}
      />
    </Suspense>
  );
}

export function FeedbackNotes({ stacked = false }: { stacked?: boolean }) {
  const gt = useGT();
  const workspace = usePreviewFeedback();
  if (!workspace?.state.draft) return null;
  const { session, state, beside, review, resume, pause, discard } = workspace;
  const { draft, mode, removed, reshaped, selected, showPins } = state;
  if (!draft || mode === "review" || stacked !== (mode === "edit" && !beside)) return null;
  return (
    <div
      data-feedback-notes=""
      data-keybinding-capture=""
      onKeyDown={(event) => {
        if (
          mode === "edit" &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          pause();
        }
      }}
    >
      {state.storageError && (
        <p data-feedback-warning="" role="status">
          {gt`Couldn’t save feedback on this device. Keep this chat open.`}
        </p>
      )}
      <Suspense fallback={null}>
        <FeedbackComposer
          draft={draft}
          selected={selected}
          showPins={showPins}
          resume={mode === "resume"}
          saved={state.saved}
          removed={removed?.pin ?? null}
          reshaped={reshaped.at(-1) ?? null}
          onSelect={(id) => session.store.setState({ selected: id })}
          onNote={(id, note) => session.changePin(id, (pin) => ({ ...pin, note }))}
          onArea={session.mark}
          onHide={(id) => {
            if (selected === id) session.store.setState({ selected: null });
            session.changePin(id, (pin) => ({ ...pin, hidden: !pin.hidden }));
          }}
          onShowPins={() => session.store.setState({ showPins: !showPins, selected: null })}
          onRemove={session.remove}
          onUndo={session.undo}
          onReview={() => review(draft)}
          onResume={resume}
          onClose={pause}
          onDiscard={discard}
        />
      </Suspense>
    </div>
  );
}

function ReviewPane({ workspace, draft }: { workspace: FeedbackWorkspace; draft: FeedbackDraft }) {
  const gt = useGT();
  const { ref, session, state, submit, agentLabel, review, resume, discard } = workspace;
  const { busy, prepared, error } = state;
  const existingText = useComposerDraftStore((store) => {
    const kept = store.getComposerDraft(ref);
    return kept ? withCurrentAnnotationLabels(kept.prompt, kept.previewAnnotations) : "";
  });
  async function deliver(send: boolean) {
    if (!submit || !prepared || (send && !agentLabel)) return;
    const retry = await session.deliver(
      prepared,
      send,
      submit,
      gt`Couldn’t deliver feedback. Your comments are still here.`,
    );
    if (retry)
      toastManager.add({
        type: "warning",
        title:
          retry === "earlier"
            ? gt`Your earlier feedback had already arrived`
            : gt`Your earlier feedback may have arrived first`,
        description:
          retry === "earlier"
            ? gt`Your later changes weren’t sent. Open the notes in chat to see what was included.`
            : gt`If so, your later changes weren’t sent. Check the message in chat.`,
      });
  }
  return (
    <Suspense fallback={<p role="status">{gt`Preparing your feedback…`}</p>}>
      <FeedbackReview
        draft={draft}
        reviewSrc={prepared?.attachment.previewUrl ?? null}
        agentLabel={agentLabel}
        existingText={existingText}
        busy={busy}
        canSend={!!submit && !!agentLabel && !!prepared}
        canAdd={!!submit && !!prepared}
        error={error}
        onChange={review}
        onBack={resume}
        onDiscard={discard}
        onAdd={() => void deliver(false)}
        onSend={() => void deliver(true)}
      />
    </Suspense>
  );
}

export function feedbackCoversChat(workspace: FeedbackWorkspace | null) {
  return (
    !!workspace?.state.draft &&
    (workspace.state.mode === "review" || (workspace.state.mode === "edit" && !workspace.beside))
  );
}

export function FeedbackOverlay() {
  const workspace = usePreviewFeedback();
  if (!workspace?.state.draft || !feedbackCoversChat(workspace)) return null;
  const { mode, draft } = workspace.state;
  return (
    <div
      data-feedback-overlay={mode}
      data-keybinding-capture=""
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          if (mode === "review") workspace.resume();
          else workspace.pause();
        }
      }}
    >
      {mode === "review" ? (
        <ReviewPane workspace={workspace} draft={draft} />
      ) : (
        <>
          <div data-feedback-stacked="">
            <FeedbackPicture />
          </div>
          <FeedbackNotes stacked />
        </>
      )}
    </div>
  );
}
