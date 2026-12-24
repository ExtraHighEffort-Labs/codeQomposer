import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { type AnyRouter, useNavigate, useRouter } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";

import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { getClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isStartupWorkspaceEligible, startupWorkspaceInputsAtom } from "../../lastWorkspace";
import { selectReachableHomeProject } from "../../lastWorkspace.logic";
import { readNewThreadProjectRef } from "../../lib/newThreadProject";
import { readRightPanelSheetLayout } from "../../hooks/useRightPanelSheetLayout";
import { revealThreadTerminal } from "../../lib/revealThreadTerminal";
import { threadPopoutWindow } from "../../threadPopoutStore";
import { focusTerminalOnNavigation } from "../../lib/terminalFocus";
import { readThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanel,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import {
  buildSidebarProjectSnapshots,
  projectKeyFromPath,
  projectKeyToPath,
  resolveSidebarProjectScopeKey,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { readProjects, readThreadShell, readThreadShells } from "../../state/entities";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { allEnvironmentShellsBootstrappedAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAtomCommand } from "../../state/use-atom-command";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import {
  buildThreadRouteParams,
  isThreadRoutePathname,
  resolveThreadRouteTarget,
} from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { openWorkTarget } from "../project/openWorkTarget";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useCloseMobileSidebar } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openAddProject } from "../AddProjectToMachineDialog";
import { openCommandPalette } from "../../commandPaletteBus";
import { inbox, openConversationNavigator } from "./conversationNavigatorState";
import { getAppModalReturnThreadTarget, isAppModalPage } from "./mainAppLocation";
import {
  chooseThread,
  isListedThread,
  threadSignals,
  wantedSignal,
  type ThreadSignal,
} from "./useWorkspaceNavigation.logic";
import { openWorkspaceExplorer } from "./WorkspaceExplorer";

/** Destinations about a project, which open in a named conversation but never pick one. */
const PROJECT_DESTINATIONS = new Set(["home", "pull"]);

type ProjectGroups = ReturnType<typeof readProjectGroups>;

/** The sidebar's folders as they stand, so a project key names what the sidebar shows. */
function readProjectGroups() {
  const settings = selectProjectGroupingSettings(getClientSettings());
  const groups = buildSidebarProjectSnapshots({
    projects: readProjects(),
    settings,
    groupScratchProjects: true,
    primaryEnvironmentId: readPrimaryEnvironmentId(),
    resolveEnvironmentLabel: () => null,
  });
  return {
    named(key: string) {
      const found = resolveSidebarProjectScopeKey({
        groups,
        key,
        settings,
        canClearMissingScope: true,
      });
      return groups.find((group) => group.projectKey === found) ?? null;
    },
    of(project: ScopedProjectRef) {
      return (
        groups.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === project.environmentId && ref.projectId === project.projectId,
          ),
        ) ?? null
      );
    },
  };
}

