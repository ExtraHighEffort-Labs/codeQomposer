import { versionPage } from "@t3tools/client-runtime/state/preview-version-selectors";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { use, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { DesignStudioContext } from "../design/designStudio";
import { UnifiedPanelContext } from "../UnifiedPanelContext";
import { CompareFilmstrip } from "./CompareFilmstrip";
import { useComparePins } from "./ComparePins";
import { CompareReference, useCompareReference } from "./CompareReference";
import { CompareShell } from "./CompareShell";
import { CompareSizes } from "./CompareSizes";
import { framesAligned, primaryDevice, sizeColumn } from "./CompareSizes.logic";
import { CompareSwipe } from "./CompareSwipe";
import { initialComparison } from "./PreviewVersionViewer.logic";
import { useCanApproveDesign } from "./openDesign";
import type {
  CompareDevice,
  CompareFeedback,
  CompareFrame,
  CompareMode,
  CompareRegion,
} from "./compareTypes";
import { useCompareCapture } from "./useCompareCapture";
import { useHeldPreviewVersions, usePreviewVersionImage } from "./usePreviewVersions";
import { useVersionNames } from "./versionNames";
import "./PreviewCompare.css";

interface Props {
  threadRef: ScopedThreadRef;
  versions: readonly PreviewVersion[];
  requested: PreviewVersion;
  beforeId: string | null;
  liveId: string | null;
  projectName: string;
  threadTitle: string;
  agentLabel: string | null;
  /** Closing shows the live page, rather than whatever is open behind. */
  returnsToLive: boolean;
  /** Fills this element and leaves the rest of the window in use. */
  host?: HTMLElement | undefined;
  onBackToDesign: () => void;
  onBackToChat: () => void;
  onClose: () => void;
  onJump: (version: PreviewVersion) => void;
  onFeedback:
    | ((feedback: CompareFeedback, sendNow: boolean, againstDesign: boolean) => Promise<boolean>)
    | null;
}

function present(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  dialog.focus({ preventScroll: true });
  return () => dialog.close();
}

function presentBeside(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.show();
  dialog.focus({ preventScroll: true });
  return () => dialog.close();
}

function useFrame(threadRef: ScopedThreadRef, frame: CompareFrame | null) {
  const { src, error, retry } = usePreviewVersionImage(threadRef, frame?.id ?? null);
  return {
    image: frame && src ? { ...frame, src } : null,
    waiting: Boolean(frame && !src && !error),
    error: src ? null : error,
    retry,
  };
}

export default function PreviewCompare(props: Props) {
  const { versions, threadRef, requested, host, onClose } = props;
  const gt = useGT();
  // Over the whole window it hides the shared bar, so there it keeps its own header and close button.
  const unified = use(UnifiedPanelContext) && host !== undefined;
  const { reference, save } = useCompareReference(threadRef, versions);
  const [editingReference, setEditingReference] = useState(false);
  const [pair, setPair] = useState(() =>
    props.beforeId && versions.some((v) => v.id === props.beforeId && v.id !== requested.id)
      ? { before: props.beforeId, after: requested.id }
      : initialComparison(versions, requested, reference),
  );
  const before = versions.find((v) => v.id === pair?.before);
  const after = versions.find((v) => v.id === pair?.after);
  useHeldPreviewVersions(threadRef.environmentId, before && after ? [before.id, after.id] : []);
  const reset = () => {
    setEditingReference(false);
    if (versions[0]) setPair(initialComparison(versions, versions[0], null));
  };
  const leave = () => {
    if (editingReference) setEditingReference(false);
    else onClose();
  };
  const dialog = (
    <dialog
      ref={host ? presentBeside : present}
      data-preview-compare=""
      data-beside={host ? "" : undefined}
      data-unified={unified ? "" : undefined}
      data-keybinding-capture=""
      aria-label={gt`Compare site versions`}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        leave();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        // The browser cancels only a modal dialog on Escape.
        if (host && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          leave();
        }
      }}
    >
      {before && after ? (
        <Workspace
          {...props}
          unified={unified}
          before={before}
          after={after}
          onPair={(left, right) => {
            if (left.id === right.id) return;
            setEditingReference(false);
            setPair({ before: left.id, after: right.id });
          }}
          onReset={reset}
          referenceId={reference?.id ?? null}
          onReference={setEditingReference}
          referencePanel={
            editingReference ? (
              <CompareReference
                threadRef={threadRef}
                before={before}
                after={after}
                reference={reference}
                onSave={save}
                onClose={() => setEditingReference(false)}
              />
            ) : null
          }
        />
      ) : (
        <div data-compare-message="">
          <p role="alert">{gt`One of these versions is no longer available.`}</p>
          <button type="button" onClick={reset}>
            {gt`Compare latest versions`}
          </button>
          <button type="button" onClick={onClose}>
            {gt`Close`}
          </button>
        </div>
      )}
    </dialog>
  );
  return host ? createPortal(dialog, host) : dialog;
}

