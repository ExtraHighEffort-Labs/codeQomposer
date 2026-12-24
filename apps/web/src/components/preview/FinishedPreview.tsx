import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  INCOGNITO_BROWSER_PROFILE_ID,
  type DiscoveredLocalServer,
  type MessageId,
  type PreviewVersion,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { projectScriptTerminalInput } from "@t3tools/shared/projectScripts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { resolveAssetUrl } from "~/assets/assetUrls";
import { resolveBrowserDefaults } from "~/browser/browserDefaults";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import {
  readThreadPreviewState,
  updatePreviewServerSnapshot,
  useThreadPreviewState,
} from "~/previewStateStore";
import { assetEnvironment } from "~/state/assets";
import { useAssistantMessageText } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { captureDesktopVersion } from "./captureDesktopVersion";
import {
  devServerCommand,
  editedSite,
  livePreviewPage,
  markPage,
  matchingServer,
  pageLoad,
  pageReport,
  runStage,
  sameSite,
  savedPreviewFile,
  siteVersions,
  versionFailure,
  versionTarget,
  type FinishedTarget,
  type PageMark,
  type RunStage,
  type SiteChange,
} from "./FinishedPreview.logic";
import {
  claimSiteTurn,
  finishSiteTurn,
  releaseSiteTurn,
  watchedSiteTurn,
} from "./finishedSiteTurns";
import { finishedVersionTarget, openFinishedSite, showFinishedPreview } from "./openFinishedSite";
import { setPreviewVersionProgress, type PreviewVersionProgress } from "./previewVersionState";
import { nextVersionNumber } from "./PreviewVersionCard.logic";
import { useControlledStreams, userControlsPreview } from "./previewControl";
import { previewRouteAt } from "./previewSiteIdentity";
import { captureVersionSizes } from "./useCompareCapture";
import { usePreviewSession } from "./usePreviewSession";
import { usePreviewVersions, useSavePreviewVersion } from "./usePreviewVersions";
import { Button } from "../ui/button";

// A reload or hot update can land just after the first loaded report.
const PAGE_SETTLE_MS = 500;

// The chat and comparison can mount the same watched reply at the same time.
const launchers = new WeakMap<NonNullable<ReturnType<typeof watchedSiteTurn>>, object>();

