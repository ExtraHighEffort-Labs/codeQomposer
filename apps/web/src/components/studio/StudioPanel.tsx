import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { panelToolOf } from "@t3tools/client-runtime/state/panel-navigation";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ProjectRole,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { trackRequiredChunkLoad } from "~/lib/chunkReloadGuard";
import { lazyPanel } from "~/lib/lazyPanel";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadVisibleTurnItems,
  useServerConfigs,
  useThreadCheckpointSummaries,
  useThreadWorkspace,
} from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useFeatures } from "~/state/features";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { isElectron } from "~/env";
import { loadPullRequestDetailPanel } from "../chat/rightPanelSurfacePreload";
import { WorkspaceToolDrafts } from "../chat/WorkspaceToolDrafts";
import { DesignStudioProvider } from "../design/DesignStudioProvider";
import { useDesignStudio } from "../design/useDesignStudio";
import { PANEL_TOOL_LABELS } from "../panelToolLabels";
import { getConfiguredPreviewUrls } from "../preview/previewEmptyStateLogic";
import { PreviewVersionsContext, PreviewVersionsProvider } from "../preview/PreviewVersions";
import { PreviewVersionSurface } from "../preview/PreviewVersionSurface";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailGhost } from "../pullRequest/PullRequestGhosts";
import { useRoleModel } from "../roles/useRoleModel";
import { RightPanelSheet } from "../RightPanelSheet";
import { UnifiedPanelContext } from "../UnifiedPanelContext";
import { useStudioCompare } from "./StudioCards";
import { StudioPanelBar } from "./StudioPanelBar";
import type { StudioPaneSurface } from "./studioPaneSurfaces";
import type { OpenStudioThread, StudioCompose } from "./StudioReferences";

const DesignPanel = lazyPanel(async () => ({
  default: (await import("../design/DesignPanel")).DesignPanel,
}));
const PreviewPanel = lazyPanel(async () => ({
  default: (await import("../preview/PreviewPanel")).PreviewPanel,
}));
const DiffPanel = lazyPanel(() => import("../DiffPanel"));
const FilePreviewPanel = lazyPanel(() => import("../files/FilePreviewPanel"));
const KnowledgePanel = lazyPanel(async () => ({
  default: (await import("../knowledge/KnowledgePanel")).KnowledgePanel,
}));
const PullRequestDetailPanel = lazy(() => trackRequiredChunkLoad(loadPullRequestDetailPanel));

/** The button that opened it can be under it now. */
const focusOnOpen = (node: HTMLElement | null) => node?.focus({ preventScroll: true });

interface StudioPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: StudioPaneSurface;
  /** The role this chat belongs to, unless it is an ordinary chat of the project. */
  readonly role: ProjectRole | undefined;
  /** It covers the Team chat, on a window too narrow for both. */
  readonly covers: boolean;
  /** Opens other work from here, while the whole screen is covered. */
  readonly browse: ReactNode;
  readonly compose: StudioCompose;
  readonly onOpenThread: OpenStudioThread;
  readonly onClose: () => void;
}

/**
 * A chat's own panel, beside the Team chat. It reads and changes the same tabs the chat shows.
 * Requests to the agent go to the Team chat's composer, unsent.
 */
export function StudioPanel(props: StudioPanelProps) {
  return <Panel key={scopedThreadKey(props.threadRef)} {...props} />;
}

