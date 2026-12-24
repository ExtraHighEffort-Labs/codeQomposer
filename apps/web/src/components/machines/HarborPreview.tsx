import { useAtomValue } from "@effect/atom-react";
import {
  createPreviewFramePainter,
  createPreviewStreamClient,
  previewStreamControlLabel,
  previewStreamHostSetupMessage,
  type PreviewStreamControl,
  type PreviewStreamPointer,
  type PreviewStreamViewport,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewSessionSnapshot,
  type PreviewStreamHostSetup,
  type PreviewVersion,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { previewPdfAssetUrl } from "@t3tools/shared/preview";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { type M, useGT, useMessages } from "gt-react";
import {
  AlertTriangle,
  ExternalLink,
  FileText,
  Globe,
  History,
  Lock,
  Monitor,
  MousePointerClick,
  Radio,
  RotateCw,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { CommandBlock } from "~/components/CommandBlock";
import { AgentCursorMark } from "~/components/preview/AgentBrowserCursor";
import { usePreviewSession } from "~/components/preview/usePreviewSession";
import { versionTabMatches } from "~/components/preview/previewVersionIndex";
import {
  usePreviewVersionImage,
  usePreviewVersions,
} from "~/components/preview/usePreviewVersions";
import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { setActivePreviewTab, useThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { refreshPreviewStreamAccess, usePreviewStreamAccess } from "~/state/previewStream";
import { useEnvironmentQuery } from "~/state/query";
import {
  environmentSession,
  sessionHasScope,
  useEnvironmentScope,
  usePreparedConnection,
} from "~/state/session";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import {
  clampStreamCap,
  DEFAULT_HARBOR_STREAM_CAP,
  isHarborTargetAligned,
  previewLabelFromUrl,
  previewLabelFromVersion,
  resolveHarborPreviewMode,
  resolvePreviewReadAccess,
  safePreviewImageDataUrl,
  sanitizePreviewLabel,
  selectHarborPreviewTarget,
  type HarborPreviewReadAccess,
  type HarborPreviewStreamStatus,
} from "./HarborPreview.logic";
import type { HarborProps } from "./HarborTypes";
import type { MachineWorkspaceProps } from "./types";
import "./HarborPreview.css";

const MAX_UNAUTHORIZED_REFUSALS = 3;
// The server sends a still within seconds of attach; silence past this means the page is not painting.
const NO_FRAME_TIMEOUT_MS = 10_000;

export interface HarborPreviewSummary {
  readonly savedPreviewOnly: boolean;
  readonly previewTabId: string | null;
  readonly previewSrc: string | null;
  readonly previewName: string | null;
}

interface AgentCursorPlacement {
  readonly phase: PreviewStreamPointer["phase"];
  readonly sequence: number;
  readonly left: number;
  readonly top: number;
}

export interface PassiveStreamState {
  readonly key: string;
  readonly status: Exclude<HarborPreviewStreamStatus, "idle">;
  readonly control: PreviewStreamControl | null;
  readonly hostSetup: PreviewStreamHostSetup | null;
  readonly cursor: AgentCursorPlacement | null;
}

function placeAgentCursor(
  pointer: PreviewStreamPointer,
  canvas: HTMLCanvasElement | null,
  viewport: PreviewStreamViewport | null,
): AgentCursorPlacement | null {
  if (!canvas || !viewport || canvas.width < 1 || canvas.height < 1) return null;
  const box = { width: canvas.clientWidth, height: canvas.clientHeight };
  const fit = Math.min(box.width / canvas.width, box.height / canvas.height);
  const width = canvas.width * fit;
  const height = canvas.height * fit;
  if (!(width > 0 && height > 0)) return null;
  return {
    phase: pointer.phase,
    sequence: pointer.sequence,
    left: (box.width - width) / 2 + (pointer.x * width) / viewport.width,
    top: (box.height - height) / 2 + (pointer.y * height) / viewport.height,
  };
}

function useHarborReadAccess(
  environmentId: MachineWorkspaceProps["threadRef"]["environmentId"],
  connected: boolean,
): HarborPreviewReadAccess {
  const sessionResult = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  return resolvePreviewReadAccess({
    denied: sessionDeniesScope(sessionResult, AuthOrchestrationReadScope),
    grantedNow: sessionHasScope(sessionResult, AuthOrchestrationReadScope),
    previouslyGranted: Option.exists(AsyncResult.value(sessionResult), (session) =>
      sessionGrantsScope(session, AuthOrchestrationReadScope),
    ),
    connected,
  });
}

function HarborPreviewSessionSync({
  threadRef,
}: {
  readonly threadRef: MachineWorkspaceProps["threadRef"];
}) {
  usePreviewSession(threadRef);
  return null;
}

function shownUrlForSession(
  desktopByTabId: ReturnType<typeof useThreadPreviewState>["desktopByTabId"],
  session: PreviewSessionSnapshot | null,
): string | null {
  if (!session) return null;
  const status = desktopByTabId[session.tabId]?.navStatus ?? session.navStatus;
  return status._tag === "Idle" ? null : status.url;
}

function versionCaptureTime(
  version: PreviewVersion | null,
  timestampFormat: Parameters<typeof formatDayAwareTimestamp>[1],
  m: M,
): string | null {
  return version
    ? formatDayAwareTimestamp(version.createdAt, timestampFormat, undefined, undefined, m)
    : null;
}

export function useHarborPreview(
  props: MachineWorkspaceProps,
  requestedTabId: string | null,
): HarborPreviewSummary {
  const { machine, threadRef } = props;
  const targetAligned = isHarborTargetAligned(props);
  const access = useHarborReadAccess(threadRef.environmentId, machine.connected);
  const serverBrowserSupported = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  const canRead = targetAligned && access.canReadCached;
  const previewState = useThreadPreviewState(canRead ? threadRef : null);
  const sessionsQuery = useEnvironmentQuery(
    targetAligned && access.canReadLive && serverBrowserSupported
      ? previewEnvironment.list({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const { versions } = usePreviewVersions(canRead ? threadRef : null);
  const connection = usePreparedConnection(threadRef.environmentId);
  const assetOrigin =
    connection._tag === "Some" ? (URL.parse(connection.value.httpBaseUrl)?.origin ?? null) : null;

  const effectiveState =
    !previewState.listLoaded && sessionsQuery.data !== null
      ? {
          ...previewState,
          sessions: Object.fromEntries(
            sessionsQuery.data.sessions
              .filter(
                (entry) =>
                  entry.threadId === threadRef.threadId &&
                  !previewState.suppressedTabIds.has(entry.tabId),
              )
              .map((entry) => [entry.tabId, entry]),
          ),
          serverEpoch: sessionsQuery.data.serverEpoch,
          serverRevision: sessionsQuery.data.revision,
          listLoaded: true,
        }
      : previewState;

  const selection = canRead
    ? selectHarborPreviewTarget({
        threadId: threadRef.threadId,
        requestedTabId,
        connected: machine.connected,
        state: effectiveState,
        versions,
        assetOrigin,
      })
    : { tabId: null, session: null, version: null, label: null, reason: "none" as const };

  const image = usePreviewVersionImage(
    threadRef,
    canRead && selection.reason !== "private" && selection.reason !== "mismatch"
      ? (selection.version?.id ?? null)
      : null,
  );
  const previewSrc =
    canRead && selection.reason !== "private" && selection.reason !== "mismatch"
      ? safePreviewImageDataUrl(image.src)
      : null;

  return {
    previewTabId: selection.tabId,
    savedPreviewOnly: selection.version !== null && (!selection.session || !selection.tabId),
    previewSrc,
    previewName: selection.label,
  };
}

function PassivePreviewCanvas(props: {
  readonly environmentId: HarborProps["threadRef"]["environmentId"];
  readonly threadId: string;
  readonly tabId: string;
  readonly streamKey: string;
  readonly active: boolean;
  readonly ariaLabel: string;
  readonly onState: (next: PassiveStreamState) => void;
}) {
  const { environmentId, threadId, tabId, streamKey, active, ariaLabel, onState } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<PreviewStreamViewport | null>(null);
  const hasFrameRef = useRef(false);
  const unauthorizedRef = useRef(0);
  const access = usePreviewStreamAccess(environmentId, { retry: active });
  const reportState = useEffectEvent((next: PassiveStreamState) => onState(next));
  const [cursor, setCursor] = useState<{
    readonly key: string;
    readonly placement: AgentCursorPlacement;
  } | null>(null);
  const [controller, setController] = useState<PreviewStreamControl["controller"] | null>(null);
  const [paintedKey, setPaintedKey] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches a passive read-only preview stream client and paints frames onto the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !access || !canvas) return;
    hasFrameRef.current = false;
    unauthorizedRef.current = 0;
    viewportRef.current = null;
    const rect = canvas.parentElement?.getBoundingClientRect();
    const cap = rect
      ? clampStreamCap(rect.width, rect.height, window.devicePixelRatio || 1)
      : DEFAULT_HARBOR_STREAM_CAP;
    let currentControl: PreviewStreamControl | null = null;
    let connected = false;
    let stopped = false;
    let noFrameTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const clearNoFrameTimer = () => {
      if (noFrameTimer !== null) clearTimeout(noFrameTimer);
      noFrameTimer = null;
    };
    const emit = (
      status: Exclude<HarborPreviewStreamStatus, "idle">,
      hostSetup: PreviewStreamHostSetup | null = null,
    ) => {
      if (stopped) return;
      reportState({ key: streamKey, status, control: currentControl, hostSetup, cursor: null });
    };

    emit("connecting");
    const painter = createPreviewFramePainter(canvas, () => {
      if (stopped || hasFrameRef.current) return;
      hasFrameRef.current = true;
      clearNoFrameTimer();
      setPaintedKey(streamKey);
      emit("live");
    });

    const client = createPreviewStreamClient(
      {
        access,
        threadId,
        tabId,
        maxWidth: cap.width,
        maxHeight: cap.height,
        // Never claim control or mutate viewport, navigation, or scroll when restoring in Harbor.
        interactive: false,
      },
      {
        onFrame: (jpeg) => {
          unauthorizedRef.current = 0;
          painter.paint(jpeg);
        },
        onViewport: (viewport) => {
          viewportRef.current = viewport;
        },
        onPointer: (pointer) => {
          const placement = placeAgentCursor(pointer, canvasRef.current, viewportRef.current);
          if (placement && !stopped) setCursor({ key: streamKey, placement });
        },
        onControl: (next) => {
          currentControl = next;
          if (!stopped) setController(next.controller);
          emit(hasFrameRef.current ? "live" : "connecting");
        },
        onConnectedChange: (nextConnected) => {
          connected = nextConnected;
          clearNoFrameTimer();
          if (nextConnected) {
            if (!hasFrameRef.current) {
              noFrameTimer = setTimeout(() => emit("stalled"), NO_FRAME_TIMEOUT_MS);
            } else {
              emit("live");
            }
            return;
          }
          currentControl = null;
          if (!stopped) setController(null);
          emit("connecting");
        },
        onGone: () => {
          clearNoFrameTimer();
          emit("gone");
        },
        onHostSetup: (setup) => {
          clearNoFrameTimer();
          emit("setup", setup);
        },
        onUnauthorized: () => {
          const refusals = ++unauthorizedRef.current;
          if (refusals >= MAX_UNAUTHORIZED_REFUSALS) {
            clearNoFrameTimer();
            emit("denied");
            return;
          }
          if (!connected) emit("connecting");
          refreshTimer = setTimeout(
            () => refreshPreviewStreamAccess(environmentId),
            refusals === 1 ? 0 : 1_000 * 2 ** (refusals - 1),
          );
        },
      },
    );

    return () => {
      stopped = true;
      clearNoFrameTimer();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      painter.stop();
      client.stop();
    };
  }, [access, active, environmentId, streamKey, tabId, threadId]);

  const showCursor = cursor !== null && cursor.key === streamKey && controller === "agent";
  return (
    <>
      <canvas
        ref={canvasRef}
        data-harbor-preview-canvas=""
        data-hidden={paintedKey !== streamKey ? "true" : undefined}
        role="img"
        aria-label={ariaLabel}
      />
      {showCursor ? <AgentCursorMark {...cursor.placement} controller="agent" /> : null}
    </>
  );
}

function StateNotice(props: {
  readonly icon: ReactNode;
  readonly tone?: "warn" | "err" | undefined;
  readonly overStill: boolean;
  readonly title: string;
  readonly detail: string;
  readonly chip?: string | null | undefined;
  readonly extra?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div
      data-harbor-preview-state=""
      data-over-still={props.overStill ? "true" : undefined}
      role="status"
    >
      <span data-harbor-preview-icon="" data-tone={props.tone} aria-hidden="true">
        {props.icon}
      </span>
      <div data-harbor-preview-copy="">
        <h3 data-harbor-preview-title="">{props.title}</h3>
        <p data-harbor-preview-detail="">{props.detail}</p>
        {props.chip ? <span data-harbor-preview-chip="">{props.chip}</span> : null}
      </div>
      {props.extra}
      {props.actions ? <div data-harbor-preview-actions="">{props.actions}</div> : null}
    </div>
  );
}

export interface HarborPreviewModelInput {
  readonly workspace: MachineWorkspaceProps;
  readonly preview: Pick<HarborPreviewSummary, "previewTabId" | "previewSrc" | "previewName">;
  readonly onOpenPreview: () => void;
}

function useHarborPreviewModel(input: HarborPreviewModelInput) {
  const gt = useGT();
  const m = useMessages();
  const { workspace, preview, onOpenPreview } = input;
  const { machine, threadRef } = workspace;
  const targetAligned = isHarborTargetAligned(workspace);
  const access = useHarborReadAccess(threadRef.environmentId, machine.connected);
  const canOperatePreview =
    useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope) &&
    machine.connected &&
    access.canReadLive;
  const serverBrowserSupported = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  const previewState = useThreadPreviewState(
    targetAligned && access.canReadCached ? threadRef : null,
  );
  const { versions } = usePreviewVersions(targetAligned && access.canReadCached ? threadRef : null);
  const connection = usePreparedConnection(threadRef.environmentId);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const requestedTabId = preview.previewTabId;
  const suppressed = requestedTabId !== null && previewState.suppressedTabIds.has(requestedTabId);
  const session =
    targetAligned && access.canReadCached && requestedTabId !== null && !suppressed
      ? (previewState.sessions[requestedTabId] ?? null)
      : null;
  const rendersNatively = useRendersServerTabNatively(threadRef.environmentId, session);

  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [interactiveKey, setInteractiveKey] = useState<string | null>(null);
  const [passiveState, setPassiveState] = useState<PassiveStreamState | null>(null);
  const hadControlRef = useRef(false);

  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const assetOrigin = httpBaseUrl ? (URL.parse(httpBaseUrl)?.origin ?? null) : null;
  const shownUrl = shownUrlForSession(previewState.desktopByTabId, session);
  const isHttps =
    targetAligned &&
    access.canReadCached &&
    session?.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
    shownUrl !== null &&
    URL.parse(shownUrl)?.protocol === "https:";
  const isPdf =
    session !== null &&
    session.navStatus._tag === "Success" &&
    previewPdfAssetUrl(session.navStatus.url, httpBaseUrl) !== null;

  const safeSrc =
    targetAligned && access.canReadCached ? safePreviewImageDataUrl(preview.previewSrc) : null;
  const matchedVersion =
    targetAligned && access.canReadCached
      ? (versions.find((version) => {
          if (
            version.threadId !== threadRef.threadId ||
            version.profileId === INCOGNITO_BROWSER_PROFILE_ID
          ) {
            return false;
          }
          if (session !== null) {
            return (
              version.tabId === session.tabId &&
              versionTabMatches(version, previewState, assetOrigin, true)
            );
          }
          return requestedTabId !== null
            ? version.tabId === requestedTabId && version.runtime === "server"
            : version.runtime !== "server";
        }) ?? null)
      : null;
  const safeLabel =
    targetAligned && access.canReadCached && session?.profileId !== INCOGNITO_BROWSER_PROFILE_ID
      ? (sanitizePreviewLabel(preview.previewName) ??
        previewLabelFromUrl(shownUrl) ??
        (matchedVersion ? previewLabelFromVersion(matchedVersion) : null))
      : null;

  const baseStreamKey = JSON.stringify([
    threadRef.environmentId,
    threadRef.threadId,
    previewState.serverEpoch,
    requestedTabId,
    reconnectNonce,
  ]);
  const activePassive = passiveState?.key === baseStreamKey ? passiveState : null;
  const streamStatus: HarborPreviewStreamStatus = activePassive?.status ?? "idle";

  const decision = resolveHarborPreviewMode({
    targetAligned,
    accessState: access.state,
    connected: machine.connected,
    serverBrowserSupported,
    rendersNatively,
    listLoaded: previewState.listLoaded,
    requestedTabId,
    session,
    suppressed,
    threadId: threadRef.threadId,
    isPdf,
    safeSrc,
    streamStatus,
  });

  const interactiveToken = JSON.stringify([
    threadRef.environmentId,
    threadRef.threadId,
    previewState.serverEpoch,
    requestedTabId,
  ]);
  const interactiveActive =
    interactiveKey === interactiveToken &&
    decision.shouldOpenPassiveStream &&
    canOperatePreview &&
    requestedTabId !== null;

  const control = activePassive?.control ?? null;
  const canTakeControl =
    decision.shouldOpenPassiveStream &&
    canOperatePreview &&
    decision.mode === "live" &&
    control !== null &&
    control.controller === "unclaimed" &&
    !interactiveActive;

  const openInPreview = () => {
    if (!decision.canOpenInPreview) return;
    if (decision.canOpenExactTab && requestedTabId !== null) {
      setActivePreviewTab(threadRef, requestedTabId);
      useRightPanelStore.getState().openBrowser(threadRef, requestedTabId);
    } else {
      useRightPanelStore.getState().openBrowser(threadRef, null);
    }
    onOpenPreview();
  };

  const retryStream = () => {
    refreshPreviewStreamAccess(threadRef.environmentId);
    setReconnectNonce((count) => count + 1);
  };

  const enterInteractive = () => {
    hadControlRef.current = false;
    setInteractiveKey(interactiveToken);
  };

  const handleInteractiveControl = (next: PreviewStreamControl | null) => {
    if (next === null) return;
    if (!next.canOperate) {
      hadControlRef.current = false;
      setInteractiveKey(null);
      return;
    }
    if (next.controller === "you") {
      hadControlRef.current = true;
      return;
    }
    if (
      hadControlRef.current ||
      next.controller === "agent" ||
      next.controller === "another-viewer"
    ) {
      hadControlRef.current = false;
      setInteractiveKey(null);
    }
  };

  const capturedAt = versionCaptureTime(matchedVersion, timestampFormat, m);
  const pageAriaLabel = safeLabel
    ? gt`Live preview of ${{ page: safeLabel }} on ${{ host: machine.label }}`
    : gt`Live preview on ${{ host: machine.label }}`;
  const stillAlt = safeLabel
    ? gt`Saved preview of ${{ page: safeLabel }}`
    : gt`Saved preview still`;

  const renderStill = decision.canShowSavedStill && safeSrc !== null;
  const renderPassiveCanvas =
    decision.shouldOpenPassiveStream && !interactiveActive && requestedTabId !== null;
  const loadFailed = session?.navStatus._tag === "LoadFailed";

  return {
    targetAligned,
    access,
    canOperatePreview,
    serverBrowserSupported,
    requestedTabId,
    session,
    safeSrc,
    safeLabel,
    isHttps,
    baseStreamKey,
    activePassive,
    setPassiveState,
    decision,
    interactiveToken,
    interactiveActive,
    control,
    canTakeControl,
    openInPreview,
    retryStream,
    enterInteractive,
    handleInteractiveControl,
    capturedAt,
    pageAriaLabel,
    stillAlt,
    renderStill,
    renderPassiveCanvas,
    loadFailed,
  };
}

export function HarborPreview(props: HarborProps & { toolbar: HTMLDivElement | null }) {
  const gt = useGT();
  const resolve = useMessages();
  const { machine, threadRef, onChat, onSettings, onScreen } = props;
  const {
    targetAligned,
    access,
    canOperatePreview,
    serverBrowserSupported,
    requestedTabId,
    safeSrc,
    safeLabel,
    baseStreamKey,
    activePassive,
    setPassiveState,
    decision,
    interactiveToken,
    interactiveActive,
    control,
    canTakeControl,
    openInPreview,
    retryStream,
    enterInteractive,
    handleInteractiveControl,
    capturedAt,
    pageAriaLabel,
    stillAlt,
    renderStill,
    renderPassiveCanvas,
    loadFailed,
  } = useHarborPreviewModel({
    workspace: props,
    preview: props,
    onOpenPreview: () => onChat("preview"),
  });

  const openButton = decision.canOpenInPreview ? (
    <button type="button" data-harbor-preview-btn="" onClick={openInPreview}>
      <ExternalLink size={13} aria-hidden="true" />
      <span>{gt`Open in Preview`}</span>
    </button>
  ) : null;

  const statusPill = (() => {
    if (decision.mode === "live") {
      if (control?.controller === "agent" || control?.controller === "another-viewer") {
        return (
          <span data-harbor-preview-pill="" data-tone="warn" role="status">
            <Radio size={12} aria-hidden="true" />
            <span>{previewStreamControlLabel(control, resolve)}</span>
          </span>
        );
      }
      if (!canOperatePreview) {
        return (
          <span data-harbor-preview-pill="" data-tone="live" role="status">
            <Radio size={12} aria-hidden="true" />
            <span>{gt`Live · read-only`}</span>
          </span>
        );
      }
      if (loadFailed) {
        return (
          <span data-harbor-preview-pill="" data-tone="err" role="status">
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{gt`Page failed to load on ${{ host: machine.label }}`}</span>
          </span>
        );
      }
      return (
        <span data-harbor-preview-pill="" data-tone="live" role="status">
          <Radio size={12} aria-hidden="true" />
          <span>{gt`Live from ${{ host: machine.label }}`}</span>
        </span>
      );
    }
    if (renderStill) {
      return (
        <span data-harbor-preview-pill="" data-tone="warn" role="status">
          <History size={12} aria-hidden="true" />
          <span>
            {decision.mode === "connecting"
              ? gt`Saved still · connecting…`
              : decision.mode === "offline"
                ? gt`Saved still · offline`
                : decision.mode === "missing-tab" && capturedAt
                  ? gt`Saved ${{ time: capturedAt }} · tab closed`
                  : gt`Saved still`}
          </span>
        </span>
      );
    }
    return null;
  })();

  const notice = (() => {
    switch (decision.mode) {
      case "live":
        return null;
      case "target-mismatch":
        return (
          <StateNotice
            icon={<ShieldAlert size={20} />}
            tone="err"
            overStill={false}
            title={gt`Preview target doesn't match`}
            detail={gt`This conversation doesn't match the selected machine or project, so its preview isn't shown.`}
          />
        );
      case "permission-denied":
        return (
          <StateNotice
            icon={<Lock size={20} />}
            tone="err"
            overStill={false}
            title={gt`Preview access required`}
            detail={gt`This device doesn't have permission to view previews on ${{ host: machine.label }}. Review access to pair with preview permissions.`}
            actions={
              <button type="button" data-harbor-preview-btn="" onClick={() => onSettings("access")}>
                <span>{gt`Review access`}</span>
              </button>
            }
          />
        );
      case "checking-access":
        return (
          <StateNotice
            icon={<Globe size={20} />}
            overStill={false}
            title={gt`Checking preview access`}
            detail={gt`Confirming permissions with ${{ host: machine.label }} before opening the stream.`}
            actions={openButton}
          />
        );
      case "private":
        return (
          <StateNotice
            icon={<Lock size={20} />}
            tone="warn"
            overStill={false}
            title={gt`Private tab isn't shown here`}
            detail={gt`Incognito previews stay out of saved stills and catch up. Open Preview to view this tab directly.`}
            actions={openButton}
          />
        );
      case "local":
        return (
          <StateNotice
            icon={<Monitor size={20} />}
            tone="warn"
            overStill={renderStill}
            title={
              renderStill ? gt`Saved still · desktop tab` : gt`This preview runs in the desktop app`
            }
            detail={
              renderStill
                ? gt`Showing the last saved capture. Local desktop tabs don't stream into Harbor.`
                : gt`Local desktop tabs stay on the machine that opened them and can't stream here.`
            }
            chip={safeLabel}
            actions={openButton}
          />
        );
      case "pdf":
        return (
          <StateNotice
            icon={<FileText size={20} />}
            tone="warn"
            overStill={renderStill}
            title={gt`PDF previews open in Preview`}
            detail={gt`PDF documents render in the Preview panel instead of the live video stream.`}
            chip={safeLabel}
            actions={openButton}
          />
        );
      case "offline":
        return (
          <StateNotice
            icon={<WifiOff size={20} />}
            tone="err"
            overStill={renderStill}
            title={
              renderStill
                ? gt`Showing saved still while offline`
                : gt`${{ host: machine.label }} is offline`
            }
            detail={
              renderStill
                ? capturedAt
                  ? gt`Captured ${{ time: capturedAt }}. Live preview returns once ${{ host: machine.label }} reconnects.`
                  : gt`Live preview returns once ${{ host: machine.label }} reconnects.`
                : gt`No saved preview still is cached on this device yet.`
            }
            chip={renderStill ? undefined : safeLabel}
            actions={
              <>
                <button type="button" data-harbor-preview-btn="" onClick={() => onScreen("routes")}>
                  <span>{gt`Check routes`}</span>
                </button>
                {openButton}
              </>
            }
          />
        );
      case "unsupported":
        return (
          <StateNotice
            icon={<Monitor size={20} />}
            tone="warn"
            overStill={renderStill}
            title={
              renderStill
                ? gt`Saved still · stream unavailable here`
                : gt`Live stream unavailable here`
            }
            detail={
              renderStill
                ? gt`This host or desktop window renders this tab directly instead of streaming it here.`
                : gt`Open Preview to inspect this tab directly on this device.`
            }
            chip={safeLabel}
            actions={openButton}
          />
        );
      case "missing-tab":
        if (renderStill) return null;
        return (
          <StateNotice
            icon={<Globe size={20} />}
            overStill={false}
            title={gt`No live server tab open`}
            detail={gt`Open Preview on ${{ host: machine.label }} to start or choose a browser tab.`}
            chip={safeLabel}
            actions={openButton}
          />
        );
      case "setup": {
        const setup = activePassive?.hostSetup ?? null;
        return (
          <StateNotice
            icon={<AlertTriangle size={20} />}
            tone="warn"
            overStill={renderStill}
            title={gt`Host browser needs setup`}
            detail={
              setup
                ? previewStreamHostSetupMessage(setup, resolve)
                : gt`The host browser isn't ready to stream this tab yet.`
            }
            extra={
              setup && !renderStill ? (
                <div data-harbor-preview-setup="">
                  <CommandBlock command={setup.command} />
                </div>
              ) : null
            }
            actions={
              <>
                <button type="button" data-harbor-preview-btn="" onClick={retryStream}>
                  <RotateCw size={13} aria-hidden="true" />
                  <span>{gt`Try again`}</span>
                </button>
                {openButton}
              </>
            }
          />
        );
      }
      case "stream-denied":
        return (
          <StateNotice
            icon={<Lock size={20} />}
            tone="err"
            overStill={renderStill}
            title={gt`Browser stream was refused`}
            detail={gt`Reconnect to request fresh stream access from ${{ host: machine.label }}.`}
            actions={
              <>
                <button type="button" data-harbor-preview-btn="" onClick={retryStream}>
                  <RotateCw size={13} aria-hidden="true" />
                  <span>{gt`Reconnect`}</span>
                </button>
                {openButton}
              </>
            }
          />
        );
      case "stalled":
        return (
          <StateNotice
            icon={<AlertTriangle size={20} />}
            tone="warn"
            overStill={renderStill}
            title={gt`Live preview isn't painting yet`}
            detail={gt`${{ host: machine.label }} connected to this tab, but no frames have arrived yet.`}
            actions={
              <>
                <button type="button" data-harbor-preview-btn="" onClick={retryStream}>
                  <RotateCw size={13} aria-hidden="true" />
                  <span>{gt`Reconnect`}</span>
                </button>
                {openButton}
              </>
            }
          />
        );
      case "loading-tab":
      case "connecting":
        if (renderStill) return null;
        return (
          <StateNotice
            icon={<Globe size={20} />}
            overStill={false}
            title={gt`Connecting to live preview…`}
            detail={gt`Attaching read-only to ${{ host: machine.label }} without changing the tab.`}
            chip={safeLabel}
            actions={openButton}
          />
        );
    }
  })();

  return (
    <section
      data-harbor-preview=""
      data-harbor-preview-mode={interactiveActive ? "interactive" : decision.mode}
      aria-label={gt`Preview`}
    >
      {targetAligned && access.canReadLive && serverBrowserSupported ? (
        <HarborPreviewSessionSync threadRef={threadRef} />
      ) : null}
      <div data-harbor-preview-frame="">
        {interactiveActive && requestedTabId !== null ? (
          <div data-harbor-preview-interactive="">
            <ServerBrowserSurface
              key={interactiveToken}
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              tabId={requestedTabId}
              visible={true}
              followSize={false}
              controlPosition="bottom"
              controlTitle={
                <span data-harbor-preview-interactive-title="">
                  <Radio size={13} aria-hidden="true" />
                  <span>{gt`Live from ${{ host: machine.label }}`}</span>
                </span>
              }
              controlActions={
                <Button variant="outline" size="xs" onClick={openInPreview}>
                  <ExternalLink size={12} aria-hidden="true" />
                  {gt`Open in Preview`}
                </Button>
              }
              onControl={handleInteractiveControl}
              className="size-full min-h-0 flex-1"
            />
          </div>
        ) : (
          <div data-harbor-preview-media="">
            {renderStill && safeSrc !== null ? (
              <img
                src={safeSrc}
                alt={stillAlt}
                data-harbor-preview-still=""
                draggable={false}
                decoding="async"
              />
            ) : null}
            {renderPassiveCanvas && requestedTabId !== null ? (
              <PassivePreviewCanvas
                key={baseStreamKey}
                environmentId={threadRef.environmentId}
                threadId={threadRef.threadId}
                tabId={requestedTabId}
                streamKey={baseStreamKey}
                active={renderPassiveCanvas}
                ariaLabel={pageAriaLabel}
                onState={setPassiveState}
              />
            ) : null}
            {notice}
            {props.toolbar && (decision.mode === "live" || renderStill)
              ? createPortal(
                  <>
                    {statusPill}
                    {canTakeControl ? (
                      <button
                        type="button"
                        data-harbor-preview-btn="accent"
                        onClick={enterInteractive}
                      >
                        <MousePointerClick size={13} aria-hidden="true" />
                        <span>{gt`Take control`}</span>
                      </button>
                    ) : null}
                    {decision.mode === "live" ||
                    decision.mode === "connecting" ||
                    decision.mode === "missing-tab"
                      ? openButton
                      : null}
                  </>,
                  props.toolbar,
                )
              : null}
            {renderStill && (safeLabel || capturedAt) && decision.mode === "connecting" ? (
              <div data-harbor-preview-overlay="bottom">
                <span data-harbor-preview-pill="">
                  {safeLabel ? <span data-harbor-preview-mono="">{safeLabel}</span> : null}
                  {safeLabel && capturedAt ? <span aria-hidden="true">·</span> : null}
                  {capturedAt ? <span>{gt`Saved ${{ time: capturedAt }}`}</span> : null}
                </span>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
