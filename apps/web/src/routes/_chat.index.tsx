import { useAtomValue } from "@effect/atom-react";
import { opensNewChat } from "@t3tools/client-runtime/state/pwa";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { RefreshIcon } from "~/components/ui/refresh-icon";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { composerDraftHasUserContent, useComposerDraftStore } from "../composerDraftStore";
import { isElectron } from "../env";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useClientSettings } from "../hooks/useSettings";
import {
  consumeStartupWorkspaceRouting,
  isStartupWorkspaceEligible,
  readLastWorkspaceState,
  type StartupWorkspaceRuntimeSnapshot,
  startupWorkspaceInputsAtom,
  useReopenLastWorkspacePreference,
} from "../lastWorkspace";
import {
  areAllEnvironmentsUnavailable,
  deriveOffShellProbeState,
  REMOTE_STARTUP_WAIT_MS,
  resolveStartupWorkspace,
  selectReachableHomeProject,
} from "../lastWorkspace.logic";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { projectKeyToPath } from "../sidebarProjectGrouping";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useAnyEnvironmentHiding,
  useHiddenThreadKeys,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironments, usePrimaryEnvironment } from "../state/environments";
import { expectsPrimaryEnvironment, useEnvironmentShellHasSnapshot } from "../state/shell";
import { useEnvironmentThread } from "../state/threads";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexWorkspaceLanding />;
}

function IndexWorkspaceLanding() {
  const [startupEligible] = useState(isStartupWorkspaceEligible);
  const startupRuntime = useAtomValue(startupWorkspaceInputsAtom);
  return startupEligible ? (
    <StartupWorkspaceLanding startupRuntime={startupRuntime} />
  ) : (
    <IndexDraftLanding startupRuntime={startupRuntime} />
  );
}

function useLandingAttempt() {
  const [state, setState] = useState({ failed: false, attempt: 0 });
  const fail = () => setState((current) => ({ ...current, failed: true }));
  const retryUnopened = () =>
    setState((current) =>
      current.attempt >= 2
        ? { ...current, failed: true }
        : { ...current, attempt: current.attempt + 1 },
    );
  const error = state.failed ? (
    <DraftStartError
      onRetry={() => setState((current) => ({ failed: false, attempt: current.attempt + 1 }))}
    />
  ) : null;
  return { attempt: state.attempt, fail, retryUnopened, error };
}

function StartupWorkspaceLanding({
  startupRuntime,
}: {
  readonly startupRuntime: StartupWorkspaceRuntimeSnapshot;
}) {
  const [reopenLastWorkspace] = useReopenLastWorkspacePreference();
  const projects = useProjects();
  const threads = useVisibleThreadShells(reopenLastWorkspace);
  const hiddenThreadKeys = useHiddenThreadKeys();
  const hidingAnywhere = useAnyEnvironmentHiding();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const draftsByThreadKey = useComposerDraftStore((store) => store.draftsByThreadKey);
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const navigate = useNavigate();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const [savedWorkspace] = useState(readLastWorkspaceState);
  const [remoteGraceExpired, setRemoteGraceExpired] = useState(false);
  const landing = useLandingAttempt();
  const handledAttemptRef = useRef<number | null>(null);

  const draftHasUserContent = (draftId: string) =>
    composerDraftHasUserContent(draftsByThreadKey[draftId]);

  const baseInput = {
    ...startupRuntime,
    enabled: reopenLastWorkspace,
    eligible: true,
    expectsPrimary: expectsPrimaryEnvironment(),
    saved: savedWorkspace,
    projects,
    threads,
    hiddenThreadKeys,
    hidingAnywhere,
    draftSessions: draftThreadsByThreadKey,
    draftHasUserContent,
    remoteGraceExpired,
  };

  const preDecision = resolveStartupWorkspace({ ...baseInput, offShellProbe: null });
  const probeRef = preDecision.kind === "probe-thread" ? preDecision.threadRef : null;
  const probeDetail = useEnvironmentThread(
    probeRef?.environmentId ?? null,
    probeRef?.threadId ?? null,
  );
  const decision =
    probeRef === null
      ? preDecision
      : resolveStartupWorkspace({
          ...baseInput,
          offShellProbe: {
            ref: probeRef,
            state: deriveOffShellProbeState({
              environmentId: probeRef.environmentId,
              status: probeDetail.status,
              hasError: Option.isSome(probeDetail.error),
              thread: Option.getOrNull(probeDetail.data)?.thread ?? null,
              projects,
            }),
          },
        });

  const waitingForRemote =
    decision.kind === "wait" && decision.waitForRemote && !remoteGraceExpired;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounds startup wait on an unresponsive remote host so local navigation is never blocked
  useEffect(() => {
    if (!waitingForRemote) return;
    const timer = window.setTimeout(() => setRemoteGraceExpired(true), REMOTE_STARTUP_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waitingForRemote]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates from the startup index route once the target workspace or safe fallback is confirmed
  useEffect(() => {
    if (
      decision.kind === "wait" ||
      decision.kind === "probe-thread" ||
      decision.kind === "fallback-home"
    ) {
      return;
    }
    if (decision.kind === "unavailable") {
      consumeStartupWorkspaceRouting();
      return;
    }
    if (handledAttemptRef.current === landing.attempt || !isStillOnIndex()) {
      return;
    }
    handledAttemptRef.current = landing.attempt;
    consumeStartupWorkspaceRouting();

    if (decision.kind === "navigate-thread") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(decision.threadRef),
        replace: true,
      }).catch(landing.fail);
      return;
    }

    if (decision.kind === "navigate-draft") {
      void navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(decision.draftId),
        replace: true,
      }).catch(landing.fail);
      return;
    }

    if (decision.kind === "navigate-project") {
      const project = readProject(decision.projectRef);
      if (project === null || project.archivedAt != null) {
        return;
      }
      const projectKey = deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
      void navigate({
        to: "/projects/$projectKey",
        params: { projectKey: projectKeyToPath(projectKey) },
        replace: true,
      }).catch(landing.fail);
      return;
    }

    void handleNewThread(decision.projectRef, { replace: true, landing: true, automatic: true })
      .then((opened) => {
        if (opened === null && isStillOnIndex()) landing.retryUnopened();
      })
      .catch(landing.fail);
  }, [decision, handleNewThread, landing, navigate, projectGroupingSettings]);

  if (decision.kind === "wait" || decision.kind === "probe-thread") {
    return null;
  }

  if (decision.kind === "unavailable") {
    return <UnavailableWorkspacesNotice />;
  }

  if (decision.kind === "fallback-home") {
    return <IndexDraftLanding startupRuntime={startupRuntime} />;
  }

  return landing.error;
}