function Panel({
  threadRef,
  projectId,
  surface,
  role,
  covers,
  browse,
  compose,
  onOpenThread,
  onClose,
}: StudioPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  // The chat's own panel turns into a sheet at the same width.
  const sheet = useRightPanelSheetLayout();
  const { environmentId, threadId } = threadRef;
  const [compareHost, setCompareHost] = useState<HTMLElement | null>(null);
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const features = useFeatures(environmentId);
  const config = useServerConfigs().get(environmentId);
  const phase = useEnvironment(environmentId)?.connection.phase;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const model = useRoleModel(environmentId, projectId, shell?.modelSelection ?? null);
  const waiting = shell !== null && resolveThreadRequest(shell) !== null;
  const { studio } = useDesignStudio({
    offered: config?.environment.capabilities.designMode === true,
    enabled: features.design,
    threadRef,
    started: true,
    main: false,
    canOperate,
    draftTarget: threadRef,
    stored: shell?.design,
    runs: projection?.runs,
    activeRunId: projection
      ? (deriveThreadStructureRuntime(projection)?.activeRunId ?? null)
      : null,
    provider: model.entry ?? null,
    providers: model.entries,
    storedInstanceId: shell?.modelSelection.instanceId ?? null,
    severalModels: false,
    offline: phase !== undefined && phase !== "connected",
    hasGit: true,
    editingQueued: false,
    tabOpen: surface.kind === "design",
    sheet: covers,
  });
  const ask = (text: string) => compose({ ...(role && { role }), text });
  const chat: ComponentProps<typeof DesignStudioProvider>["chat"] = {
    maximized: false,
    waiting,
    needsChat: null,
    ask: (text) => {
      ask(text);
      return true;
    },
    returnToChat: onClose,
    buildBlock: waiting ? gt`Answer the agent's request in the chat first.` : null,
    // A Team message carries no design and puts a Design role back in Design, where nothing builds.
    buildHereBlock: gt`No teammate can be sent this design. Choose Open chat to build it there.`,
    startCode: async () => onOpenThread(threadId),
    review: () => onOpenThread(threadId, "diff"),
  };
  const tool = panelToolOf(surface.kind);
  const title =
    surface.kind === "pull-request"
      ? gt`Pull request #${{ number: surface.number }}`
      : messages(PANEL_TOOL_LABELS[tool ?? "preview"]);
  const name = role?.name ?? shell?.title ?? "";
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof Element) ||
      // A sheet closes on Escape by itself.
      event.target.closest(
        "input, textarea, [contenteditable=true], [role=dialog], [role=menu], dialog",
      )
    )
      return;
    event.stopPropagation();
    onClose();
  };
  const panel = (
    <aside
      data-studio-beside=""
      aria-label={title}
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={closeOnEscape}
    >
      <StudioPanelBar
        threadRef={threadRef}
        projectId={projectId}
        surface={surface}
        name={name}
        designAvailable={studio?.available === true}
        canPreview={canPreview}
        browse={sheet ? browse : null}
        onOpenChat={() => onOpenThread(threadId)}
        onClose={onClose}
      />
      <div data-studio-beside-page="" role="tabpanel" aria-label={title} ref={setCompareHost}>
        <UnifiedPanelContext value>
          <DesignStudioProvider studio={studio} chat={chat}>
            <PreviewVersionsProvider
              threadRef={threadRef}
              panelSheet={false}
              canOperate={canPreview}
              projectName={project?.title ?? gt`Project`}
              threadTitle={name}
              agentLabel={null}
              // Notes carry pictures, which a Team message cannot. The chat's own tab takes them.
              onFeedback={null}
              onSubmitFeedback={null}
              compareHost={compareHost}
            >
              <PendingCompare threadRef={threadRef} />
              <WorkspaceToolDrafts>
                <Surface
                  threadRef={threadRef}
                  projectId={projectId}
                  surface={surface}
                  previewUrls={getConfiguredPreviewUrls(project?.scripts)}
                  onOpenChat={() => onOpenThread(threadId)}
                  onClose={onClose}
                />
              </WorkspaceToolDrafts>
            </PreviewVersionsProvider>
          </DesignStudioProvider>
        </UnifiedPanelContext>
      </div>
    </aside>
  );
  return sheet ? (
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      {panel}
    </RightPanelSheet>
  ) : (
    panel
  );
}

/**
 * Starts the comparison a card asked for, which only this chat's versions can show. Opening
 * anything else from the Team chat ends one, since it would cover that.
 */
