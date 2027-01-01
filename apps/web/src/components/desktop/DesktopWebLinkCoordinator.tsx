import { desktopProviderAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { isAppSchemeLink, promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { useRouter } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { useMessages, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { openFileInPreview, openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { requestConfirmDialog } from "../../confirmDialog";
import { connectPairing } from "../../connection/onboarding";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useClientSettings } from "../../hooks/useSettings";
import { useOpenChangeRequestLink } from "../../lib/openPullRequestLink";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { assetEnvironment } from "../../state/assets";
import { readProject, readThreadShell } from "../../state/entities";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironment } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { takeProviderAuthReturn } from "../settings/CodexSetupSection.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** A link handed over by the OS is a plain click: nothing about it asks for the browser. */
const externalClick = {
  preventDefault() {},
  stopPropagation() {},
  metaKey: false,
  ctrlKey: false,
};

/** Resolves once every reachable environment has reported its projects or settled offline. */
const projectsSettled = (): Promise<void> =>
  Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, allReachableShellsLiveAtom).pipe(
      Stream.filter((settled) => settled),
      Stream.runHead,
      Effect.asVoid,
    ),
  );

/** The conversation an app link without its server part names, with the rest of the link. */
function serverlessThreadLink(url: string): { threadId: string; search: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parsed.host !== "threads" || parts.length !== 1) return null;
  try {
    return { threadId: decodeURIComponent(parts[0]!), search: parsed.search };
  } catch {
    return null;
  }
}

function routeThreadRef(routeParams: Record<string, string | undefined>): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(routeParams);
  if (target === null) return null;
  if (target.kind === "server") return target.threadRef;
  const session = useComposerDraftStore.getState().getDraftSession(target.draftId);
  if (!session || session.promotedTo) return null;
  return scopeThreadRef(session.environmentId, session.threadId);
}

/**
 * HTML files are served by this machine's environment, so only its threads can
 * take them.
 */
function threadShowingBrowser(
  threadRef: ScopedThreadRef | null,
  fileEnvironmentId: EnvironmentId | null,
): ScopedThreadRef | null {
  if (threadRef === null || !isPreviewAvailableFor(threadRef.environmentId)) return null;
  if (fileEnvironmentId !== null && threadRef.environmentId !== fileEnvironmentId) return null;
  const surface = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  return surface?.kind === "preview" ? threadRef : null;
}

