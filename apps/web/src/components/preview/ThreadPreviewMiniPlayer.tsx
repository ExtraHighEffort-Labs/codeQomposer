import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { previewPdfAssetUrl } from "@t3tools/shared/preview";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import {
  GlobeIcon,
  GripVerticalIcon,
  type LucideIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightIcon,
  PictureInPicture2,
  SmartphoneIcon,
  XIcon,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { T, useGT, useMessages } from "gt-react";

import { useChatCanvas } from "../chat/ChatCanvasContext";
import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import {
  findActiveBrowserRecordingRuntimeTabId,
  useActiveBrowserRecordingTabIds,
} from "~/browser/browserRecording";
import type { BrowserViewportResizeDirection } from "~/browser/browserViewportLayout";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import {
  usePreviewGuestLifecycleStore,
  wakePreviewGuest,
} from "~/browser/previewGuestLifecycleStore";
import { type ServerBrowserHandle, ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { usePreviewStreamControl } from "./previewControl";
import {
  closeServerPictureInPicture,
  openServerPictureInPicture,
  serverPictureInPictureKey,
  supportsServerPictureInPicture,
  useServerPictureInPictureKey,
} from "~/browser/serverPictureInPicture";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  type PreviewMiniPlayerSize,
  type PreviewMiniPlayerSource,
  type PreviewMiniPlayerState,
  browserMiniPlayerSource,
  previewMiniPlayerSourceKey,
  previewMiniPlayerSourceThreadRef,
  usePreviewMiniPlayerStore,
} from "~/previewMiniPlayerStore";
import { setActivePreviewTab, whenPreviewTabKnown } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useDeviceState } from "~/state/device";

import { deviceStreamScreenAtom } from "../device/deviceStreamScreen";
import { DeviceStreamView } from "../device/DeviceStreamView";
import { previewBridge } from "./previewBridge";
import { PreviewUnreachable, safeHost } from "./PreviewUnreachable";
import { HistoryPlayerContext } from "./PreviewVersions";
import { showPreviewPopup } from "./showPreviewPopup";
import {
  type PreviewMiniPlayerGesture,
  settlePreviewMiniPlayerResize,
  stepPreviewMiniPlayerGesture,
} from "./previewMiniPlayerGesture";
import {
  PREVIEW_MINI_PLAYER_CORNER_RADIUS,
  PREVIEW_MINI_PLAYER_WEBVIEW_Z_INDEX,
  resolveDeviceMiniPlayerCornerRadius,
  resolveDeviceMiniPlayerSourceSize,
} from "./previewMiniPlayerLayout";
import {
  holdMiniPlayer,
  miniPlayerDeviceViewId,
  releaseMiniPlayer,
  streamedSourceKey,
  useBrowserMiniPlayerSource,
  useStreamedSourceSize,
} from "./threadPreviewMiniPlayerState";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

interface Props {
  readonly threadRef: ScopedThreadRef;
  readonly miniPlayer: PreviewMiniPlayerState;
}

const frameCornerRadius = () => PREVIEW_MINI_PLAYER_CORNER_RADIUS;

const RESIZE_HANDLES: ReadonlyArray<{
  readonly direction: BrowserViewportResizeDirection;
  readonly className: string;
}> = [
  { direction: "north", className: "inset-x-0 -top-1 h-2 cursor-ns-resize" },
  { direction: "south", className: "inset-x-0 -bottom-1 h-2 cursor-ns-resize" },
  { direction: "west", className: "inset-y-0 -left-1 w-2 cursor-ew-resize" },
  { direction: "east", className: "inset-y-0 -right-1 w-2 cursor-ew-resize" },
  { direction: "northwest", className: "-left-2 -top-2 size-4 cursor-nwse-resize" },
  { direction: "northeast", className: "-right-2 -top-2 size-4 cursor-nesw-resize" },
  { direction: "southwest", className: "-bottom-2 -left-2 size-4 cursor-nesw-resize" },
  { direction: "southeast", className: "-bottom-2 -right-2 size-4 cursor-nwse-resize" },
];