function Workspace({
  threadRef,
  versions,
  before,
  after,
  liveId,
  projectName,
  threadTitle,
  agentLabel,
  returnsToLive,
  unified,
  onBackToDesign,
  onBackToChat,
  onClose,
  onJump,
  onFeedback,
  onPair,
  onReset,
  referenceId,
  onReference,
  referencePanel,
}: Props & {
  unified: boolean;
  before: PreviewVersion;
  after: PreviewVersion;
  onPair: (before: PreviewVersion, after: PreviewVersion) => void;
  onReset: () => void;
  referenceId: string | null;
  onReference: (open: boolean) => void;
  referencePanel: ReactNode;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<CompareMode>("swipe");
  const [device, setDevice] = useState<CompareDevice>(() => primaryDevice(after));
  const opening = (): CompareRegion =>
    !sizeColumn(before, after, device, "current").aligned &&
    sizeColumn(before, after, device, "top").aligned
      ? "top"
      : "current";
  // Against a design it follows the page's other sizes, which can still be arriving after a save.
  const [chosenRegion, setRegion] = useState<CompareRegion | null>(() =>
    before.source || after.source ? null : opening(),
  );
  const region = chosenRegion ?? opening();
  const [position, setPosition] = useState(50);
  const [dismissedError, setDismissedError] = useState(false);
  const capture = useCompareCapture(threadRef, versions);
  const column = sizeColumn(before, after, device, region);
  // Resizing the preview can move a saved pair across a device breakpoint.
  const beforeFrame =
    column.before ?? (region === "current" && device === primaryDevice(after) ? before : null);
  const left = useFrame(threadRef, mode === "swipe" ? beforeFrame : null);
  const right = useFrame(threadRef, column.after);
  const hasDraft = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(threadRef)),
  );
  const direct = !hasDraft && agentLabel !== null;
  const canApprove = useCanApproveDesign();
  const studio = use(DesignStudioContext);
  const pins = useComparePins({
    threadRef,
    version: after,
    image: right.image,
    active: mode === "pin" && !after.source,
    design: before.source,
    agentLabel: direct ? agentLabel : null,
    onSend: async (feedback) =>
      onFeedback ? onFeedback(feedback, direct, before.source !== undefined) : false,
  });
  const changeDevice = (next: CompareDevice) => {
    onReference(false);
    setDevice(next);
    if (mode === "sizes") setMode("swipe");
  };
  const page = versionPage(after.source ? before : after);
  const error = left.error ?? right.error;
  const includesNewest = versions[0]?.id === after.id || versions[0]?.id === before.id;
  const savedMatch = (size: CompareDevice, area: CompareRegion) =>
    area === "current" && sizeColumn(before, after, size, "top").aligned;
  const canMatch = (size: CompareDevice, area: CompareRegion) =>
    sizeColumn(before, after, size, area).matchable &&
    (savedMatch(size, area) || (includesNewest && capture.canMatch(size, area)));
  const match = (size: CompareDevice, area: CompareRegion) => {
    if (!canMatch(size, area)) return;
    setDismissedError(false);
    if (area === "current") setRegion("top");
    if (!savedMatch(size, area)) capture.match(size, area);
  };
  let canvas: ReactNode;
  if (mode === "sizes") {
    canvas = (
      <CompareSizes
        threadRef={threadRef}
        before={before}
        after={after}
        device={device}
        onDevice={changeDevice}
        region={region}
        onRegion={setRegion}
        position={position}
        onPosition={setPosition}
        matching={capture.matching}
        canMatch={canMatch}
        onMatch={match}
      />
    );
  } else if (error) {
    canvas = (
      <div data-compare-message="">
        <p role="alert">{error}</p>
        <button
          type="button"
          onClick={() => {
            if (left.error) left.retry();
            if (right.error) right.retry();
          }}
        >
          {gt`Retry`}
        </button>
      </div>
    );
  } else if (left.waiting || right.waiting) {
    canvas = (
      <div data-compare-message="" aria-busy="true">
        {gt`Loading preview…`}
      </div>
    );
  } else if (mode === "pin" && after.source) {
    canvas = (
      <div data-compare-message="">
        <p role="status">{gt`Notes go on the app, so it has to be After.`}</p>
        <button type="button" onClick={() => onPair(after, before)}>
          {gt`Swap Before and After`}
        </button>
      </div>
    );
  } else if (mode === "pin") {
    canvas =
      right.image && onFeedback ? (
        pins.canvas
      ) : (
        <div data-compare-message="">
          <p role="status">
            {right.image
              ? gt`Pin feedback is unavailable in this chat.`
              : gt`After has no capture at this size.`}
          </p>
          <button type="button" onClick={() => setMode("swipe")}>
            {gt`Back to comparison`}
          </button>
        </div>
      );
  } else {
    canvas = (
      <CompareSwipe
        key={JSON.stringify([left.image?.id, right.image?.id])}
        before={left.image}
        after={right.image}
        beforeVersion={before.version}
        afterVersion={after.version}
        beforeName={names.special(before) ? names.name(before) : undefined}
        afterName={names.special(after) ? names.name(after) : undefined}
        position={position}
        onPosition={setPosition}
        aligned={framesAligned(left.image, right.image, region)}
        matching={capture.matching === device}
        onMatch={canMatch(device, region) ? () => match(device, region) : undefined}
        focus
      />
    );
  }
  return (
    <CompareShell
      threadRef={threadRef}
      projectName={projectName}
      threadTitle={threadTitle}
      urlLabel={(page.origin ?? "") + page.path}
      versions={versions}
      before={before}
      after={after}
      mode={mode}
      onMode={(next) => {
        onReference(false);
        setExpanded(false);
        setMode(next);
      }}
      device={device}
      onDevice={changeDevice}
      pinCount={pins.count}
      canPin={Boolean(right.image && onFeedback)}
      hasLive={liveId !== null}
      returnsToLive={returnsToLive}
      unified={unified}
      onPair={onPair}
      onBackToChat={onBackToChat}
      onClose={onClose}
      onJump={onJump}
      filmstrip={
        <CompareFilmstrip
          threadRef={threadRef}
          versions={versions}
          before={before}
          after={after}
          liveId={liveId}
          referenceId={referenceId}
          onPair={onPair}
          onReset={onReset}
          onReference={() => onReference(!referencePanel)}
          onBackToDesign={onBackToDesign}
          approve={canApprove ? { onStart: onBackToChat, onReview: studio?.review ?? null } : null}
          expanded={expanded}
          onExpandedChange={setExpanded}
          aside={mode === "pin" && right.image && onFeedback ? pins.aside : null}
        />
      }
    >
      {canvas}
      {capture.error && !dismissedError && mode !== "pin" ? (
        <p data-compare-error="" role="alert">
          {capture.error}
          <button type="button" aria-label={gt`Dismiss`} onClick={() => setDismissedError(true)}>
            <XIcon size={16} aria-hidden />
          </button>
        </p>
      ) : null}
      {referencePanel}
    </CompareShell>
  );
}