export function DesktopWebLinkCoordinator() {
  const m = useMessages();
  const router = useRouter();
  const gt = useGT();
  const primaryEnvironment = usePrimaryEnvironment();
  const openPullRequestsInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const openChangeRequest = useOpenChangeRequestLink();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const httpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironment?.environmentId ?? null);
  const queueRef = useRef(Promise.resolve());
  const pairedUrlsRef = useRef(new Set<string>());
  const webLinks = window.desktopBridge?.webLinks;
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  // With Local environment disabled there is no primary to wait for, so links run against the
  // saved remote environments instead of waiting forever.
  const primaryReady =
    localEnvironmentDisabled ||
    (primaryEnvironment?.connection.phase === "connected" &&
      primaryEnvironment.serverConfig !== null);
  // Links that open in this machine's browser panel or workspace wait here until its server is up.
  const primaryWaiters = useRef<{ ready: boolean; release: Array<() => void> }>({
    ready: false,
    release: [],
  });
  const untilPrimaryReady = () =>
    primaryWaiters.current.ready
      ? Promise.resolve()
      : new Promise<void>((resolve) => primaryWaiters.current.release.push(resolve));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases links held until this machine's server connects
  useEffect(() => {
    const waiters = primaryWaiters.current;
    waiters.ready = primaryReady;
    if (primaryReady) for (const release of waiters.release.splice(0)) release();
  }, [primaryReady]);

  const reportFailure = (url: string, description = url) => {
    toastManager.add(
      stackedThreadToast({ type: "error", title: gt`Could not open the link`, description }),
    );
  };

  const reportPairingFailure = (error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not add environment`,
        description: thrownErrorMessage(error, m) ?? gt`The environment was not added.`,
      }),
    );

  // Any page can open a pairing link, so the user confirms the host before its one-time token is spent.
  const pairFromLink = async (pairingUrl: string) => {
    // A repeated click would only ask again and then fail on the spent one-time token.
    if (pairedUrlsRef.current.has(pairingUrl)) return;
    // The origin keeps the scheme visible, so a plain HTTP backend is not mistaken for HTTPS.
    let origin: string;
    try {
      origin = new URL(resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl).origin;
    } catch (error) {
      reportPairingFailure(error);
      return;
    }
    const confirmed =
      (await requestConfirmDialog(gt`Add the environment at ${{ origin }}?`)) ?? false;
    if (!confirmed) return;
    const result = await connectPairingEnvironment({ pairingUrl });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) reportPairingFailure(squashAtomCommandFailure(result));
      return;
    }
    pairedUrlsRef.current.add(pairingUrl);
    toastManager.add({
      type: "success",
      title: gt`Backend added`,
      description: gt`The environment is saved and will reconnect on app startup.`,
    });
  };

  const startThread = async (
    url: string,
    activeEnvironmentId: EnvironmentId | null,
  ): Promise<ScopedThreadRef | null> => {
    const environmentId =
      activeEnvironmentId !== null && scratchWorkspaceRootFor(activeEnvironmentId) !== null
        ? activeEnvironmentId
        : scratchEnvironmentId(primaryEnvironment?.environmentId ?? null);
    if (environmentId === null) {
      reportFailure(url);
      return null;
    }
    const project = await openScratchProject(environmentId, gt`Could not open the link`);
    if (!project) return null;
    const opened = await openThread(scopeProjectRef(project.environmentId, project.id));
    if (!opened) {
      reportFailure(url);
      return null;
    }
    const threadRef = scopeThreadRef(project.environmentId, opened.threadId);
    useRightPanelStore.getState().requestMaximize(threadRef);
    return threadRef;
  };

  const openInBrowser = useEffectEvent(async (url: string) => {
    const routeParams = router.state.matches.at(-1)?.params ?? {};
    const isFile = url.startsWith("file:");
    // Only this machine's environment serves files, so fail before starting a thread.
    if (isFile && httpBaseUrl === null) {
      reportFailure(url);
      return;
    }
    const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
    const activeThreadRef = routeThreadRef(routeParams);
    const threadRef =
      threadShowingBrowser(activeThreadRef, isFile ? primaryEnvironmentId : null) ??
      (await startThread(
        url,
        // Files need this machine's environment; a webpage follows the thread on screen.
        isFile ? primaryEnvironmentId : (activeThreadRef?.environmentId ?? null),
      ));
    if (threadRef === null) return;
    const result = isFile
      ? httpBaseUrl === null
        ? null
        : await openFileInPreview({
            threadRef,
            filePath: decodeURIComponent(new URL(url).pathname),
            workspaceRoot: undefined,
            httpBaseUrl,
            createAssetUrl,
            openPreview,
          })
      : await openUrlInPreview({ threadRef, url, openPreview });
    if (result === null) {
      reportFailure(url);
      return;
    }
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      reportFailure(url, thrownErrorMessage(error, m) ?? url);
    }
  });

  const openLink = useEffectEvent(async (url: string) => {
    const destination = desktopProviderAuthReturnUrl(url, window.location.protocol);
    if (destination) {
      // Only a sign-in this window still waits for may move it. A repeated return, or one for an
      // attempt that was cancelled, replaced or left, keeps the user where they are.
      if (takeProviderAuthReturn(destination.href))
        await router.navigate({
          href: destination.pathname + destination.search + destination.hash,
        });
      return;
    }
    const pairingUrl = readPairingAppLink(url);
    if (pairingUrl !== null) {
      await pairFromLink(pairingUrl);
      return;
    }
    const appPath = promptLinkAppPath(url);
    if (appPath !== null) {
      // router.navigate would reserialize the prompt query before history keeps it.
      router.history.push(appPath);
      return;
    }
    // Never open the app's own scheme in the browser; say what is wrong with it instead.
    if (isAppSchemeLink(url)) {
      // A link that lost its server part still names a conversation. Its page opens it, prompt
      // and all, once discovery finds exactly one, and otherwise says what it found.
      const named = serverlessThreadLink(url);
      if (named !== null) {
        await router.navigate({
          href: `/link/${encodeURIComponent(named.threadId)}${named.search}`,
        });
        return;
      }
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`This link is incomplete`,
          description: gt`It does not name a conversation or a new thread. Copy the link again from where it was shared.`,
          actionProps: {
            children: gt`Go to conversations`,
            onClick: () => {
              toastManager.close(toastId);
              void router.navigate({ href: "/" });
            },
          },
        }),
      );
      return;
    }
    const routeParams = router.state.matches.at(-1)?.params ?? {};
    const routeTarget = resolveThreadRouteTarget(routeParams);
    const activeThreadRef = routeTarget?.kind === "server" ? routeTarget.threadRef : undefined;
    const activeThread = activeThreadRef ? readThreadShell(activeThreadRef) : null;
    const activeProject =
      activeThread && activeThreadRef
        ? readProject(scopeProjectRef(activeThreadRef.environmentId, activeThread.projectId))
        : null;
    const commitThreadRef =
      activeThread &&
      sourceControlClients.parseCommitUrl(url, activeProject?.repositoryIdentity?.provider) !== null
        ? activeThreadRef
        : undefined;
    // A commit the thread's workspace lacks continues here, after its lookup.
    const openUnavailableCommit = () => {
      queueRef.current = queueRef.current
        .then(() => openInBrowser(url))
        .catch((error: unknown) => reportFailure(url, thrownErrorMessage(error, m) ?? url));
    };
    if (openChangeRequest(externalClick, url, commitThreadRef, undefined, openUnavailableCommit))
      return;
    await openInBrowser(url);
  });

  const receiveLink = useEffectEvent((url: string) => {
    // App links name their own server (or none) and the route says if it is away, so they open
    // at once, even while this machine's server is still starting or has stopped.
    const appLink =
      Boolean(desktopProviderAuthReturnUrl(url, window.location.protocol)) ||
      readPairingAppLink(url) !== null ||
      promptLinkAppPath(url) !== null ||
      isAppSchemeLink(url);
    // A connected server publishes its config before its project snapshot, so a source control
    // link delivered at launch would miss its project and fall through to the browser. Hold
    // those links until discovery settles; an ordinary link never waits for it.
    const sourceControl =
      openPullRequestsInApp &&
      (sourceControlClients.parseChangeRequestUrl(url) !== null ||
        sourceControlClients.parseCommitUrl(url) !== null);
    const hold = appLink
      ? Promise.resolve()
      : untilPrimaryReady().then(() => (sourceControl ? projectsSettled() : undefined));
    void hold.then(() => {
      // A link that fails on the way still says so; it never just disappears.
      queueRef.current = queueRef.current
        .then(() => openLink(url))
        .catch((error: unknown) => reportFailure(url, thrownErrorMessage(error, m) ?? url));
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop web link opens over the bridge and marks the renderer ready
  useEffect(() => {
    if (webLinks === undefined) return;
    let subscribed = true;
    const unsubscribe = webLinks.onOpen(receiveLink);
    queueMicrotask(() => {
      if (subscribed) void webLinks.setReady(true).catch(() => undefined);
    });
    return () => {
      subscribed = false;
      void webLinks.setReady(false).catch(() => undefined);
      unsubscribe();
    };
  }, [webLinks]);

  return null;
}