/** Where the chat canvas put the player, and how the person overrules it. */
function useMiniPlayerPlacement({ threadRef, miniPlayer }: Props) {
  const canvas = useChatCanvas();
  const sourceKey = previewMiniPlayerSourceKey(miniPlayer.source);
  const layout = canvas?.previewKey === sourceKey ? canvas.layout : null;
  const minimized = layout?.minimized ?? null;
  const choose = (choice: PreviewMiniPlayerState["minimized"]) =>
    usePreviewMiniPlayerStore.getState().setMinimized(threadRef, sourceKey, choice);
  return {
    container: canvas?.container ?? null,
    frame: layout?.frame ?? null,
    overlapsChat: layout?.overlapsChat ?? false,
    minimized,
    minimize: () => choose(true),
    // Beside the chat the canvas may minimize it again later; over the chat it was asked for.
    show: () => choose(minimized?.opensOverChat ? false : null),
    keepOverChat: () => choose(false),
  };
}

function MinimizeToggle(props: Props) {
  const gt = useGT();
  const { minimized, minimize, show } = useMiniPlayerPlacement(props);
  const label = minimized ? gt`Show preview` : gt`Minimize preview`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={minimized ? "outline" : "ghost"}
          size={minimized ? "xs" : "icon-xs"}
          aria-label={label}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={minimized ? show : minimize}
        />
      }
      label={label}
    >
      {minimized ? <Maximize2Icon /> : <Minimize2Icon />}
      {minimized ? <span className="@max-[480px]:sr-only">{label}</span> : null}
    </SharedTooltipTrigger>
  );
}

