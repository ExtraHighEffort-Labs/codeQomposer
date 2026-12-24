import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
  type PreviewVersion,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { RotateCwIcon, Undo2Icon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useState,
  type ReactNode,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { ServerBrowserSurface, type ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { useThreadPreviewState, type ThreadPreviewState } from "~/previewStateStore";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { ReopenedPreview } from "../preview/FinishedPreview";
import { PreviewUnreachable } from "../preview/PreviewUnreachable";
import { usePreviewStreamControl } from "../preview/previewControl";
import { versionTabMatches } from "../preview/previewVersionIndex";
import { usePreviewSession } from "../preview/usePreviewSession";
import { usePreviewVersions } from "../preview/usePreviewVersions";
import { Button } from "../ui/button";
import { useWorktreeCleaned } from "./ComparisonResultStatus";
import { rememberLiveTab, resizeLiveTab, useOpenedLiveTabs } from "./modelComparisonTabs";
import type { ComparisonRow } from "./modelComparisonTypes";
import {
  comparisonLiveTab,
  comparisonStart,
  liveTabStatus,
  livePageViewport,
  pairedPoint,
  sameViewport,
  type LivePageSize,
} from "./ModelLivePreview.logic";
import "./ModelLivePreview.css";

type Surface = RefObject<ServerBrowserHandle | null>;

function mirrorWheel(event: ReactWheelEvent, source: Surface, peer: Surface) {
  const wheel = event.nativeEvent;
  const from = source.current?.canvas();
  const to = peer.current?.canvas();
  // Only the controlling surface consumes wheel input inside a painted page.
  if (
    !wheel.defaultPrevented ||
    !from ||
    event.target !== from ||
    !to ||
    wheel.ctrlKey ||
    wheel.metaKey
  )
    return;
  const point = pairedPoint(wheel, from.getBoundingClientRect(), to.getBoundingClientRect());
  if (!point) return;
  // A non-bubbling event reaches the peer's native control guard exactly once.
  to.dispatchEvent(
    new WheelEvent("wheel", {
      ...point,
      cancelable: true,
      deltaMode: wheel.deltaMode,
      deltaX: wheel.deltaX,
      deltaY: wheel.deltaY,
      shiftKey: wheel.shiftKey,
      altKey: wheel.altKey,
    }),
  );
}

interface PageProps {
  row: ComparisonRow;
  titled: boolean;
  size: LivePageSize;
  /** The size both pages use, so the comparison stays fair. */
  saved: Pick<PreviewVersion, "width" | "height">;
  surface: Surface;
  /** The page beside this one, while the two scroll together. */
  peer: Surface | null;
}

function LivePage({
  row,
  version,
  tabId,
  state,
  titled,
  size,
  saved,
  surface,
  peer,
}: PageProps & { version: PreviewVersion; tabId: string; state: ThreadPreviewState }) {
  const gt = useGT();
  const { ref } = row;
  const [popup, setPopup] = useState<string | null>(null);
  const shownId = popup !== null && state.sessions[popup] ? popup : tabId;
  const session = state.sessions[shownId];
  const status = liveTabStatus(state, shownId);
  const url = status && status._tag !== "Idle" ? status.url : null;
  const onSite = url === null ? null : comparisonStart(url, version);
  const [start, setStart] = useState(onSite);
  if (onSite !== null && onSite !== start) setStart(onSite);
  const runtimeTabId = previewRuntimeTabId(ref, state.serverEpoch, shownId);
  const { control, onControl } = usePreviewStreamControl(runtimeTabId, true);
  const mine = control?.controller === "you";
  const [asked, setAsked] = useState<string | null>(null);
  const [painted, setPainted] = useState<string | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const setting = livePageViewport(size, saved, session?.zoomFactor ?? DEFAULT_PREVIEW_ZOOM_FACTOR);
  const current = session?.viewport ?? FILL_PREVIEW_VIEWPORT;
  const pendingSize =
    mine && session && !sameViewport(current, setting)
      ? JSON.stringify([runtimeTabId, current, setting])
      : null;
  const resize = useEffectEvent(() =>
    resizeLiveTab({ threadRef: ref, tabId: shownId, runtimeTabId }, setting),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tab's size lives on the server and may only change once this window controls the page
  useEffect(() => {
    if (pendingSize !== null) resize();
  }, [pendingSize]);
  const away =
    shownId !== tabId || (start !== null && url !== null && URL.parse(url)?.href !== start);
  return (
    <>
      <div data-model-head="">
        {titled && <strong>{row.label}</strong>}
        <span role="status" data-model-state={painted === runtimeTabId ? "live" : "connecting"}>
          {painted === runtimeTabId ? gt`Live` : gt`Connecting…`}
        </span>
        {away && (
          <button
            type="button"
            disabled={!mine}
            onClick={() => {
              if (shownId !== tabId) setPopup(null);
              else if (start !== null) surface.current?.navigate(start);
            }}
          >
            <Undo2Icon aria-hidden />
            {gt`Back to start`}
          </button>
        )}
        <button
          type="button"
          disabled={!mine}
          aria-label={gt`Reload ${{ name: row.label }}`}
          onClick={() => surface.current?.reload()}
        >
          <RotateCwIcon aria-hidden />
          {gt`Reload`}
        </button>
        <span data-model-hint="">{gt`Shift+Esc leaves the page`}</span>
        {viewport && (
          <span data-model-dimensions="">
            {viewport.width} × {viewport.height}
          </span>
        )}
      </div>
      {peer && control && !mine && (
        <p data-model-notice="" className="dark" role="status">
          {gt`Take control of both pages to scroll together.`}
        </p>
      )}
      <div
        data-model-live=""
        onWheel={peer ? (event) => mirrorWheel(event, surface, peer) : undefined}
      >
        <ServerBrowserSurface
          key={runtimeTabId}
          ref={surface}
          environmentId={ref.environmentId}
          threadId={ref.threadId}
          tabId={shownId}
          controlPosition={control && !mine ? "top" : "hidden"}
          onControl={(next) => {
            onControl(next);
            // The chat's copy of this tab can let go just after this one connects.
            if (next?.controller === "unclaimed" && next.canOperate && asked !== runtimeTabId) {
              setAsked(runtimeTabId);
              surface.current?.takeControl();
            }
          }}
          onViewport={setViewport}
          onFirstFrame={() => setPainted(runtimeTabId)}
          onPopup={setPopup}
          visible
          inComparison
          className="size-full"
        />
        {status?._tag === "LoadFailed" && (
          <div className="absolute inset-0 z-30">
            <PreviewUnreachable
              url={status.url}
              code={status.code}
              description={status.description}
              onReload={() => surface.current?.reload()}
            />
          </div>
        )}
      </div>
    </>
  );
}

/** Whether this result's page can be opened again here, or a short reason why not. */
function useReopening(row: ComparisonRow) {
  const gt = useGT();
  const { ref, shell, version } = row;
  const { environmentId } = ref;
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const server = useEnvironmentSupportsServerBrowser(environmentId);
  const preview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const projection = useAtomValue(environmentThreadDetails.threadAtom(ref))?.projection;
  const cleaned = useWorktreeCleaned(row);
  const cwd = shell?.worktreePath;
  if (!connected) return { reason: gt`This machine is offline.` };
  if (cleaned) return { reason: gt`This result’s worktree was cleaned up.` };
  if (shell?.archivedAt)
    return { reason: gt`This result is archived. Unarchive it to use its page.` };
  if (!server || !preview || !operate)
    return { reason: gt`Live pages can’t open here.`, chat: true };
  if (shell && shell.latestRun?.runId !== version?.runId)
    return { reason: gt`This conversation has newer work than this picture.`, chat: true };
  if (!projection || !cwd || projection.thread.worktreePath !== cwd)
    return { reason: gt`No live page is open.`, chat: true };
  return {
    reason: gt`No live page is open.`,
    launch: {
      projection,
      cwd,
      fullAccess:
        projection.thread.runtimeMode === "full-access" && shell.runtimeMode === "full-access",
    },
  };
}

export function ModelLivePane({
  picture,
  onOpenPreview,
  ...page
}: PageProps & {
  /** The saved picture and its header, shown while there is no page to use. */
  picture: ReactNode;
  onOpenPreview: () => void;
}) {
  const gt = useGT();
  const { ref, version, result } = page.row;
  const [opening, setOpening] = useState(false);
  usePreviewSession(ref);
  const state = useThreadPreviewState(ref);
  const sessions = useAtomValue(
    previewEnvironment.list({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    }),
  );
  const { versions, loading } = usePreviewVersions(ref);
  const connection = usePreparedConnection(ref.environmentId);
  const openedTabId = useOpenedLiveTabs((tabs) => (version && tabs.get(version.id)) ?? null);
  const { reason, launch, chat } = useReopening(page.row);
  if (!version) return picture;
  const find = (candidate: string | null) =>
    comparisonLiveTab({
      version,
      versions,
      runId: result?.runId,
      state,
      openedTabId: candidate,
    });
  const tabId = loading ? null : find(openedTabId);
  const failed = tabId !== null && liveTabStatus(state, tabId)?._tag === "LoadFailed";
  function open() {
    const origin =
      connection._tag === "Some" ? (URL.parse(connection.value.httpBaseUrl)?.origin ?? null) : null;
    const running = Object.keys(state.sessions).find(
      (id) =>
        find(id) === id &&
        liveTabStatus(state, id)?._tag !== "LoadFailed" &&
        version !== null &&
        versionTabMatches({ ...version, tabId: id }, state, origin, true),
    );
    if (version && running) rememberLiveTab(version.id, running);
    else setOpening(true);
  }
  return (
    <>
      {tabId === null ? (
        picture
      ) : (
        <LivePage key={tabId} {...page} version={version} tabId={tabId} state={state} />
      )}
      {opening && launch ? (
        <div data-model-notice="" className="dark">
          <ReopenedPreview
            version={version}
            threadRef={ref}
            {...launch}
            onOpened={(opened) => {
              rememberLiveTab(version.id, opened);
              setOpening(false);
            }}
            onClose={() => setOpening(false)}
            onOpenPreview={onOpenPreview}
          />
        </div>
      ) : tabId === null && (loading || (!state.listLoaded && !AsyncResult.isFailure(sessions))) ? (
        <p data-model-notice="" className="dark" role="status">
          {gt`Checking for a live page…`}
        </p>
      ) : tabId === null || (failed && launch) ? (
        <div data-model-notice="" className="dark">
          <span role="status">{failed ? gt`This page didn’t load.` : reason}</span>
          {launch ? (
            <Button size="xs" onClick={open}>
              {gt`Open live page`}
            </Button>
          ) : (
            chat && (
              <Button size="xs" variant="outline" onClick={onOpenPreview}>
                {gt`Open preview in chat`}
              </Button>
            )
          )}
        </div>
      ) : null}
    </>
  );
}