function PendingCompare({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const threadKey = scopedThreadKey(threadRef);
  const request = useStudioCompare((state) =>
    state.request?.threadKey === threadKey ? state.request : null,
  );
  const { compareDesign: compare, endCompare } = use(PreviewVersionsContext) ?? {};
  const opened = useRightPanelStore((state) => state.userActionRevisionByThreadKey[threadKey] ?? 0);
  const handled = useRef(opened);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a request made in the Team chat, outside this chat's provider, once
  useEffect(() => {
    if (request && compare) {
      // Asking for it also opened its page.
      handled.current = opened;
      useStudioCompare.setState({ request: null });
      compare(request.snapshotId, request.page ?? undefined);
    } else if (handled.current !== opened) {
      handled.current = opened;
      endCompare?.();
    }
  }, [request, compare, endCompare, opened]);
  return null;
}

function Surface({
  threadRef,
  projectId,
  surface,
  previewUrls,
  onOpenChat,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: StudioPaneSurface;
  readonly previewUrls: ReturnType<typeof getConfiguredPreviewUrls>;
  readonly onOpenChat: () => void;
  readonly onClose: () => void;
}) {
  switch (surface.kind) {
    case "design":
      return <DesignPanel visible />;
    case "snapshot":
      return (
        <PreviewVersionSurface threadRef={threadRef} visible surface={surface} onClose={onClose} />
      );
    case "preview":
      return (
        <PreviewVersionSurface threadRef={threadRef} visible surface={surface} onClose={onClose}>
          {(covered) => (
            <PreviewPanel
              mode="embedded"
              threadRef={threadRef}
              tabId={surface.resourceId}
              configuredUrls={previewUrls}
              visible={!covered}
            />
          )}
        </PreviewVersionSurface>
      );
    case "pull-request":
      return <PullRequest threadRef={threadRef} projectId={projectId} surface={surface} />;
    case "knowledge":
      return <KnowledgePanel threadRef={threadRef} projectId={projectId} />;
    case "diff":
      return <Diff threadRef={threadRef} onOpenChat={onOpenChat} onClose={onClose} />;
    case "files":
    case "file":
      return <FilesPage threadRef={threadRef} projectId={projectId} surface={surface} />;
  }
}

/** Changes whenever the chat's agent may have changed its files, so they are read again. */
function useWorkspaceRevision(threadRef: ScopedThreadRef) {
  return deriveWorkspaceMutationId(
    useQuietThreadVisibleTurnItems(threadRef),
    useThreadCheckpointSummaries(threadRef).at(-1)?.completedAt ?? null,
  );
}

function Diff({
  threadRef,
  onOpenChat,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenChat: () => void;
  readonly onClose: () => void;
}) {
  return (
    <DiffPanel
      threadRef={threadRef}
      composerDraftTarget={threadRef}
      workspaceMutationId={useWorkspaceRevision(threadRef)}
      onChat={onOpenChat}
      onClose={onClose}
      visible
    />
  );
}

function FilesPage({
  threadRef,
  projectId,
  surface,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: Extract<StudioPaneSurface, { kind: "files" | "file" }>;
}) {
  const { environmentId } = threadRef;
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const config = useServerConfigs().get(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const revision = useWorkspaceRevision(threadRef);
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const cwd = workspace?.worktreePath ?? project?.workspaceRoot;
  if (!project || !cwd) return null;
  const file = surface.kind === "file" ? surface : null;
  return (
    <FilePreviewPanel
      key={file?.attachment?.id ?? cwd}
      environmentId={environmentId}
      cwd={cwd}
      projectName={project.title}
      projectId={projectId}
      threadRef={threadRef}
      composerDraftTarget={threadRef}
      keybindings={keybindings}
      availableEditors={config?.availableEditors ?? []}
      openInShortcutEnabled
      relativePath={file?.relativePath ?? null}
      {...(file?.attachment ? { attachment: file.attachment } : {})}
      reveal={file ?? undefined}
      onOpenFile={(path, tabMode) =>
        useRightPanelStore.getState().openFile(threadRef, path, undefined, tabMode)
      }
      onNavigateFolder={(path, folderTrail, keepSource) =>
        useRightPanelStore
          .getState()
          .navigateFolder(threadRef, surface.id, path, folderTrail, keepSource)
      }
      folderTrail={surface.folderTrail}
      onPendingChange={(path, pending) =>
        setSaving((current) => {
          if (current.has(path) === pending) return current;
          const next = new Set(current);
          if (pending) next.add(path);
          else next.delete(path);
          return next;
        })
      }
      selectedFilePending={file !== null && saving.has(file.relativePath)}
      workspaceMutationId={revision}
    />
  );
}

function PullRequest({
  threadRef,
  projectId,
  surface,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: Extract<StudioPaneSurface, { kind: "pull-request" }>;
}) {
  const shell = useQuietThreadShell(threadRef);
  const environmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? threadRef.environmentId;
  return (
    <Suspense fallback={<PullRequestDetailGhost />}>
      <PullRequestDetailPanel
        key={surface.id}
        environmentId={environmentId}
        threadRef={threadRef}
        shortcutsEnabled
        getShortcutContext={() => ({
          terminalFocus: false,
          terminalOpen: false,
          previewFocus: false,
          previewOpen: false,
          isWeb: !isElectron,
          isDesktop: isElectron,
        })}
        reference={{
          projectId: surface.projectId as ProjectId,
          ...(surface.host ? { host: surface.host } : {}),
          repository: surface.repository,
          number: surface.number,
        }}
        initialTab={surface.detailTab ?? "summary"}
        revealUrl={surface.revealUrl}
        onRevealSettled={(url) =>
          useRightPanelStore.getState().settlePullRequestReveal(threadRef, surface.id, url)
        }
        onTabChange={(tab) =>
          useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab)
        }
        onSelectPullRequest={(reference) =>
          useRightPanelStore.getState().openPullRequest(threadRef, {
            ...(surface.environmentId === undefined
              ? {}
              : { environmentId: surface.environmentId }),
            projectId: reference.projectId,
            repository: reference.repository,
            number: reference.number,
            ...(reference.host ? { host: reference.host } : {}),
          })
        }
        context={pullRequestPanelContext({ ...shell, projectId }, surface)}
        composerDraftTarget={threadRef}
        onBack={undefined}
      />
    </Suspense>
  );
}