export function FinishedPreview({
  inline = false,
  threadRef,
  projection,
  runId,
  cwd,
  fullAccess,
  onOpenTerminal,
  onOpenPreview,
}: {
  inline?: boolean;
  threadRef: ScopedThreadRef;
  projection: ThreadStructure;
  runId: RunId;
  cwd: string;
  fullAccess: boolean;
  onOpenTerminal: (() => void) | undefined;
  onOpenPreview: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const sizes = useRef<AbortSignal | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishing consumes the turn and unmounts SiteLauncher, but its sizes belong to the visible run
  useEffect(() => {
    const extra = new AbortController();
    sizes.current = extra.signal;
    return () => extra.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- changing the conversation, reply or checkout cancels captures of the previous page
  }, [environmentId, threadId, runId, cwd]);
  const run = projection.runs.findLast((r) => r.id === runId && r.threadId === threadId);
  const watch = run?.userMessageId && watchedSiteTurn(threadRef, run.userMessageId);
  const replyId =
    watch && run?.status === "completed"
      ? projection.visibleTurnItems.findLast(
          ({ visibility, item }) =>
            visibility === "local" && item.runId === runId && item.type === "assistant_message",
        )?.sourceItemId
      : undefined;
  const reply = useAssistantMessageText(threadRef, replyId);
  const preview = useThreadPreviewState(watch && !inline ? threadRef : null);
  const openWhenReady = useEnvironmentSettings(
    environmentId,
    (settings) =>
      resolveProjectSettings(settings, projection.thread.projectId).settings
        .openPreviewWhenSiteReady,
  );
  if (!run?.userMessageId || !watch || projection.thread.id !== threadId) return null;
  const stage = runStage(run.status);
  const live = livePreviewPage(
    preview,
    cwd,
    readPreparedConnection(environmentId)?.httpBaseUrl,
    previewRuntimeFor(environmentId) ?? "desktop",
  );
  const site = stage && editedSite(projection, run, cwd, reply ?? "", live);
  if (!stage || !site) return null;
  return (
    <SiteLauncher
      key={JSON.stringify([
        threadRef.environmentId,
        threadRef.threadId,
        runId,
        projection.thread.projectId,
        projection.thread.branch,
        cwd,
        site.root,
        openWhenReady,
        fullAccess,
      ])}
      inline={inline}
      watch={watch}
      threadRef={threadRef}
      sizes={sizes}
      openWhenReady={openWhenReady}
      projectId={projection.thread.projectId}
      branch={projection.thread.branch}
      runId={runId}
      stage={stage}
      messageId={run.userMessageId}
      claimed={watch.claimed}
      site={site}
      cwd={cwd}
      worktreePath={projection.thread.worktreePath}
      fullAccess={watch.fullAccess && fullAccess}
      onOpenTerminal={onOpenTerminal}
      onOpenPreview={onOpenPreview}
    />
  );
}

/** Opens a saved version's page again in a hidden tab of its own, without saving anything. */
export function ReopenedPreview({
  version,
  threadRef,
  projection,
  cwd,
  fullAccess,
  onOpened,
  onClose,
  onOpenPreview,
}: {
  version: PreviewVersion;
  threadRef: ScopedThreadRef;
  projection: ThreadStructure;
  cwd: string;
  fullAccess: boolean;
  onOpened: (tabId: string) => void;
  onClose: () => void;
  onOpenPreview: () => void;
}) {
  const sizes = useRef<AbortSignal | null>(null);
  const run = projection.runs.findLast((r) => r.id === version.runId);
  if (!run?.userMessageId || projection.thread.id !== threadRef.threadId) return null;
  const file = version.port === null;
  return (
    <SiteLauncher
      inline
      watch={null}
      reopen={{ version, onOpened, onClose }}
      threadRef={threadRef}
      sizes={sizes}
      openWhenReady={false}
      projectId={projection.thread.projectId}
      branch={projection.thread.branch}
      runId={version.runId}
      stage="completed"
      messageId={run.userMessageId}
      claimed={false}
      site={{
        root: version.root,
        html: file ? savedPreviewFile(version.root, version.route) : null,
        standalone: file,
      }}
      cwd={cwd}
      worktreePath={projection.thread.worktreePath}
      fullAccess={fullAccess}
      onOpenTerminal={undefined}
      onOpenPreview={onOpenPreview}
    />
  );
}

type Phase =
  | { step: "editing" }
  | { step: "stopped" }
  | { step: "discover"; manual: boolean }
  | { step: "working" }
  | { step: "approval"; command: string }
  | { step: "waiting"; terminalId: string }
  | { step: "loading"; tabId: string; target: FinishedTarget; before: PageMark | null }
  | { step: "saving"; tabId: string }
  | { step: "error"; text: string; tabId?: string }
  | { step: "choose"; servers: readonly DiscoveredLocalServer[] }
  | { step: "ambiguous"; target: FinishedTarget }
  | { step: "ready" }
  | { step: "done" };

type Progress = Pick<PreviewVersionProgress, "status" | "message" | "tabId"> & {
  readonly retry?: boolean;
};

function SiteLauncher({
  inline,
  watch,
  reopen = null,
  threadRef,
  sizes,
  openWhenReady,
  projectId,
  branch,
  runId,
  stage,
  messageId,
  claimed,
  cwd,
  worktreePath,
  site,
  fullAccess,
  onOpenTerminal,
  onOpenPreview,
}: {
  inline: boolean;
  /** Null while reopening a version, which any window may do long after its reply. */
  watch: NonNullable<ReturnType<typeof watchedSiteTurn>> | null;
  reopen?: {
    readonly version: PreviewVersion;
    readonly onOpened: (tabId: string) => void;
    readonly onClose: () => void;
  } | null;
  threadRef: ScopedThreadRef;
  sizes: RefObject<AbortSignal | null>;
  openWhenReady: boolean;
  projectId: string;
  branch: string | null;
  runId: RunId;
  stage: RunStage;
  messageId: MessageId;
  claimed: boolean;
  cwd: string;
  worktreePath: string | null;
  site: SiteChange;
  fullAccess: boolean;
  onOpenTerminal: (() => void) | undefined;
  onOpenPreview: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const position = useClientSettings((settings) => settings.browserPreviewPosition);
  const settledPhase = (): Phase =>
    reopen
      ? { step: "discover", manual: true }
      : stage === "stopped"
        ? { step: "stopped" }
        : openWhenReady
          ? { step: "discover", manual: false }
          : { step: "ready" };
  const [phase, setPhase] = useState<Phase>(() =>
    stage === "working" ? { step: "editing" } : settledPhase(),
  );
  if (phase.step === "editing" && stage !== "working") setPhase(settledPhase());
  const lifetime = useRef(true);
  const busy = useRef(false);
  const serverTerminal = useRef<string | null>(null);
  const checking = phase.step === "discover" || phase.step === "waiting";
  const readFile = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    refresh: true,
  });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const adjust = useAtomCommand(previewEnvironment.adjust, { reportFailure: false });
  const terminal = useThreadTerminalActions(threadRef);
  usePreviewSession(threadRef);
  const preview = useThreadPreviewState(threadRef);
  const loadingSessions = !inline && !preview.listLoaded;
  const { versions, loading: loadingVersions } = usePreviewVersions(threadRef);
  const listVersions = useAtomQueryRunner(previewVersionEnvironment.list, {
    reportFailure: false,
    refresh: true,
  });
  const save = useSavePreviewVersion(threadRef);
  const runtime = previewRuntimeFor(environmentId) ?? "desktop";
  const history = siteVersions(versions, {
    ...site,
    threadId,
    branch,
    runtime,
    activeTabId: preview.activeTabId,
  });
  const previous = history.find((version) => version.runId !== runId) ?? null;
  const controlled = useControlledStreams(
    (streams) =>
      !!previous &&
      streams.has(previewRuntimeTabId(threadRef, preview.serverEpoch, previous.tabId)),
  );
  // A listener owned by the thread can belong to a different site in the same checkout.
  const fileRevision =
    phase.step === "discover" && (site.standalone || (!site.liveServer && previous?.port === null));
  const ports = useEnvironmentQuery(
    checking && !fileRevision
      ? previewEnvironment.discoveredServers({ environmentId, input: {} })
      : null,
  );

  const active = () =>
    lifetime.current &&
    document.visibilityState !== "hidden" &&
    readEnvironmentScope(environmentId, AuthPreviewOperateScope) &&
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) &&
    (reopen !== null || watchedSiteTurn(threadRef, messageId) === watch);
  function finish() {
    if (!reopen) finishSiteTurn(messageId, threadRef);
    lifetime.current = false;
    setPhase({ step: "done" });
    reopen?.onClose();
  }
  function fail(text: string, tabId?: string) {
    if (lifetime.current) setPhase({ step: "error", text, ...(tabId ? { tabId } : {}) });
  }
  function checkActive() {
    if (active()) return true;
    if (lifetime.current) setPhase({ step: "ready" });
    return false;
  }
  const show = async (target: FinishedTarget, separate = false) => {
    if (!checkActive()) return;
    if (inline) {
      // A comparison owns a hidden tab. Never navigate a user's tab or remember a startup URL.
      const defaults = await resolveBrowserDefaults();
      if (!checkActive()) return;
      const start =
        reopen && target.kind === "server"
          ? previewRouteAt(target.url, reopen.version.root, reopen.version.route)
          : null;
      const opened = await openPreview({
        environmentId,
        input: {
          threadId,
          url: start ?? target.url,
          runtime: "server",
          reveal: false,
          viewport:
            defaults.viewport._tag === "fill"
              ? { _tag: "freeform", width: 1280, height: 800 }
              : defaults.viewport,
          profileId: defaults.profileId,
          zoomFactor: defaults.zoomFactor,
          colorScheme: defaults.appearance,
        },
      });
      if (!checkActive()) return;
      if (opened._tag === "Failure") {
        fail(gt`The page didn’t open in Preview. Check the server and try again.`);
        return;
      }
      updatePreviewServerSnapshot(threadRef, opened.value);
      if (reopen) {
        reopen.onOpened(opened.value.tabId);
        finish();
        return;
      }
      setPhase({ step: "loading", tabId: opened.value.tabId, target, before: null });
      return;
    }
    const before = readThreadPreviewState(threadRef);
    const reloaded = new Map<string, PageMark>();
    const opened = await openFinishedSite({
      ref: threadRef,
      target,
      separate,
      position,
      openPreview,
      active,
      site: {
        root: site.root,
        versions: history,
        revision: { projectId, cwd, branch, runId },
      },
      reloadServerTab: async (tab) => {
        const result = await adjust({
          environmentId,
          input: { threadId, tabId: tab.tabId, hardReloadIfUncontrolled: true },
        });
        if (result._tag !== "Success") return false;
        // The adjustment acknowledges the request with the old page still loaded.
        reloaded.set(tab.tabId, { updatedAt: result.value.updatedAt, desktop: null });
        return true;
      },
    });
    if (!checkActive()) return;
    if (!opened) {
      fail(gt`The page didn’t open in Preview. Check the server and try again.`);
      return;
    }
    if (typeof opened !== "string") {
      if ("controlled" in opened)
        fail(gt`This page is in use. Release control when you’re ready, then retry.`);
      else setPhase({ step: "ambiguous", target });
      return;
    }
    setPhase({
      step: "loading",
      tabId: opened,
      target,
      before: reloaded.get(opened) ?? markPage(before, opened),
    });
  };

  const launch = async (command: string) => {
    if (!checkActive()) return;
    if (
      !readEnvironmentScope(environmentId, AuthTerminalReadScope) ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    ) {
      fail(gt`Starting a development server needs terminal access.`);
      return;
    }
    const directory = site.root ? `${cwd.replace(/[\\/]$/u, "")}/${site.root}` : cwd;
    const started = terminal.launchTerminal({
      location: { cwd: directory, worktreePath },
      stopOnSettle: true,
      size: { cols: 100, rows: 26 },
      place: (id) =>
        useTerminalUiStateStore
          .getState()
          .ensureTerminal(threadRef, id, { open: false, active: false }),
    });
    if (!started || (await started.result)._tag === "Failure") {
      fail(gt`Couldn’t open a terminal for Preview.`);
      return;
    }
    if (!checkActive()) return;
    serverTerminal.current = started.terminalId;
    const result = await terminal.writeToTerminal(
      started.terminalId,
      projectScriptTerminalInput(command),
      () => {},
    );
    if (result?._tag !== "Success") {
      fail(gt`Couldn’t start the development server. Check its output in the terminal.`);
    } else if (lifetime.current) setPhase({ step: "waiting", terminalId: started.terminalId });
  };

  const read = async (name: string) => {
    const result = await readFile({
      environmentId,
      input: { cwd, relativePath: site.root ? `${site.root}/${name}` : name },
    });
    return result._tag === "Success" ? result.value.contents : null;
  };
  const prepare = async (servers: readonly DiscoveredLocalServer[]) => {
    if (!reopen) {
      // An agent may have saved before the final reply reached this client.
      const listed = await listVersions({ environmentId, input: { threadId } });
      if (!checkActive()) return;
      if (listed._tag !== "Success") {
        fail(gt`Couldn’t check for an existing version. Try again.`);
        return;
      }
      if (
        listed.value.versions.some(
          (version) => version.threadId === threadId && version.runId === runId,
        )
      ) {
        finish();
        return;
      }
    }
    if (!inline && userControlsPreview(threadRef)) {
      fail(gt`This page is in use. Release control when you’re ready, then retry.`);
      return;
    }
    const owned = servers.filter(
      (p) => p.terminal?.threadId === threadId || p.agent?.threadId === threadId,
    );
    const liveServer = site.liveServer;
    const running = matchingServer(
      liveServer ? owned.filter((server) => sameSite(server.url, liveServer)) : owned,
      threadId,
      null,
    );
    if (liveServer && !running) {
      fail(gt`The site’s server isn’t running in this conversation. Start it and retry.`);
      return;
    }
    if (running) {
      serverTerminal.current = running.terminal?.terminalId ?? null;
      return show({ kind: "server", url: liveServer ?? running.url });
    }
    if (owned.length > 0) {
      setPhase({
        step: "choose",
        servers: owned.filter((server) => matchingServer([server], threadId, null)),
      });
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthFilesystemReadScope)) {
      fail(gt`Preview needs permission to read this project.`);
      return;
    }
    const manifest = fileRevision ? null : await read("package.json");
    if (!checkActive()) return;
    const command = manifest && devServerCommand(manifest);
    if (command) {
      if (
        !readEnvironmentScope(environmentId, AuthTerminalOperateScope) ||
        !readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ) {
        fail(gt`Starting a development server needs terminal access.`);
        return;
      }
      if (!fullAccess) {
        setPhase({ step: "approval", command });
        return;
      }
      return launch(command);
    }
    const html =
      site.html ??
      (previous?.port === null ? savedPreviewFile(site.root, previous.route) : null) ??
      ((await read("index.html")) !== null
        ? site.root
          ? `${site.root}/index.html`
          : "index.html"
        : null);
    if (!checkActive()) return;
    if (!html && !reopen) {
      finish();
      return;
    }
    if (manifest && /"dev"\s*:/u.test(manifest)) {
      fail(gt`This site has a custom start command. Start it in the terminal, then try again.`);
      return;
    }
    if (!html) {
      fail(gt`This result has no page to open. Start its server in the terminal, then try again.`);
      return;
    }
    const asset = await createAssetUrl({
      environmentId,
      input: { resource: { _tag: "workspace-file", threadId, path: html } },
    });
    const connection = readPreparedConnection(environmentId);
    const url =
      connection && asset._tag === "Success"
        ? resolveAssetUrl(connection.httpBaseUrl, asset.value.relativeUrl)
        : null;
    if (!url) {
      fail(gt`Couldn’t load the HTML file from this project.`);
      return;
    }
    return show({ kind: "file", path: html, url });
  };
  const run = async (action: () => Promise<void>) => {
    if (busy.current || !checkActive()) return;
    busy.current = true;
    setPhase({ step: "working" });
    try {
      await action();
    } catch {
      fail(gt`Preview couldn’t open the finished site. Try again.`);
    }
    busy.current = false;
  };

  const capture = async (tabId: string, target: FinishedTarget) => {
    if (busy.current || !checkActive()) return;
    const state = readThreadPreviewState(threadRef);
    const page = pageLoad(state, tabId, null);
    if (page.status !== "loaded") return;
    // Incognito pages are never kept, so there is no version to save.
    if (
      page.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
      versions.some((version) => version.runId === runId)
    ) {
      finish();
      return;
    }
    const pageTarget = versionTarget(target, page.url);
    const identity = pageTarget && finishedVersionTarget(pageTarget, site.root);
    if (!identity) {
      fail(gt`Preview moved to a different page, so this version wasn’t saved.`, tabId);
      return;
    }
    busy.current = true;
    setPhase({ step: "saving", tabId });
    const signal = sizes.current;
    const saveFrame = async () => {
      const desktopFrame =
        page.runtime === "desktop"
          ? await captureDesktopVersion(
              previewRuntimeTabId(threadRef, state.serverEpoch, tabId),
              page.url,
            )
          : null;
      if (!checkActive()) return;
      const current = pageLoad(readThreadPreviewState(threadRef), tabId, null);
      if (
        current.status !== "loaded" ||
        current.url !== page.url ||
        current.profileId !== page.profileId ||
        current.runtime !== page.runtime
      ) {
        fail(gt`Preview moved to a different page, so this version wasn’t saved.`, tabId);
        return;
      }
      const saved = await save(
        {
          threadId,
          runId,
          tabId,
          runtime: page.runtime,
          profileId: page.profileId,
          root: site.root,
          route: identity.route,
          port: identity.port,
          desktopFrame,
        },
        signal ? { signal } : undefined,
      );
      if (!checkActive()) return;
      finish();
      if (signal && !signal.aborted)
        void captureVersionSizes({ threadRef, version: saved, save, signal });
    };
    await saveFrame()
      .catch((error: unknown) => {
        const failure = versionFailure(error);
        if (failure.saved) {
          // A different page won the race. Refresh history without claiming this tab was saved.
          void listVersions({ environmentId, input: { threadId } });
        }
        fail(failure.message ?? gt`Couldn’t save this version. Try again.`, tabId);
      })
      .finally(() => {
        busy.current = false;
      });
  };

  const scan = useEffectEvent(
    (
      phase: Phase,
      servers: readonly DiscoveredLocalServer[] | undefined,
      error: typeof ports.error,
    ) => {
      if (!checking || busy.current || !lifetime.current) return;
      if (error) {
        fail(error);
        return;
      }
      if (!servers) return;
      if (phase.step === "waiting") {
        const found = matchingServer(servers, threadId, phase.terminalId);
        if (found) void run(() => show({ kind: "server", url: found.url }));
      } else if (!watch) {
        void run(() => prepare(servers));
      } else if (phase.step === "discover") {
        if (versions.some((version) => version.runId === runId)) {
          finish();
          return;
        }
        const owner = launchers.get(watch);
        if (owner && owner !== lifetime) {
          setPhase({ step: "done" });
          return;
        }
        if (!phase.manual && (!openWhenReady || !claimSiteTurn(threadRef, messageId))) {
          setPhase({ step: "ready" });
          return;
        }
        if (phase.manual) claimSiteTurn(threadRef, messageId);
        launchers.set(watch, lifetime);
        void run(() => prepare(servers));
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel pending work and drop this run's version progress when leaving this conversation
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
      if (watch && launchers.get(watch) === lifetime) {
        launchers.delete(watch);
        if (inline) releaseSiteTurn(watch);
      }
      if (!inline) setPreviewVersionProgress(scopeThreadRef(environmentId, threadId), null);
    };
  }, [environmentId, threadId, inline, watch]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wait for the listener before acting on discovered servers
  useEffect(() => {
    if (!checking || (phase.step === "discover" && (loadingVersions || loadingSessions))) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) scan(phase, fileRevision ? [] : ports.data?.servers, ports.error);
    });
    return () => {
      cancelled = true;
    };
  }, [checking, fileRevision, loadingSessions, loadingVersions, ports.data, ports.error, phase]);

  const loadingControlled = useControlledStreams(
    (streams) =>
      phase.step === "loading" &&
      streams.has(previewRuntimeTabId(threadRef, preview.serverEpoch, phase.tabId)),
  );
  const settleKey =
    phase.step === "loading" &&
    pageLoad(preview, phase.tabId, phase.before, loadingControlled).status !== "loading"
      ? pageReport(preview, phase.tabId)
      : null;
  const settle = useEffectEvent(() => {
    if (phase.step !== "loading" || !lifetime.current) return;
    const inUse = userControlsPreview(threadRef, phase.tabId);
    const page = pageLoad(readThreadPreviewState(threadRef), phase.tabId, phase.before, inUse);
    if (page.status === "closed") {
      if (inUse)
        fail(gt`This page is in use. Release control when you’re ready, then retry.`, phase.tabId);
      else finish();
    } else if (page.status === "missing")
      fail(gt`The Preview tab closed before this version was saved.`);
    else if (page.status === "failed")
      fail(
        page.description || gt`The page didn’t open in Preview. Check the server and try again.`,
        phase.tabId,
      );
    else if (page.status === "loaded") void capture(phase.tabId, phase.target);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- capture only after the browser's navigation result stops changing
  useEffect(() => {
    if (settleKey === null) return;
    const timer = setTimeout(settle, PAGE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settleKey]);
  const timeout = useEffectEvent(() => {
    if (phase.step === "waiting")
      fail(gt`The server hasn’t responded. Check its output in the terminal.`);
    else if (phase.step === "discover")
      fail(gt`Couldn’t check for a running site on this machine.`);
    else if (phase.step === "loading")
      fail(gt`Preview is still waiting for this page to load.`, phase.tabId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop waiting for a terminal that failed to start its server
  useEffect(() => {
    if (phase.step !== "discover" && phase.step !== "waiting" && phase.step !== "loading") return;
    const timer = setTimeout(timeout, 30000);
    return () => clearTimeout(timer);
  }, [phase.step]);

  const describe = (): Progress | null => {
    switch (phase.step) {
      case "editing":
        return openWhenReady
          ? { status: "building", message: gt`Waiting for the reply to finish` }
          : null;
      case "stopped":
        // Worth saying only while a saved version stands in for the unfinished edit.
        return openWhenReady && previous
          ? { status: "failed", message: gt`The reply stopped before the site was ready.` }
          : null;
      case "discover":
        return phase.manual || (openWhenReady && !claimed)
          ? { status: "building", message: gt`Opening Preview…` }
          : null;
      case "working":
        return { status: "building", message: gt`Opening Preview…` };
      case "approval":
        return { status: "building", message: gt`Waiting for approval to start the server` };
      case "waiting":
        return { status: "building", message: gt`Starting the development server…` };
      case "loading":
        return { status: "building", message: gt`Checking the page…`, tabId: phase.tabId };
      case "saving":
        return { status: "building", message: gt`Saving this version…`, tabId: phase.tabId };
      case "error":
        return {
          status: "failed",
          message: phase.text,
          retry: true,
          ...(phase.tabId ? { tabId: phase.tabId } : {}),
        };
      default:
        return null;
    }
  };
  const progress = describe();
  const progressKey = JSON.stringify([progress, previous?.id ?? null, controlled]);
  const publish = useEffectEvent(() => {
    if (!progress) {
      setPreviewVersionProgress(threadRef, null);
      return;
    }
    const { retry, ...shown } = progress;
    const terminalId = serverTerminal.current;
    setPreviewVersionProgress(threadRef, {
      ...shown,
      runId,
      number: nextVersionNumber(versions[0] ?? null),
      previous: controlled ? null : previous,
      ...(shown.status === "failed" && terminalId && onOpenTerminal
        ? {
            openTerminal: () => {
              useTerminalUiStateStore.getState().setActiveTerminal(threadRef, terminalId);
              onOpenTerminal();
            },
          }
        : {}),
      ...(retry ? { retry: () => setPhase({ step: "discover", manual: true }) } : {}),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the composer's version card reads this run's progress from a shared store
  useEffect(() => {
    if (!inline && progressKey) publish();
  }, [inline, progressKey]);

  // Progress, failures and retries show in the version card under the composer.
  if (
    phase.step !== "approval" &&
    phase.step !== "choose" &&
    phase.step !== "ambiguous" &&
    phase.step !== "ready" &&
    !(inline && progress)
  )
    return null;
  return (
    <div
      className={
        inline
          ? "flex min-w-0 flex-wrap items-center gap-1.5 px-2 py-1 text-xs"
          : "flex flex-wrap items-center gap-2 rounded-t-2xl border border-b-0 bg-muted px-4 pt-3 pb-8 text-sm"
      }
      data-finished-preview=""
    >
      <div role="status" className="min-w-0 flex-[1_1_18rem] [overflow-wrap:anywhere]">
        {inline && progress && phase.step !== "approval" ? (
          progress.message
        ) : phase.step === "approval" ? (
          <>
            <strong>{gt`Run this command to preview the site?`}</strong>
            <code className="block text-xs text-muted-foreground">{phase.command}</code>
          </>
        ) : phase.step === "ambiguous" ? (
          gt`The site changed ports. Several tabs could match. Open a new tab and keep those tabs unchanged?`
        ) : phase.step === "choose" ? (
          gt`Choose which server to use in Preview.`
        ) : (
          gt`Your site is ready to preview.`
        )}
      </div>
      {phase.step === "approval" && (
        <Button size="sm" onClick={() => void run(() => launch(phase.command))}>
          {gt`Run and preview`}
        </Button>
      )}
      {(phase.step === "ready" || phase.step === "error") && (
        <Button size="sm" onClick={() => setPhase({ step: "discover", manual: true })}>
          {phase.step === "error" ? gt`Retry` : gt`Open preview`}
        </Button>
      )}
      {phase.step === "ambiguous" && (
        <Button size="sm" onClick={() => void run(() => show(phase.target, true))}>
          {gt`Open in new tab`}
        </Button>
      )}
      {phase.step === "choose" &&
        phase.servers.map((server) => (
          <Button
            key={server.url}
            size="sm"
            onClick={() => {
              serverTerminal.current = server.terminal?.terminalId ?? null;
              void run(() => show({ kind: "server", url: server.url }));
            }}
          >
            {new URL(server.url).host}
          </Button>
        ))}
      {phase.step === "choose" && phase.servers.length === 0 && (
        <Button
          size="sm"
          onClick={() => {
            finish();
            if (inline) onOpenPreview();
            else showFinishedPreview(threadRef, position, onOpenPreview);
          }}
        >
          {gt`Open preview`}
        </Button>
      )}
      {(!inline || !progress || phase.step === "approval" || phase.step === "error") && (
        <Button size="sm" variant="ghost" onClick={finish}>
          {gt`Dismiss`}
        </Button>
      )}
    </div>
  );
}