function IndexDraftLanding({
  startupRuntime,
}: {
  readonly startupRuntime: StartupWorkspaceRuntimeSnapshot;
}) {
  const { newChat } = Route.useSearch();
  const projects = useProjects();
  // A single project still needs a reachability check, but no activity ranking.
  const threads = useVisibleThreadShells(projects.length > 1);
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const landing = useLandingAttempt();
  const handledAttemptRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes the one-shot startup gate once home landing owns the route
  useEffect(() => {
    consumeStartupWorkspaceRouting();
  }, []);

  // A linked machine's cache can beat primary discovery. Bound the wait in case
  // discovery fails before the primary even has a connection state.
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const waitingForPrimary =
    !bootstrapped &&
    !primaryHasSnapshot &&
    (phase === "available" || phase === "connecting" || phase === "connected") &&
    expectsPrimaryEnvironment();
  const timedOut = useDeadlinePassed(waitingForPrimary ? deadline : null);

  const mostRecentProject =
    waitingForPrimary && !timedOut
      ? null
      : selectReachableHomeProject({ ...startupRuntime, projects, threads });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft thread in the most recent reachable project and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (
      mostRecentProject === null ||
      handledAttemptRef.current === landing.attempt ||
      !isStillOnIndex()
    ) {
      return;
    }
    if (import.meta.env.DEV && !bootstrapped) return;
    const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
    if (readProject(projectRef) === null) {
      return;
    }
    handledAttemptRef.current = landing.attempt;
    void handleNewThread(readNewThreadProjectRef(projectRef), {
      replace: true,
      landing: !newChat,
      automatic: true,
    })
      .then((opened) => {
        if (opened === null && isStillOnIndex()) landing.retryUnopened();
      })
      .catch(landing.fail);
  }, [bootstrapped, handleNewThread, landing, mostRecentProject, newChat]);

  if (mostRecentProject !== null) return landing.error;
  // A pending environment cannot prove the workspace is empty.
  if (!bootstrapped) return null;
  return areAllEnvironmentsUnavailable(startupRuntime.environments) ? (
    <UnavailableWorkspacesNotice />
  ) : (
    <NoProjectsHero />
  );
}

function UnavailableWorkspacesNotice() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>No workspace is available</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Your saved environments are offline or need permission to reconnect. Open Connections
              to reconnect or manage access.
            </T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
              <T>Open Connections</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new thread</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The project is still available. Try opening the draft again.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: (
    params: Record<string, unknown>,
  ): { standard?: boolean | undefined; newChat?: boolean | undefined } => ({
    standard: params.standard === true || undefined,
    newChat: opensNewChat(params) || undefined,
  }),
  component: ChatIndexRouteView,
});
