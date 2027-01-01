import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  FILL_PREVIEW_VIEWPORT,
  type PreviewViewportSetting,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolvePreviewViewport } from "@t3tools/shared/previewViewport";
import { useGT } from "gt-react";
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  CodeXml,
  Columns2,
  MapPinPlus,
  Monitor,
  Radio,
  Smartphone,
  Tablet,
  X,
} from "lucide-react";
import { use, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { acquirePreviewGuestGuard } from "~/browser/previewGuestLifecycleStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { useOpenQuestionAttachmentDraft } from "~/questionAttachments";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { toastManager } from "../ui/toast";
import { FrameComparison, FrameNotes, type PinnedFrame } from "./FrameReview";
import { LiveVersionBadge } from "./PreviewVersionSurface";
import { useCompareReference } from "./CompareReference";
import { ChatCompletionActions, CompletionContext } from "../completion/CompletionProvider";
import { DesignDockTools } from "./DesignDockTools";
import { LiveTokens } from "./LiveTokens";
import { StudioTool } from "./StudioTool";
import { sameBaselinePage, unsavedLocalPage } from "./previewSiteIdentity";
import { captureFrame, prepareFrameAnnotation, type PreviewFrame } from "./previewFrame";
import { addFrameToQuestion } from "./requestEvidence";
import { usePreviewFeedback } from "./FeedbackWorkspace";
import { PreviewVersionsContext } from "./PreviewVersions";
import { readFeedbackHints } from "./feedbackHints";
import type { FeedbackHints } from "./feedbackTypes";

export interface PreviewStudioActions {
  readonly onChanges: (() => void) | undefined;
  readonly onAdded: () => void;
  readonly before: PreviewFrame | null;
  readonly setBefore: (frame: PreviewFrame | null) => void;
}

interface Props {
  threadRef: ScopedThreadRef;
  tabId: string | null;
  privateTab: boolean;
  runtimeTabId: string | null;
  url: string;
  title: string | null;
  available: boolean;
  disabled: boolean;
  viewportDisabled?: boolean;
  /** Null while this connection can't use the page. */
  onReload: (() => void) | null;
  visible: boolean;
  viewport: PreviewViewportSetting;
  onViewport: (value: PreviewViewportSetting) => void;
  canvas: (() => HTMLCanvasElement | null) | undefined;
  studio: PreviewStudioActions | undefined;
  children: (frozen: boolean) => ReactNode;
}

function Sizes({
  viewport,
  onViewport,
  disabled,
}: Pick<Props, "viewport" | "onViewport" | "disabled">) {
  const gt = useGT();
  const devices = [
    { name: gt`Fit to panel`, icon: Monitor, setting: FILL_PREVIEW_VIEWPORT },
    {
      name: gt`Tablet`,
      icon: Tablet,
      setting: resolvePreviewViewport({ mode: "preset", preset: "ipad-air" }),
    },
    {
      name: gt`Phone`,
      icon: Smartphone,
      setting: resolvePreviewViewport({ mode: "preset", preset: "iphone-12-pro" }),
    },
  ];
  return (
    <div className="cq-studio-devices" role="group" aria-label={gt`Preview size`}>
      {devices.map(({ name, icon: Icon, setting }) => {
        const selected =
          viewport._tag === "fill"
            ? setting._tag === "fill"
            : viewport._tag === "preset" &&
              setting._tag === "preset" &&
              viewport.presetId === setting.presetId;
        return (
          <StudioTool
            key={name}
            disabled={disabled}
            aria-pressed={selected}
            label={name}
            hint={setting._tag === "fill" ? name : `${name} · ${setting.width} × ${setting.height}`}
            onClick={() => onViewport(setting)}
          >
            <Icon />
          </StudioTool>
        );
      })}
    </div>
  );
}

function showPinArrival(panel: HTMLElement | null, imageId: string) {
  if (!panel || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const pin = panel.querySelector<HTMLElement>('.cq-frame-pin[aria-pressed="true"] b');
  if (!pin) return;
  const origin = pin.getBoundingClientRect();
  const number = pin.textContent;
  // The destination thumbnail mounts after the draft receives the image.
  window.requestAnimationFrame(() => {
    const tile = document.querySelector<HTMLElement>(
      `[data-composer-image-id="${CSS.escape(imageId)}"]`,
    );
    const target = tile?.getBoundingClientRect();
    if (!target?.width || !target.height) return;
    const x = target.left + target.width / 2 - origin.left - origin.width / 2;
    const y = target.top + target.height / 2 - origin.top - origin.height / 2;
    const marker = document.createElement("span");
    marker.className = "cq-pin-flight";
    marker.setAttribute("aria-hidden", "true");
    marker.textContent = number;
    marker.style.left = `${origin.left + origin.width / 2}px`;
    marker.style.top = `${origin.top + origin.height / 2}px`;
    document.body.append(marker);
    const flight = marker.animate(
      [
        { transform: "translate(0,0)" },
        {
          transform: `translate(${x * 0.46}px,${y * 0.4 - 38}px) scale(.9)`,
          offset: 0.45,
          opacity: 1,
        },
        { transform: `translate(${x}px,${y}px) scale(.5)`, opacity: 0 },
      ],
      { duration: 390, easing: "cubic-bezier(.4,0,.28,1)" },
    );
    flight.oncancel = flight.onfinish = () => marker.remove();
  });
}

export function PreviewStudio({
  threadRef,
  tabId,
  privateTab,
  runtimeTabId,
  url,
  title,
  visible,
  available,
  disabled,
  viewportDisabled,
  onReload,
  viewport,
  onViewport,
  canvas,
  studio,
  children,
}: Props) {
  const gt = useGT();
  const [localBefore, saveLocal] = useState<PreviewFrame | null>(null);
  const saved = studio ? studio.before : localBefore;
  const setBefore = studio?.setBefore ?? saveLocal;
  const before =
    saved && saved.runtimeTabId === runtimeTabId && sameBaselinePage(saved.url, url) ? saved : null;
  const [notes, setNotes] = useState<PinnedFrame | null>(null);
  const [pair, setPair] = useState<{ before: PreviewFrame; after: PreviewFrame } | null>(null);
  const [editing, setEditing] = useState(false);
  const tokensId = useId();
  const [tokensOpen, setTokensOpen] = useState(false);
  const [pageDraft, setPageDraft] = useState({ url, text: "" });
  const question = pageDraft.url === url ? pageDraft.text : "";
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const permitted = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const canCapture = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const openQuestion = useOpenQuestionAttachmentDraft(threadRef);
  const referenceTarget = openQuestion?.maxFileAttachmentBytes ? openQuestion : null;
  const workspace = usePreviewFeedback();
  const versions = use(PreviewVersionsContext);
  const version =
    !privateTab &&
    tabId &&
    versions?.threadRef.environmentId === threadRef.environmentId &&
    versions.threadRef.threadId === threadRef.threadId
      ? versions.liveTabs.get(tabId)
      : undefined;
  const history = version && versions?.sites.get(version.siteKey);
  const { reference, save } = useCompareReference(threadRef, history ?? []);
  const bookmarked = !!version && reference?.id === version.id;
  const chatFeedback = studio && tabId && !privateTab && !referenceTarget ? workspace : null;
  const draft = chatFeedback?.state.draft;
  const canPin = permitted && url.length <= 2048;
  const review = editing ? notes : null;
  const frozen = !!(review || pair);
  const live = available && !frozen;
  const blocked = disabled || busy || !visible || !canCapture;
  const pinLabel = notes || draft ? gt`Resume notes` : gt`Pin feedback`;
  const blockPins =
    blocked || !!(chatFeedback && (!chatFeedback.state.ready || !chatFeedback.submit));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard asynchronous captures when their guest, page or permission changes
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- changing the page or losing access must cancel an in-flight frame capture
    [runtimeTabId, url, visible, permitted, canCapture, available, disabled],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- move keyboard focus between the inert guest and its inspection controls
  useLayoutEffect(() => {
    if (!frozen) return;
    panel.current
      ?.querySelector<HTMLElement>(
        editing ? ".cq-pin-plane" : ".cq-wipe, .cq-studio-segment button",
      )
      ?.focus({ preventScroll: true });
  }, [frozen, editing]);

  function back() {
    setPair(null);
    if (review && !review.seed && review.pins.length === 0) setNotes(null);
    setEditing(false);
    queueMicrotask(() => {
      const trigger = review ? "[data-feedback-launch]" : "[data-preview-compare]";
      const target =
        panel.current?.querySelector<HTMLElement>(trigger + ":not(:disabled)") ??
        panel.current?.querySelector<HTMLElement>(".cq-studio-head button:not(:disabled)");
      target?.focus({ preventScroll: true });
    });
  }

  async function run(operation: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    try {
      await operation(request.signal);
    } catch {
      if (!request.signal.aborted) toastManager.add({ type: "error", title: failure });
    }
    if (pending.current === request) {
      pending.current = null;
      setBusy(false);
    }
  }

  function startPins(frame: PreviewFrame, hints?: FeedbackHints) {
    if (chatFeedback && tabId) {
      if (draft) chatFeedback.resume();
      else
        chatFeedback.start({
          frame,
          tabId,
          version: version ?? null,
          ...(hints ? { hints } : {}),
        });
      setPair(null);
      return;
    }
    setNotes({ frame, pins: [], seed: "" });
    setEditing(true);
    setPair(null);
  }

  function capture(action: "save" | "compare" | "pin") {
    const allowed = () =>
      readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope) &&
      (action !== "pin" ||
        readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope));
    if (!runtimeTabId || blocked || !available || !allowed()) return;
    const releaseGuard = acquirePreviewGuestGuard(runtimeTabId, "capture");
    void run(
      async (signal) => {
        const [frame, hints] = await Promise.all([
          captureFrame({ runtimeTabId, url, title }, canvas?.()),
          action === "pin" && chatFeedback && tabId
            ? readFeedbackHints(threadRef, tabId, runtimeTabId, url)
            : undefined,
        ]);
        if (signal.aborted || !allowed()) return;
        if (!frame) throw new Error("Frame unavailable");
        if (action === "pin") startPins(frame, hints);
        else if (action === "compare" && before) setPair({ before, after: frame });
        else setBefore(frame);
      },
      gt`Could not capture this page. Wait for it to finish loading and try again.`,
    ).then(releaseGuard, releaseGuard);
  }

  function addFeedback() {
    if (!review || busy || !permitted || !visible) return;
    void run(
      async (signal) => {
        const canWrite = () =>
          !signal.aborted &&
          readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
        const prepare = () => prepareFrameAnnotation(review.frame, review.pins);
        if (referenceTarget) {
          const result = await addFrameToQuestion({
            threadRef,
            target: referenceTarget,
            canWrite,
            prepare,
          });
          if ("error" in result) {
            toastManager.add({ type: "error", title: result.error });
            return;
          }
          showPinArrival(panel.current, result.imageId);
        } else {
          const result = await prepare();
          if (!canWrite()) return;
          if (!result) throw new Error("Frame unavailable");
          const draft = useComposerDraftStore.getState();
          if (!draft.addImage(threadRef, result.attachment)) throw new Error("Attachment rejected");
          draft.addPreviewAnnotation(threadRef, result.annotation);
          showPinArrival(panel.current, result.attachment.id);
          if (!before && review.frame.url === url) setBefore(review.frame);
        }
        setNotes(null);
        setEditing(false);
        studio?.onAdded();
      },
      referenceTarget
        ? gt`Could not add this frame to references. Your notes are still here.`
        : gt`Could not add this frame to chat. Your notes are still here.`,
    );
  }

  const changes = studio?.onChanges && (
    <StudioTool label={gt`Changes`} onClick={studio.onChanges}>
      <CodeXml />
      <span>{gt`Changes`}</span>
    </StudioTool>
  );
  const { design, compareDesign } = versions ?? {};
  const completion = use(CompletionContext);
  // Another page can be on screen, and approving here would approve work it doesn't show.
  const finished =
    completion && scopedThreadKey(completion.threadRef) === scopedThreadKey(threadRef)
      ? completion.work
      : null;
  const unsavedPage =
    finished && !finished.page && !version && !privateTab ? unsavedLocalPage(url) : null;
  const completed = version ? finished?.page?.id === version.id : unsavedPage !== null;
  const designTools = studio && tabId && !privateTab && design && compareDesign && (
    <DesignDockTools
      threadRef={threadRef}
      reference={design}
      canAsk={permitted}
      approves={!completed}
      onCompare={() => compareDesign(design.snapshotId, version ?? { tabId })}
      tokens={{ id: tokensId, open: tokensOpen, toggle: () => setTokensOpen(!tokensOpen) }}
    />
  );
  return (
    <div
      className="cq-studio"
      ref={panel}
      data-still={frozen}
      data-ready={available}
      onKeyDown={(event) => {
        if (frozen && event.key === "Escape" && !busy && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          back();
        }
      }}
    >
      {(available || frozen) && (
        <div className="cq-studio-head">
          {frozen ? (
            <div className="cq-studio-title">
              <h2>{review ? gt`Feedback` : pair ? gt`Compare` : gt`Preview`}</h2>
              <span className="cq-still-url">{review?.frame.url ?? pair?.after.url}</span>
            </div>
          ) : null}
          {frozen ? (
            <button type="button" className="cq-live-return" disabled={busy} onClick={back}>
              <Radio />
              {gt`Back to live`}
            </button>
          ) : (
            <>
              <Sizes
                viewport={viewport}
                onViewport={onViewport}
                disabled={blocked || viewportDisabled === true}
              />
              {version ? (
                <LiveVersionBadge tabId={tabId} />
              ) : (
                !disabled && (
                  <span className="cq-live">
                    <i />
                    {gt`Live`}
                  </span>
                )
              )}
              <div data-preview-review="">
                {before ? (
                  <div className="cq-studio-baseline">
                    <StudioTool
                      data-preview-compare=""
                      label={gt`Compare`}
                      disabled={blocked}
                      onClick={() => capture("compare")}
                    >
                      <img src={before.src} alt="" />
                      <Columns2 />
                      <span>{gt`Compare`}</span>
                    </StudioTool>
                    <StudioTool
                      label={gt`Discard baseline`}
                      disabled={busy}
                      onClick={() => setBefore(null)}
                    >
                      <X />
                    </StudioTool>
                  </div>
                ) : (
                  <StudioTool
                    disabled={blocked}
                    aria-pressed={version ? bookmarked : undefined}
                    onClick={() => {
                      if (!readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope))
                        return;
                      if (!version) {
                        capture("save");
                        return;
                      }
                      if (!save(bookmarked ? null : version)) {
                        toastManager.add({
                          type: "error",
                          title: gt`Couldn’t update the reference on this device.`,
                        });
                      }
                    }}
                    label={bookmarked ? gt`Remove before reference` : gt`Save before`}
                  >
                    {bookmarked ? <BookmarkCheck /> : <Bookmark />}
                    <span>{bookmarked ? gt`Saved` : gt`Save before`}</span>
                  </StudioTool>
                )}
                {!before && version && versions && history && history.length > 1 && (
                  <StudioTool
                    data-preview-compare=""
                    label={gt`Compare`}
                    disabled={blocked}
                    onClick={() => versions.showVersion(version, "compare")}
                  >
                    <Columns2 />
                    <span>{gt`Compare`}</span>
                  </StudioTool>
                )}
                {(canPin || notes) && (
                  <StudioTool
                    className="cq-studio-ink"
                    data-feedback-launch=""
                    disabled={blockPins}
                    label={pinLabel}
                    onClick={() =>
                      notes ? setEditing(true) : draft ? chatFeedback?.resume() : capture("pin")
                    }
                  >
                    <MapPinPlus />
                    <span>{pinLabel}</span>
                    {(notes || draft) && <b>{(notes ?? draft)?.pins.length}</b>}
                  </StudioTool>
                )}
              </div>
            </>
          )}
        </div>
      )}
      <div className="cq-studio-window" inert={frozen} data-device={viewport._tag !== "fill"}>
        {children(frozen)}
      </div>
      {review ? (
        <FrameNotes
          review={review}
          toReferences={referenceTarget !== null}
          busy={busy || !permitted}
          onEdit={(pins) => setNotes({ ...review, pins, seed: "" })}
          onAdd={addFeedback}
          onDiscard={() => {
            setNotes(null);
            back();
          }}
        />
      ) : pair ? (
        <FrameComparison
          before={pair.before}
          after={pair.after}
          onPin={!notes && canPin && !blockPins ? () => startPins(pair.after) : undefined}
          onUse={() => {
            setBefore(pair.after);
            back();
          }}
        >
          {changes}
        </FrameComparison>
      ) : live && (changes || designTools || completed || (studio && canPin)) ? (
        <>
          {designTools && tokensOpen ? (
            <LiveTokens
              key={scopedThreadKey(threadRef)}
              id={tokensId}
              threadRef={threadRef}
              canAsk={permitted}
              onReload={onReload}
            />
          ) : null}
          {completed ? (
            <div className="flex-none border-t bg-card px-3 py-2 empty:hidden">
              <ChatCompletionActions page={unsavedPage} />
            </div>
          ) : null}
          <div className="cq-studio-below" data-preview-footer="">
            <div className="cq-studio-dock">
              {studio && canPin && (
                <form
                  className="cq-page-question"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const comment = question.trim();
                    if (
                      !comment ||
                      blocked ||
                      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
                    )
                      return;
                    useComposerDraftStore.getState().addPreviewAnnotation(threadRef, {
                      id: randomUUID(),
                      pageUrl: url,
                      pageTitle: title?.slice(0, 2048) ?? null,
                      comment,
                      elements: [],
                      regions: [],
                      strokes: [],
                      styleChanges: [],
                      screenshot: null,
                      createdAt: new Date().toISOString(),
                    });
                    setPageDraft({ url, text: "" });
                    studio.onAdded();
                  }}
                >
                  <input
                    placeholder={gt`Ask about this page…`}
                    aria-label={gt`Ask about this page…`}
                    value={question}
                    maxLength={COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS}
                    onChange={(event) => setPageDraft({ url, text: event.currentTarget.value })}
                  />
                  <StudioTool
                    type="submit"
                    disabled={blocked || !question.trim()}
                    label={gt`Add to chat`}
                  >
                    <ArrowRight />
                  </StudioTool>
                </form>
              )}
              {designTools}
              {changes}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