/** The folder's listed conversations, most recent first. */
function projectThreads(group: SidebarProjectSnapshot) {
  const threads = readThreadShells().filter(
    (thread) =>
      isListedThread(thread) &&
      group.memberProjectRefs.some(
        (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
      ),
  );
  return sortThreads(threads, "updated_at").map((thread) =>
    scopeThreadRef(thread.environmentId, thread.id),
  );
}

const sameThread = (left: ScopedThreadRef, right: ScopedThreadRef) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

/** What each conversation holds, read once per request from what this window already has. */
function signalReader() {
  const read = new Map<string, ReadonlySet<ThreadSignal>>();
  return (ref: ScopedThreadRef, signal: ThreadSignal) => {
    const key = scopedThreadKey(ref);
    let signals = read.get(key);
    if (!signals) {
      signals = threadSignals({
        thread: readThreadShell(ref),
      });
      read.set(key, signals);
    }
    return signals.has(signal);
  };
}

/** The conversation on screen, or the one behind Settings or Usage. */
function readOriginatingThreadTarget(router: AnyRouter) {
  const params: Partial<Record<string, string>> = router.state.matches.at(-1)?.params ?? {};
  // Settings and Usage open over the last main view, whose conversation is still the context.
  const target = isAppModalPage(router.state.location.pathname)
    ? getAppModalReturnThreadTarget()
    : resolveThreadRouteTarget(params);
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const thread = target?.kind === "server" ? target.threadRef : (draft?.promotedTo ?? null);
  return { params, target, draft, thread };
}

/** Where the person is: a conversation, a new conversation's draft or a project overview. */
function readOpenPlace(
  origin: ReturnType<typeof readOriginatingThreadTarget>,
  groups: ProjectGroups,
) {
  const { params, draft, thread } = origin;
  const draftProject = draft && scopeProjectRef(draft.environmentId, draft.projectId);
  const overviewKey =
    params.projectKey === undefined ? null : projectKeyFromPath(params.projectKey);
  return {
    thread,
    draftProject,
    /** Whether the page belongs to a project even when no conversation is open. */
    inProject: overviewKey !== null || draftProject !== null,
    project:
      overviewKey !== null ? groups.named(overviewKey) : draftProject && groups.of(draftProject),
  };
}

function targetProject(group: SidebarProjectSnapshot, own: ScopedProjectRef | null) {
  const member =
    own &&
    group.memberProjectRefs.find(
      (ref) => ref.environmentId === own.environmentId && ref.projectId === own.projectId,
    );
  return {
    environmentId: member ? member.environmentId : group.environmentId,
    projectId: member ? member.projectId : group.id,
  };
}

/**
 * Opens one of the workspace destinations, in the conversation or project it names, else the one
 * on screen, else the named project's most recent conversation that has what the destination
 * shows. Each opens the app's own view of genuine records; a destination with nothing to show
 * opens the nearest view that has. It starts no work and keeps every draft.
 */
export function useWorkspaceNavigation() {
  return useWorkspaceDestination(useCloseMobileSidebar());
}

export function useWorkspaceDestination(leave: () => void = () => {}) {
  const router = useRouter();
  const navigate = useNavigate();
  const m = useMessages();
  const startThread = useNewThreadHandler();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  return useStableCallback(
    (
      destination: string,
      threadRef?: ScopedThreadRef,
      projectKey?: string,
      _taskId?: string,
    ): void => {
      switch (destination) {
        case "explore":
        case "search":
          leave();
          return openWorkspaceExplorer();
        case "inbox":
          return void inbox.open(null);
        case "landing": {
          leave();
          const { href, pathname } = router.state.location;
          const replace = isAppModalPage(pathname);
          const showIndex = () => {
            if (router.state.location.href === href) void navigate({ to: "/", replace });
          };
          // Avoid mounting the previous page and then the index just to open the Home draft.
          // Startup, handheld routing and open drafts keep the index’s full checks.
          if (
            isStartupWorkspaceEligible() ||
            window.matchMedia("(max-width: 759px), (max-width: 1199px) and (pointer: coarse)")
              .matches ||
            resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {})?.kind === "draft" ||
            !appAtomRegistry.get(allEnvironmentShellsBootstrappedAtom)
          )
            return showIndex();
          const runtime = appAtomRegistry.get(startupWorkspaceInputsAtom);
          const project = selectReachableHomeProject({
            projects: readProjects(),
            threads: appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
            primaryEnvironmentId: runtime.primaryEnvironmentId,
            environments: runtime.environments,
          });
          if (!project) return showIndex();
          return void startThread(
            readNewThreadProjectRef(scopeProjectRef(project.environmentId, project.id)),
            { landing: true, replace },
          ).then((opened) => {
            if (!opened) showIndex();
          }, showIndex);
        }
        case "runs":
          leave();
          return void navigate({ to: "/runs" });
        case "machines":
          leave();
          return void navigate({ to: "/settings/connections" });
        case "automations":
          leave();
          return void navigate({ to: "/automations" });
        case "tools": {
          leave();
          if (!threadRef && router.state.location.pathname === "/tools") return;
          const originating = threadRef ?? readOriginatingThreadTarget(router).thread;
          return void navigate({
            to: "/tools",
            ...(originating
              ? { search: { env: originating.environmentId, thread: originating.threadId } }
              : {}),
          });
        }
        case "settings":
          leave();
          return void navigate({ to: "/settings/general" });
        case "projects":
          leave();
          return void navigate({ to: "/settings/projects" });
      }

      const origin = readOriginatingThreadTarget(router);
      // Home already has the draft that Chat opens. No project or conversation search is needed.
      if (
        destination === "chat" &&
        !threadRef &&
        projectKey === undefined &&
        origin.target?.kind === "draft" &&
        origin.draft &&
        !origin.thread
      ) {
        leave();
        if (router.state.location.hash === "home")
          void navigate({ to: "/draft/$draftId", params: { draftId: origin.target.draftId } });
        return;
      }
      const groups = readProjectGroups();
      const open = readOpenPlace(origin, groups);
      // A named project lends its conversations; so does the project page on screen.
      const searching = projectKey !== undefined || (open.thread === null && open.inProject);
      const searched =
        projectKey !== undefined ? groups.named(projectKey) : open.thread ? null : open.project;
      const candidates = searching ? (searched ? projectThreads(searched) : []) : null;
      const has = signalReader();
      const shown = open.thread;
      // The conversation on screen stands in for a named one while it is in the searched project.
      const onScreen =
        shown && (candidates === null || candidates.some((ref) => sameThread(ref, shown)))
          ? shown
          : null;
      const thread =
        threadRef ??
        (PROJECT_DESTINATIONS.has(destination)
          ? onScreen
          : chooseThread({ wanted: wantedSignal(destination), named: onScreen, candidates, has }));
      const shell = thread && readThreadShell(thread);
      const own = shell
        ? scopeProjectRef(shell.environmentId, shell.projectId)
        : thread
          ? null
          : open.draftProject;
      const group = searched ?? (own && groups.of(own));
      const projectTarget = group && targetProject(group, own);

      const showThread = (ref: ScopedThreadRef) => {
        leave();
        if (isThreadRoutePathname(router.state.location.pathname, ref)) return;
        useThreadSelectionStore.getState().clearSelection();
        return navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
      };
      const showConversation = (ref: ScopedThreadRef) => {
        // The conversation's own pages (live run, task history, requests) show with no panel open.
        useRightPanelStore.getState().close(ref);
        void showThread(ref);
      };
      const goHome = () => {
        leave();
        const key =
          projectKey !== undefined ? (searched?.projectKey ?? projectKey) : group?.projectKey;
        void (key === undefined
          ? navigate({ to: "/" })
          : navigate({
              to: "/projects/$projectKey",
              params: { projectKey: projectKeyToPath(key) },
            }));
      };

      switch (destination) {
        case "home":
          return goHome();
        case "pull": {
          if (thread && visibleThreadPullRequests(shell?.pullRequests ?? []).length > 0) {
            useRightPanelStore.getState().open(thread, "pull-requests");
            return void showThread(thread);
          }
          leave();
          return void navigate({
            to: "/pull-requests",
            search: {
              ...readPullRequestListPreferences(),
              ...(projectTarget
                ? { projectId: projectTarget.projectId, environmentId: projectTarget.environmentId }
                : {}),
            },
          });
        }
        case "add-project":
          leave();
          return openAddProject({ environmentId: projectTarget?.environmentId ?? null });
        case "new":
          leave();
          if (projectTarget)
            return void startThread(
              readNewThreadProjectRef(
                scopeProjectRef(projectTarget.environmentId, projectTarget.projectId),
              ),
            );
          return openCommandPalette({ open: "new-thread-in" });
        case "chat":
          if (thread) return showConversation(thread);
          return candidates === null ? openConversationNavigator() : goHome();
        case "requests":
          if (thread && has(thread, "request")) return showConversation(thread);
          return void inbox.open(null);
      }

      if (!thread) return goHome();
      const panels = useRightPanelStore.getState();
      switch (destination) {
        case "live":
          return showConversation(thread);
        case "changes":
          panels.open(thread, "diff");
          return void showThread(thread);
        case "preview": {
          const showing = selectActiveRightPanel(panels.byThreadKey, thread);
          const environmentId = thread.environmentId;
          if (
            showing !== "preview" &&
            showing !== "device" &&
            isPreviewAvailableFor(environmentId) &&
            readEnvironmentScope(environmentId, AuthPreviewOperateScope)
          ) {
            const tabId = readThreadPreviewState(thread).activeTabId;
            if (tabId) panels.openBrowser(thread, tabId);
            else
              void addBrowserSurface({ threadRef: thread, openPreview }).then((result) => {
                if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
                const error = squashAtomCommandFailure(result);
                if (!isBrowserSettingsReadError(error)) return;
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: m(msg("Unable to open browser")),
                    description: errorDisplayMessage(error, m) ?? error.message,
                  }),
                );
              });
          }
          return void showThread(thread);
        }
        case "terminal": {
          const environmentId = thread.environmentId;
          const conversation = { environmentId, id: thread.threadId };
          if (
            !readEnvironmentScope(environmentId, AuthTerminalReadScope) &&
            !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
          ) {
            return void openWorkTarget(conversation, showThread);
          }
          const surface = selectThreadRightPanelState(panels.byThreadKey, thread).surfaces.find(
            (candidate) => candidate.kind === "terminal",
          );
          if (surface?.kind === "terminal") {
            revealThreadTerminal(thread, surface.activeTerminalId, {
              sheetLayout: readRightPanelSheetLayout(threadPopoutWindow(thread) ?? window),
            });
            return void showThread(thread);
          }
          // As the conversation's own terminal button opens its drawer, then keeps focus there.
          useTerminalUiStateStore.getState().setTerminalOpen(thread, true);
          const { activeTerminalId } = selectThreadTerminalUiState(
            useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
            thread,
          );
          if (activeTerminalId) focusTerminalOnNavigation(thread, activeTerminalId);
          return void openWorkTarget(conversation, showThread);
        }
      }
      return showConversation(thread);
    },
  );
}