/** Opens the player elsewhere or closes it. */
function WindowActions({
  threadRef,
  onOpenInPanel,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  /** Absent for another thread's browser, which the host's panel cannot hold. */
  readonly onOpenInPanel: (() => void) | undefined;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const history = use(HistoryPlayerContext);
  return (
    <>
      {onOpenInPanel ? (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size={history ? "xs" : "icon-sm"}
              aria-label={history ? gt`Expand preview` : gt`Open preview in right panel`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                history?.closeHistory();
                onOpenInPanel();
              }}
            />
          }
          label={<T>Open in right panel</T>}
        >
          {history ? (
            <>
              <Maximize2Icon />
              {gt`Expand preview`}
            </>
          ) : (
            <PanelRightIcon />
          )}
        </SharedTooltipTrigger>
      ) : null}
      {children}
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Close floating preview`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => usePreviewMiniPlayerStore.getState().close(threadRef)}
          />
        }
        label={<T>Close floating preview</T>}
      >
        <XIcon />
      </SharedTooltipTrigger>
    </>
  );
}

/** Names a minimized player, whose picture is hidden. */
function MinimizedTitle({
  icon: Icon,
  title,
  besideStatus = false,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly besideStatus?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-xs",
        besideStatus ? "max-w-1/4 ps-0.5" : "flex-1 ps-2.5",
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={cn("truncate font-medium", besideStatus && "@max-[640px]:sr-only")}>
        {title}
      </span>
    </span>
  );
}

/** Keeps a minimized player's page or stream mounted at the size it opens at, without showing it. */
function MiniPlayerContent({
  hiddenSize,
  children,
}: {
  readonly hiddenSize: PreviewMiniPlayerSize | null;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={hiddenSize ? "invisible absolute top-0 left-0" : "contents rounded-[inherit]"}
      style={hiddenSize ? { width: hiddenSize.width, height: hiddenSize.height } : undefined}
    >
      {children}
    </div>
  );
}

function previewTitle({ navStatus }: PreviewSessionSnapshot): string | null {
  return navStatus._tag === "Idle" ? null : navStatus.title.trim() || safeHost(navStatus.url);
}

export function ThreadPreviewMiniPlayer({ threadRef, miniPlayer }: Props) {
  const historyHost = use(HistoryPlayerContext)?.host;
  const chatHost = useRef<HTMLDivElement>(null);
  const [mount] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- move the same stream outside inert chat without reconnecting and losing control
  useLayoutEffect(() => {
    (historyHost ?? chatHost.current)?.append(mount);
    return () => mount.remove();
  }, [historyHost, mount]);
  const { source } = miniPlayer;
  const player =
    source.kind === "browser" ? (
      <BrowserMiniPlayer
        key={source.tabId}
        threadRef={threadRef}
        tabId={source.tabId}
        miniPlayer={miniPlayer}
      />
    ) : (
      <DeviceMiniPlayer
        key={previewMiniPlayerSourceKey(source)}
        threadRef={threadRef}
        source={source}
        miniPlayer={miniPlayer}
      />
    );
  return (
    <>
      <div ref={chatHost} className="contents" />
      {createPortal(player, mount)}
    </>
  );
}

function BrowserMiniPlayer({
  threadRef: hostRef,
  tabId,
  miniPlayer,
}: Props & { readonly tabId: string }) {
  const m = useMessages();
  const gt = useGT();
  const threadRef = previewMiniPlayerSourceThreadRef(hostRef, miniPlayer.source);
  const foreign = threadRef !== hostRef;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(threadRef.environmentId);
  const { serverEpoch, snapshot, desktopOverlay, serverTab, sourceSize } =
    useBrowserMiniPlayerSource(threadRef, tabId);
  const runtimeTabId = previewRuntimeTabId(threadRef, serverEpoch, tabId);
  const { onControl } = usePreviewStreamControl(
    runtimeTabId,
    serverTab && !!snapshot && snapshot.navStatus._tag !== "Idle",
  );
  const recordingTabIds = useActiveBrowserRecordingTabIds();
  const recording =
    recordingTabIds.has(runtimeTabId) ||
    findActiveBrowserRecordingRuntimeTabId(threadRef, tabId) !== null;
  const serverSurfaceRef = useRef<ServerBrowserHandle | null>(null);
  const { frame, minimized, show } = useMiniPlayerPlacement({ threadRef: hostRef, miniPlayer });
  const serverPictureInPicture =
    useServerPictureInPictureKey() === serverPictureInPictureKey(threadRef.threadId, tabId);
  const guestLifecycle = usePreviewGuestLifecycleStore(
    (state) => state.byTabId[runtimeTabId] ?? null,
  );
  const isGuestReclaimed = !serverTab && guestLifecycle?.phase === "reclaimed";
  const isGuestManualSleep = isGuestReclaimed && guestLifecycle?.reclaimed?.reason === "manual";
  const viewportKey = streamedSourceKey(
    threadRef,
    previewMiniPlayerSourceKey(browserMiniPlayerSource(tabId)),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wakes an idle-reclaimed desktop guest when opened in the floating mini-player
  useEffect(() => {
    if (!snapshot || serverTab || minimized || !isGuestReclaimed || isGuestManualSleep) return;
    wakePreviewGuest(runtimeTabId);
  }, [isGuestManualSleep, isGuestReclaimed, minimized, runtimeTabId, serverTab, snapshot]);

  const openInPanel = () => {
    usePreviewMiniPlayerStore.getState().close(hostRef);
    setActivePreviewTab(threadRef, tabId);
    useRightPanelStore.getState().openBrowser(hostRef, tabId);
  };

  const toggleNativePictureInPicture = async () => {
    try {
      if (serverTab) {
        if (serverPictureInPicture) closeServerPictureInPicture();
        else
          await openServerPictureInPicture({
            ...threadRef,
            tabId,
            seed: serverSurfaceRef.current?.canvas() ?? null,
          });
      } else if (previewBridge) {
        const operation = desktopOverlay?.pictureInPicture
          ? previewBridge.pictureInPicture.close
          : previewBridge.pictureInPicture.open;
        await operation(runtimeTabId);
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: serverTab ? gt`Unable to pop out preview` : gt`Unable to update popped-out preview`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      });
    }
  };

  if (!snapshot) return null;
  const pdfUrl =
    snapshot.navStatus._tag === "Success"
      ? previewPdfAssetUrl(snapshot.navStatus.url, httpBaseUrl)
      : null;
  const loadFailed = snapshot.navStatus._tag === "LoadFailed" ? snapshot.navStatus : null;
  const poppedOut = serverTab ? serverPictureInPicture : Boolean(desktopOverlay?.pictureInPicture);
  const canPopOut = serverTab
    ? poppedOut || (pdfUrl === null && supportsServerPictureInPicture())
    : true;
  const windowActions = (
    <WindowActions threadRef={hostRef} onOpenInPanel={foreign ? undefined : openInPanel}>
      {canPopOut ? (
        <SharedTooltipTrigger
          render={
            <Button
              variant={poppedOut ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={
                poppedOut ? gt`Close popped-out preview` : gt`Pop preview into separate window`
              }
              disabled={!serverTab && !desktopOverlay?.hasWebContents}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={toggleNativePictureInPicture}
            />
          }
          label={poppedOut ? gt`Close separate window` : gt`Pop into separate window`}
        >
          <PictureInPicture2 />
        </SharedTooltipTrigger>
      ) : null}
    </WindowActions>
  );
  const minimizedTitle = minimized ? (
    <MinimizedTitle
      icon={GlobeIcon}
      title={previewTitle(snapshot) || gt`Browser`}
      besideStatus={serverTab}
    />
  ) : null;

  return (
    <MiniPlayerShell
      threadRef={hostRef}
      miniPlayer={miniPlayer}
      sourceSize={sourceSize}
      label={gt`Floating browser preview`}
      recording={recording}
      hasControlStrip={serverTab}
      windowActions={windowActions}
    >
      {serverTab ? (
        <div
          className={
            minimized
              ? "min-w-0 flex-auto"
              : "pointer-events-auto absolute inset-0 overflow-hidden rounded-[inherit]"
          }
          style={minimized ? undefined : { zIndex: PREVIEW_MINI_PLAYER_WEBVIEW_Z_INDEX }}
        >
          <ServerBrowserSurface
            ref={serverSurfaceRef}
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            tabId={tabId}
            pdfUrl={pdfUrl}
            visible
            followSize={false}
            controlPosition="bottom"
            onControl={onControl}
            controlTitle={minimizedTitle}
            controlActions={
              <>
                <MinimizeToggle threadRef={hostRef} miniPlayer={miniPlayer} />
                {minimized ? windowActions : null}
              </>
            }
            hiddenPageSize={minimized}
            onTakeControl={minimized ? show : undefined}
            onViewport={(viewport) =>
              useStreamedSourceSize.setState(
                (state) =>
                  state?.key === viewportKey &&
                  state.viewport.width === viewport.width &&
                  state.viewport.height === viewport.height
                    ? state
                    : { key: viewportKey, viewport },
                true,
              )
            }
            onPopup={(popupTabId) =>
              foreign
                ? whenPreviewTabKnown(threadRef, popupTabId, () =>
                    usePreviewMiniPlayerStore
                      .getState()
                      .open(hostRef, browserMiniPlayerSource(popupTabId, threadRef.threadId)),
                  )
                : showPreviewPopup(threadRef, popupTabId, "floating")
            }
            className="size-full"
          />
        </div>
      ) : (
        <>
          {minimizedTitle}
          <MiniPlayerContent hiddenSize={minimized}>
            <BrowserSurfaceSlot
              tabId={runtimeTabId}
              visible={!minimized && Boolean(desktopOverlay?.hasWebContents) && !loadFailed}
              cornerRadius={PREVIEW_MINI_PLAYER_CORNER_RADIUS}
              zIndex={PREVIEW_MINI_PLAYER_WEBVIEW_Z_INDEX}
              fitSourceContent
              layoutVersion={`${frame?.x}:${frame?.y}`}
              className="absolute inset-0"
            />
            {loadFailed ? (
              <div className="pointer-events-auto absolute inset-0 z-[48] overflow-hidden rounded-[inherit]">
                <PreviewUnreachable
                  url={loadFailed.url}
                  code={loadFailed.code}
                  description={loadFailed.description}
                  onReload={() => void previewBridge?.refresh(runtimeTabId)}
                />
              </div>
            ) : isGuestManualSleep ? (
              <div className="pointer-events-auto absolute inset-0 z-[48] flex flex-col items-center justify-center gap-2 rounded-[inherit] bg-muted p-3 text-center text-xs text-muted-foreground">
                <p>
                  <T>Tab is sleeping</T>
                </p>
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => wakePreviewGuest(runtimeTabId)}
                >
                  <T>Wake tab</T>
                </Button>
              </div>
            ) : !desktopOverlay?.hasWebContents ? (
              <div className="pointer-events-none absolute inset-0 z-[49] flex items-center justify-center rounded-[inherit] bg-muted text-xs text-muted-foreground">
                <T>Reconnecting preview…</T>
              </div>
            ) : null}
          </MiniPlayerContent>
        </>
      )}
    </MiniPlayerShell>
  );
}

function DeviceMiniPlayer({
  threadRef,
  source,
  miniPlayer,
}: Props & { readonly source: Extract<PreviewMiniPlayerSource, { kind: "device" }> }) {
  const gt = useGT();
  const { state: deviceState } = useDeviceState(threadRef.environmentId);
  const viewId = miniPlayerDeviceViewId(threadRef, source);
  const screen = useAtomValue(deviceStreamScreenAtom(viewId));
  const sourceSize = resolveDeviceMiniPlayerSourceSize(source.platform, screen);
  const device = deviceState.devices.find(
    (entry) => entry.hostId === source.hostId && entry.id === source.deviceId,
  );
  const host = deviceState.hosts.find((entry) => entry.id === source.hostId);
  const hostLabel = host?.label ?? gt`Device host`;
  const cornerRadius = (player: PreviewMiniPlayerSize) =>
    resolveDeviceMiniPlayerCornerRadius(source.platform, player);
  const { minimized } = useMiniPlayerPlacement({ threadRef, miniPlayer });
  const deviceName = device?.name ?? source.name;

  const openInPanel = () => {
    usePreviewMiniPlayerStore.getState().close(threadRef);
    useRightPanelStore.getState().openDevice(threadRef, {
      hostId: source.hostId,
      deviceId: source.deviceId,
      platform: source.platform,
      name: source.name,
    });
  };

  return (
    <MiniPlayerShell
      threadRef={threadRef}
      miniPlayer={miniPlayer}
      sourceSize={sourceSize}
      label={gt`Floating device preview`}
      windowActions={<WindowActions threadRef={threadRef} onOpenInPanel={openInPanel} />}
      cornerRadius={cornerRadius}
    >
      {minimized ? <MinimizedTitle icon={SmartphoneIcon} title={deviceName} /> : null}
      <MiniPlayerContent hiddenSize={minimized}>
        <div
          className="pointer-events-auto absolute inset-0 overflow-hidden rounded-[inherit]"
          style={{ zIndex: PREVIEW_MINI_PLAYER_WEBVIEW_Z_INDEX }}
        >
          <DeviceStreamView
            environmentId={threadRef.environmentId}
            platform={source.platform}
            deviceId={source.deviceId}
            hostId={source.hostId}
            deviceName={deviceName}
            deviceDescription={`${hostLabel} · ${device?.version ?? source.platform}`}
            visible
            viewId={viewId}
            serveSimOnly={host?.kind === "simlock"}
          />
        </div>
      </MiniPlayerContent>
    </MiniPlayerShell>
  );
}

/** Match native clipping and DOM radii to align their separately composited edges. */
function MiniPlayerShell({
  threadRef,
  miniPlayer,
  sourceSize,
  label,
  hasControlStrip = false,
  windowActions,
  recording = false,
  cornerRadius = frameCornerRadius,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly miniPlayer: PreviewMiniPlayerState;
  readonly sourceSize: PreviewMiniPlayerSize;
  readonly label: string;
  /** The children have a strip for the minimize toggle, which also takes these actions while minimized. */
  readonly hasControlStrip?: boolean;
  readonly windowActions: ReactNode;
  readonly recording?: boolean;
  readonly cornerRadius?: (frame: PreviewMiniPlayerSize) => number;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { container, frame, overlapsChat, minimized, keepOverChat } = useMiniPlayerPlacement({
    threadRef,
    miniPlayer,
  });
  const gestureRef = useRef<PreviewMiniPlayerGesture | null>(null);
  const captureRef = useRef<HTMLElement | null>(null);
  // The player's own window: a thread pop-out is another one.
  const view = useOwnerWindow();
  const sourceKey = previewMiniPlayerSourceKey(miniPlayer.source);
  const heldSourceKey = streamedSourceKey(threadRef, sourceKey);

  const radius = frame ? cornerRadius(frame) : PREVIEW_MINI_PLAYER_CORNER_RADIUS;
  const pillInset = Math.max(8, Math.round(radius * 0.55));

  const finishGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gestureRef.current = null;
    const handle = captureRef.current;
    captureRef.current = null;
    if (handle?.hasPointerCapture(gesture.pointerId)) {
      handle.releasePointerCapture(gesture.pointerId);
    }
    if (gesture.moved && overlapsChat && miniPlayer.minimized === null) keepOverChat();
    if (handle?.closest("[data-preview-mini-player]")?.contains(view.document.activeElement)) {
      holdMiniPlayer(heldSourceKey, null);
    } else {
      releaseMiniPlayer(heldSourceKey);
    }
    if (gesture.direction === null) return;
    const settled =
      frame && container
        ? settlePreviewMiniPlayerResize({
            frame,
            direction: gesture.direction,
            held: gesture.source,
            source: sourceSize,
            container,
          })
        : null;
    if (settled) {
      usePreviewMiniPlayerStore
        .getState()
        .resize(threadRef, sourceKey, settled.width, { x: settled.x, y: settled.y });
    }
  };
  const endInterruptedGesture = useEffectEvent(() => {
    finishGesture();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window blur ends a gesture whose release went to another window, and unmount ends one in progress
  useEffect(() => {
    view.addEventListener("blur", endInterruptedGesture);
    return () => {
      view.removeEventListener("blur", endInterruptedGesture);
      releaseMiniPlayer(heldSourceKey);
    };
  }, [heldSourceKey, view]);

  const beginGesture = (
    event: ReactPointerEvent<HTMLElement>,
    direction: BrowserViewportResizeDirection | null,
  ) => {
    if (event.button !== 0 || !frame) return;
    finishGesture();
    gestureRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      pointerX: event.clientX,
      pointerY: event.clientY,
      frame,
      direction,
      source: sourceSize,
      moved: false,
    };
    captureRef.current = event.currentTarget;
    holdMiniPlayer(heldSourceKey, direction === null ? null : sourceSize);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || !container) return;
    const step = stepPreviewMiniPlayerGesture(gesture, event, container);
    if (step.kind === "ignore") return;
    if (step.kind === "end") {
      finishGesture();
      return;
    }
    if (!gesture.moved) gestureRef.current = { ...gesture, moved: true };
    const store = usePreviewMiniPlayerStore.getState();
    if (step.kind === "move") {
      store.move(threadRef, sourceKey, step.position);
      return;
    }
    store.resize(threadRef, sourceKey, step.frame.width, { x: step.frame.x, y: step.frame.y });
  };

  const endGesture = (event: ReactPointerEvent<HTMLElement>) => {
    if (gestureRef.current?.pointerId === event.pointerId) finishGesture();
  };

  // Capture can go without a release or cancel: the handle is replaced, or the platform takes it.
  const handleLostCapture = (event: ReactPointerEvent<HTMLElement>) => {
    if (
      gestureRef.current?.pointerId === event.pointerId &&
      captureRef.current === event.currentTarget
    ) {
      finishGesture();
    }
  };

  return (
    <div
      className={
        minimized
          ? "chat-composer-lane relative z-25 w-full flex-none pt-1! pb-2!"
          : "pointer-events-none absolute inset-0"
      }
    >
      {frame || minimized ? (
        <section
          aria-label={label}
          data-preview-mini-player={sourceKey}
          className={
            minimized
              ? "@container relative mx-auto flex w-full max-w-(--chat-content-max-width) overflow-hidden rounded-xl border border-border bg-background pointer-coarse:min-h-11"
              : "pointer-events-none absolute select-none"
          }
          style={
            frame
              ? {
                  left: frame.x,
                  top: frame.y,
                  width: frame.width,
                  height: frame.height,
                  borderRadius: radius,
                }
              : undefined
          }
          onFocus={() => {
            if (frame && !gestureRef.current) holdMiniPlayer(heldSourceKey, null);
          }}
          onBlur={(event) => {
            if (gestureRef.current || event.currentTarget.contains(event.relatedTarget)) return;
            releaseMiniPlayer(heldSourceKey);
          }}
        >
          <div
            className={
              minimized
                ? "order-last flex items-center gap-0.5 px-1 empty:hidden"
                : "pointer-events-auto absolute z-[49] flex items-center gap-0.5 rounded-lg border border-border/80 bg-popover/92 p-0.5 shadow-lg/20 backdrop-blur-xl"
            }
            style={minimized ? undefined : { right: pillInset, top: pillInset }}
          >
            {minimized && !recording ? null : (
              <div
                role={recording ? "status" : undefined}
                aria-label={recording ? gt`Recording preview` : undefined}
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center",
                  !minimized &&
                    "touch-none cursor-grab active:cursor-grabbing pointer-coarse:size-9",
                )}
                onPointerDown={(event) => beginGesture(event, null)}
                onPointerMove={handlePointerMove}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
                onLostPointerCapture={handleLostCapture}
              >
                {recording ? (
                  <span className="size-2 rounded-full bg-destructive motion-safe:animate-status-pulse" />
                ) : (
                  <GripVerticalIcon aria-hidden className="size-4 text-muted-foreground" />
                )}
              </div>
            )}
            {minimized && hasControlStrip ? null : (
              <>
                {hasControlStrip ? null : (
                  <MinimizeToggle threadRef={threadRef} miniPlayer={miniPlayer} />
                )}
                {windowActions}
              </>
            )}
          </div>
          {minimized ? null : (
            <div className="absolute inset-0 z-[47] rounded-[inherit] bg-muted shadow-2xl/35" />
          )}
          {children}
          {minimized ? null : (
            <>
              <div className="pointer-events-none absolute inset-0 z-[49] rounded-[inherit] ring-1 ring-inset ring-border/80" />
              {RESIZE_HANDLES.map(({ direction, className }) => (
                <div
                  key={direction}
                  role="presentation"
                  data-preview-mini-player-resize={direction}
                  className={cn("pointer-events-auto absolute z-[49] touch-none", className)}
                  onPointerDown={(event) => beginGesture(event, direction)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endGesture}
                  onPointerCancel={endGesture}
                  onLostPointerCapture={handleLostCapture}
                />
              ))}
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
