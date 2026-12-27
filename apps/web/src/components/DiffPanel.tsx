import { T, useGT, useMessages } from "gt-react";
import { useAtomValue, RegistryContext } from "@effect/atom-react";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  ChevronRightIcon,
  ChevronDownIcon,
  FileSearch,
  LockKeyhole,
  CheckCircle2,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, memo, useContext } from "react";
import { WorkspaceDiffContext } from "./chat/workspaceDiffContext";
import { ChangesWorkspace, ChangesFileActions } from "./diffs/ChangesWorkspace";
import { ReturnToReply, WorkspaceMessages } from "./diffs/WorkspaceMessages";
import { ChangesComparison } from "./diffs/ChangesComparison";
import { FileMark, Numbers } from "./diffs/ChangesShared";
import { CHANGES_HEADER_HEIGHT, hunkRange } from "./diffs/changesViewer";
import { useChangesReview } from "./diffs/useChangesReview";
import { inlineReviewSuggestion } from "./diffs/ChangesWalkthrough";
import { filePatchTexts, reviewChecks } from "./diffs/changesReview.logic";
import { useCodeViewFileReveal } from "./diffs/useCodeViewFileReveal";
import { useCodeViewScrollRestore } from "./diffs/useCodeViewScrollRestore";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useOpenInPreferredEditor } from "../editorPreferences";
import { useFileContextMenuHandler } from "../fileContextMenu";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  openDiffFilePrimaryAction,
  resolveDiffPathForWorkspace,
  joinDiffFilePath,
} from "../diffFileActions";
import { toolCallDiffState } from "../lib/toolCallDiff";
import { useCheckpointDiff, useTurnItemDetail } from "~/state/queries";
import {
  branchChangesStatusRevision,
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { cn } from "~/lib/utils";
import {
  type DiffPanelSelection,
  resolveToolCallDiffTarget,
  selectThreadBranchBaseRef,
  selectThreadGitRepositoryPath,
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../diffPanelStore";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { ChatMarkdownAssetImage } from "./chat/ChatMarkdownMedia";
import { workspaceAssetResource } from "./files/filePreviewMode";
import { useHideTestFiles } from "./diffs/useHideTestFiles";
import { useRenderedAppearance } from "../hooks/useTheme";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  buildFileDiffEntries,
  getDiffLineStat,
  getRenderablePatch,
  getRenderablePatchSections,
  useDiffThemeName,
  resolveFileDiffPath,
} from "../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import {
  areAllDiffFilesCollapsed,
  toggleAllDiffFiles,
  withNewFilesFolded,
} from "../lib/diffCollapse";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "../hooks/useLiveRefresh";
import {
  useProject,
  useThreadCheckpointSummaries,
  useQuietThreadShellSelector,
  useThreadWorkspace,
  useQuietThreadVisibleTurnItems,
  useQuietThreadProjection,
} from "../state/entities";
import { useClientSettings, updateClientSettings } from "../hooks/useSettings";
import { DiffPanelLoadingState } from "./DiffPanelShell";
import { useDiffWorkerPool, useDiffWorkerPoolReady } from "./DiffWorkerPoolProvider";
import { AnnotatableCodeView, type AnnotatableCodeViewHandle } from "./diffs/AnnotatableCodeView";
import { getDiffHeaderClickAction } from "./diffs/diffHeaderClick";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { reviewEnvironment } from "../state/review";
import { filesystemEnvironment } from "../state/filesystem";
import { vcsEnvironment } from "../state/vcs";
import { createGitDiffFileContentsLoader } from "../lib/diffFileContents";

import { observeIntersection } from "~/lib/observeIntersection";
import { useReviewFilePatches } from "./diffs/useReviewFilePatches";
import { DiffFileLoadingBoundary } from "./diffs/DiffFileLoadingBoundary";
import { DiffFileStatus } from "./diffs/DiffFileStatus";
import {
  isRelativePathInsideFolder,
  repositorySectionForPath,
  threadChangedRepositories,
  threadGitRepositories,
  turnDiffSections,
  type TurnDiffSection,
} from "@t3tools/client-runtime/state/thread-repositories";

type DiffThemeType = "light" | "dark";
const ALL_REPOSITORIES = "__all_repositories__";
const THREAD_FOLDER = "__thread_folder__";
const NO_GIT_REPOSITORIES: ReturnType<typeof threadChangedRepositories> = Object.freeze([]);
const NO_TURN_DIFF_SECTIONS: ReadonlyArray<TurnDiffSection> = [];
const EMPTY_COLLAPSED_DIFF_FILE_KEYS: ReadonlySet<string> = new Set();

// The diff view calls its header slots again for every file whenever the panel renders;
// memo keeps a file's header from rendering again while its own props are unchanged.
const DiffFileCollapseToggle = memo(function DiffFileCollapseToggle({
  filePath,
  fileKey,
  range,
  collapsed,
  needsLoad,
  onToggle,
  onLoadFile,
}: {
  filePath: string;
  fileKey: string;
  range: string | null;
  collapsed: boolean;
  needsLoad: boolean;
  onToggle: (fileKey: string) => void;
  onLoadFile: (filePath: string) => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost"
          className="-ms-0.5"
          aria-label={
            collapsed ? gt`Expand ${{ path: filePath }}` : gt`Collapse ${{ path: filePath }}`
          }
          aria-expanded={!collapsed}
          ref={(node) => {
            if (!node) return;
            // Preserve Pierre’s native expand control alongside the first hunk's coordinates.
            const host = node.closest("diffs-container");
            if (host instanceof HTMLElement) {
              if (range) host.style.setProperty("--cr-hunk-range", JSON.stringify(range));
              else host.style.removeProperty("--cr-hunk-range");
            }
            if (!needsLoad) return;
            return observeIntersection(
              node,
              (entry) => {
                if (entry.isIntersecting) onLoadFile(filePath);
              },
              { rootMargin: "600px" },
            );
          }}
          data-diff-file-key={fileKey}
          onClick={(event) => {
            event.stopPropagation();
            onToggle(fileKey);
          }}
        />
      }
      label={collapsed ? gt`Expand diff` : gt`Collapse diff`}
    >
      {collapsed ? (
        <ChevronRightIcon className="size-4 text-muted-foreground/80" />
      ) : (
        <ChevronDownIcon className="size-4 text-muted-foreground/80" />
      )}
    </SharedTooltipTrigger>
  );
});

function useRetainedScopedValue<T>(
  scopeKey: string | null,
  value: T | null,
  retain: boolean,
): T | null {
  const [retained, setRetained] = useState<{ readonly scopeKey: string; readonly value: T } | null>(
    null,
  );
  if (
    scopeKey !== null &&
    value !== null &&
    (retained?.scopeKey !== scopeKey || retained.value !== value)
  ) {
    setRetained({ scopeKey, value });
  } else if (
    retained !== null &&
    (scopeKey === null || (value === null && retained.scopeKey !== scopeKey))
  ) {
    setRetained(null);
  }
  if (value !== null) return value;
  return retain && scopeKey !== null && retained?.scopeKey === scopeKey ? retained.value : null;
}

interface DiffPanelProps {
  workspace?: boolean;
  footer?: ReactNode;
  onChat?: () => void;
  onClose?: () => void;
  /**
   * The thread whose checkout is diffed; null for a new thread, whose draft names it. The chat
   * passes its own thread: the route names the main window's, and a thread pop-out is off it.
   */
  threadRef: ScopedThreadRef | null;
  composerDraftTarget: ScopedThreadRef | DraftId;
  workspaceMutationId: string | null;
  visible: boolean;
}

export default function DiffPanel({
  workspace = false,
  footer,
  onChat,
  onClose,
  threadRef,
  composerDraftTarget,
  workspaceMutationId,
  visible,
}: DiffPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    timestampFormat: settings.timestampFormat,
    wordWrap: settings.wordWrap,
  }));
  const diffLayout = settings.diffLayout;
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? settings.wordWrap;
  const diffIgnoreWhitespace =
    useDiffPanelSessionStore((state) => state.ignoreWhitespace) ?? settings.diffIgnoreWhitespace;
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const activeThreadId = threadRef?.threadId ?? null;
  const serverThreadWorkspace = useThreadWorkspace(threadRef);
  const serverThreadTitle = useQuietThreadShellSelector(threadRef, (shell) => shell?.title);
  const serverThreadBranch = useQuietThreadShellSelector(threadRef, (shell) => shell?.branch);
  const latestRunId = useQuietThreadShellSelector(threadRef, (shell) => shell?.latestRun?.runId);
  // A new thread has no server thread yet; its draft names the checkout to diff.
  const draftThread = useComposerDraftStore((store) =>
    threadRef === null && typeof composerDraftTarget === "string"
      ? store.getDraftSession(composerDraftTarget)
      : null,
  );
  const activeThread =
    threadRef !== null && serverThreadWorkspace !== null
      ? {
          environmentId: threadRef.environmentId,
          projectId: serverThreadWorkspace.projectId,
          worktreePath: serverThreadWorkspace.worktreePath,
        }
      : draftThread;
  const panelThreadRef =
    threadRef ??
    (draftThread ? scopeThreadRef(draftThread.environmentId, draftThread.threadId) : null);
  const fileAccess = useFilesystemReadAccess(activeThread?.environmentId ?? null, messages);
  const { canReadFiles } = fileAccess;
  const activeProjectId = activeThread?.projectId ?? null;
  const activeProject = useProject(
    activeThread && activeProjectId
      ? {
          environmentId: activeThread.environmentId,
          projectId: activeProjectId,
        }
      : null,
  );
  const activeCwd = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const availableEditors = useAtomValue(
    serverEnvironment.configValueAtom(activeThread?.environmentId ?? null),
    (config) => config?.availableEditors,
  );
  const onFileContextMenu = useFileContextMenuHandler(activeThread?.environmentId ?? null);
  const openInPreferredEditor = useOpenInPreferredEditor(
    activeThread?.environmentId ?? null,
    availableEditors ?? [],
  );
  const getDiffFileContents = useAtomCommand(reviewEnvironment.diffFileContents);
  const atomRegistry = useContext(RegistryContext);
  const gitStatusScopeKey =
    activeThread !== null && activeThread !== undefined && activeCwd != null
      ? JSON.stringify([activeThread.environmentId, activeCwd])
      : null;
  const gitStatusQuery = useEnvironmentQuery(
    visible && activeThread !== null && activeThread !== undefined && activeCwd != null
      ? vcsEnvironment.status({
          environmentId: activeThread.environmentId,
          input: { cwd: activeCwd },
        })
      : null,
  );
  // The branch name is part of the review's scope, so a status still loading must not blank it.
  const gitStatusData = useRetainedScopedValue(gitStatusScopeKey, gitStatusQuery.data, true);
  const activeRepositoryRoot =
    gitStatusData?.workingTree.rootPath ??
    (activeThread?.worktreePath ? undefined : activeProject?.repositoryIdentity?.rootPath);
  const storedDiffSelection = useDiffPanelStore((state) =>
    selectThreadDiffPanelSelection(state, panelThreadRef),
  );
  const threadFolderIsRepo = gitStatusData?.isRepo ?? true;
  // The checkout the Git scopes read: the thread's folder, or a repository the thread changed.
  // A plain folder has no history of its own, so it starts on the latest one changed.
  const repositoryStructure = useQuietThreadProjection(
    visible || storedDiffSelection.kind === "tool-call" ? threadRef : null,
  );
  const tracksFolders = (activeProject?.trackedFolders?.length ?? 0) > 0;
  const threadWorktreePath = activeThread?.worktreePath ?? null;
  // Unchanged repositories are listed too: work done outside a turn only shows in these scopes.
  const taskFolderScopeKey =
    tracksFolders && activeThread != null && threadWorktreePath !== null
      ? JSON.stringify([activeThread.environmentId, threadWorktreePath])
      : null;
  const taskFolderQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: activeThread.environmentId,
          input: { worktreePath: threadWorktreePath },
        })
      : null,
  );
  const taskFolderData = useRetainedScopedValue(taskFolderScopeKey, taskFolderQuery.data, !visible);
  const projectFoldersScopeKey =
    tracksFolders && activeThread != null && threadWorktreePath === null
      ? JSON.stringify([activeThread.environmentId, activeThread.projectId])
      : null;
  const projectFoldersQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath === null
      ? filesystemEnvironment.listFolders({
          environmentId: activeThread.environmentId,
          input: { projectId: activeThread.projectId },
        })
      : null,
  );
  const projectFoldersData = useRetainedScopedValue(
    projectFoldersScopeKey,
    projectFoldersQuery.data,
    !visible,
  );
  const retainedRepositoryStructure = useRetainedScopedValue(
    threadRef ? JSON.stringify([threadRef.environmentId, threadRef.threadId]) : null,
    repositoryStructure,
    !visible,
  );
  const gitRepositories = threadGitRepositories({
    changed:
      retainedRepositoryStructure === null
        ? NO_GIT_REPOSITORIES
        : threadChangedRepositories(retainedRepositoryStructure.projection),
    taskFolder: taskFolderData?.taskFolder ?? null,
    folders: projectFoldersData?.folders ?? null,
    threadCwd: activeCwd ?? null,
  });
  const gitRepositoryPath = useDiffPanelStore((state) =>
    selectThreadGitRepositoryPath(state, panelThreadRef),
  );
  const savedGitRepository = gitRepositories.find(
    (repository) => repository.repositoryPath === gitRepositoryPath,
  );
  // Until the listing names the saved repository, reading the thread folder would show its history.
  const gitRepositoryResolving =
    gitRepositoryPath !== null &&
    savedGitRepository === undefined &&
    (taskFolderQuery.isPending || projectFoldersQuery.isPending);
  const gitRepository =
    savedGitRepository ?? (threadFolderIsRepo ? null : (gitRepositories[0] ?? null));
  const gitCwd = gitRepositoryResolving ? undefined : (gitRepository?.cwd ?? activeCwd);
  const isGitRepo = threadFolderIsRepo || gitRepository !== null;
  const turnDiffSummaries = useThreadCheckpointSummaries(threadRef);
  const orderedTurnDiffSummaries = turnDiffSummaries.toSorted((left, right) => {
    if (left.checkpointTurnCount !== right.checkpointTurnCount) {
      return right.checkpointTurnCount - left.checkpointTurnCount;
    }
    return right.completedAt.localeCompare(left.completedAt);
  });
  const latestTurn = orderedTurnDiffSummaries[0];
  const hasRepositoryChanges = turnDiffSummaries.some(
    (summary) => summary.repositories !== undefined,
  );
  // A plain folder holding tracked repositories has no branch or working tree of its own; every
  // way into the panel lands on its latest turn.
  const turnDiffsOnly = !isGitRepo && hasRepositoryChanges;
  const rememberedBaseRef = useDiffPanelStore((state) =>
    selectThreadBranchBaseRef(state, panelThreadRef),
  );
  const diffSelection: Exclude<DiffPanelSelection, { kind: "latest-turn" }> =
    latestTurn !== undefined &&
    (storedDiffSelection.kind === "latest-turn" ||
      (turnDiffsOnly &&
        storedDiffSelection.kind !== "turn" &&
        storedDiffSelection.kind !== "tool-call"))
      ? { kind: "turn", turnId: latestTurn.runId, filePath: null, revealRequestId: 0 }
      : storedDiffSelection.kind === "latest-turn"
        ? { kind: "branch", baseRef: rememberedBaseRef }
        : storedDiffSelection;
  const toolCallSelection = diffSelection.kind === "tool-call" ? diffSelection : null;
  // Turn and git diffs name files from the repository root; a tool call's diff names them as
  // its provider recorded them, absolute or relative to the workspace.
  const diffPathRepositoryRoot = toolCallSelection ? undefined : activeRepositoryRoot;
  const isGitSelection =
    diffSelection.kind === "branch" ||
    diffSelection.kind === "unstaged" ||
    diffSelection.kind === "commit";
  const toolCallItems = useQuietThreadVisibleTurnItems(
    visible || toolCallSelection ? threadRef : null,
  );
  const toolCallTarget =
    toolCallSelection && threadRef
      ? {
          ...resolveToolCallDiffTarget(toolCallSelection, toolCallItems),
          environmentId: threadRef.environmentId,
        }
      : null;
  const toolCallScopeKey = toolCallTarget
    ? JSON.stringify([
        toolCallTarget.environmentId,
        toolCallTarget.threadId,
        toolCallTarget.itemId,
        toolCallTarget.revision,
      ])
    : null;
  const toolCallDetail = useTurnItemDetail(visible ? toolCallTarget : null);
  const toolCallItem = useRetainedScopedValue(
    toolCallScopeKey,
    toolCallDetail.data?.item ?? null,
    toolCallDetail.error === null,
  );

  // A side chat's or subagent's tool call lives on its own thread, whose runs the parent lacks.
  const toolCallThread = useQuietThreadProjection(
    toolCallSelection && threadRef && toolCallSelection.threadId !== threadRef.threadId
      ? scopeThreadRef(threadRef.environmentId, toolCallSelection.threadId)
      : null,
  );
  const runRolledBack = (
    thread: EnvironmentThreadStructure | null,
    runId: RunId | null | undefined,
  ) =>
    thread?.projection.runs.some((run) => run.id === runId && run.status === "rolled_back") ??
    false;
  const toolCallRolledBack =
    toolCallSelection !== null &&
    (runRolledBack(toolCallThread ?? repositoryStructure, toolCallItem?.runId) ||
      (repositoryStructure?.projection.subagents.some(
        (subagent) =>
          subagent.childThreadId === toolCallSelection.threadId &&
          runRolledBack(repositoryStructure, subagent.runId),
      ) ??
        false));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rewrites the persisted diff store selection when a rewind discards the selected tool call
  useEffect(() => {
    if (!threadRef || !toolCallRolledBack) return;
    useDiffPanelStore.getState().selectGitScope(threadRef, "branch");
  }, [toolCallRolledBack, threadRef]);

  const selectedRunId = diffSelection.kind === "turn" ? diffSelection.turnId : null;
  const selectedGitScope =
    diffSelection.kind === "unstaged" || diffSelection.kind === "commit"
      ? diffSelection.kind
      : "branch";
  const selectedCommitSha = diffSelection.kind === "commit" ? diffSelection.sha : null;
  const selectedBaseRef =
    diffSelection.kind === "branch" || diffSelection.kind === "commit"
      ? diffSelection.baseRef
      : null;
  const selectedFilePath = diffSelection.kind === "turn" ? (diffSelection.filePath ?? null) : null;
  const selectedFileRevealRequestId =
    diffSelection.kind === "turn" ? diffSelection.revealRequestId : 0;
  const selectedTurn =
    selectedRunId === null
      ? undefined
      : orderedTurnDiffSummaries.find((summary) => summary.runId === selectedRunId);
  // A plain folder has no checkpoint of its own; its turns show the repositories they changed.
  const hasTurnDiff =
    selectedTurn?.status === "ready" ||
    (selectedTurn?.status === "missing" &&
      (selectedTurn.repositories !== undefined || (!threadFolderIsRepo && hasRepositoryChanges)));
  const staleTurn = selectedRunId !== null && !hasTurnDiff;
  const selectedCheckpointTurnCount = selectedTurn?.checkpointTurnCount;
  const reviewSectionId = toolCallSelection
    ? `tool-call:${toolCallSelection.threadId}:${toolCallSelection.itemId}`
    : selectedRunId !== null
      ? `turn:${selectedRunId}`
      : selectedCommitSha !== null
        ? `commit:${selectedCommitSha}`
        : selectedGitScope;
  // A commit's patch is fixed by its SHA. The branch picker only changes which commits are listed.
  const scopeKey = JSON.stringify([
    reviewSectionId,
    isGitSelection ? gitCwd : activeCwd,
    diffSelection.kind === "branch" ? selectedBaseRef : null,
    gitRepository === null && (diffSelection.kind === "branch" || diffSelection.kind === "unstaged")
      ? (gitStatusData?.refName ?? (threadRef === null ? draftThread?.branch : serverThreadBranch))
      : null,
  ]);
  const collapseScopeKey = panelThreadRef
    ? JSON.stringify([panelThreadRef.environmentId, panelThreadRef.threadId, scopeKey])
    : null;
  const codeViewMountKey = collapseScopeKey ?? reviewSectionId;
  const selectedCheckpointRange =
    typeof selectedCheckpointTurnCount === "number"
      ? {
          fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
          toTurnCount: selectedCheckpointTurnCount,
        }
      : null;
  const checkpointDiffScopeKey =
    (isGitRepo || hasRepositoryChanges) &&
    selectedTurn !== undefined &&
    activeThread &&
    selectedCheckpointRange
      ? JSON.stringify([
          activeThread.environmentId,
          activeThreadId,
          selectedTurn.runId,
          selectedCheckpointRange.fromTurnCount,
          selectedCheckpointRange.toTurnCount,
          diffIgnoreWhitespace,
        ])
      : null;
  const activeCheckpointDiff = useCheckpointDiff(
    {
      environmentId: activeThread?.environmentId ?? null,
      threadId: activeThreadId,
      fromTurnCount: selectedCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: selectedCheckpointRange?.toTurnCount ?? null,
      ignoreWhitespace: diffIgnoreWhitespace,
      cacheScope: selectedTurn ? `turn:${selectedTurn.runId}` : null,
    },
    { enabled: visible && (isGitRepo || hasRepositoryChanges) && hasTurnDiff },
  );
  const checkpointDiffData = useRetainedScopedValue(
    checkpointDiffScopeKey,
    activeCheckpointDiff.data,
    activeCheckpointDiff.error === null,
  );
  const branchDiffPreviewScopeKey =
    canReadFiles && isGitSelection && activeThread && gitCwd
      ? JSON.stringify([
          activeThread.environmentId,
          panelThreadRef?.threadId ?? null,
          gitCwd,
          selectedBaseRef,
          selectedCommitSha,
          selectedGitScope,
          diffIgnoreWhitespace,
        ])
      : null;
  const branchDiffPreviewInput =
    visible && canReadFiles && isGitSelection && activeThread && gitCwd
      ? {
          cwd: gitCwd,
          ...(selectedBaseRef ? { baseRef: selectedBaseRef } : {}),
          ...(selectedCommitSha !== null ? { commitSha: selectedCommitSha } : {}),
          ignoreWhitespace: diffIgnoreWhitespace,
          metadataOnly: true,
          ...(selectedCommitSha === null
            ? {
                sourceKind:
                  selectedGitScope === "unstaged"
                    ? ("working-tree" as const)
                    : ("branch-range" as const),
              }
            : {}),
        }
      : undefined;
  const canRefreshGitDiff = isGitRepo && isGitSelection && activeThread != null && gitCwd != null;
  // The repository the preview reads; the same query as the thread folder's when they match.
  const gitCwdStatusQuery = useEnvironmentQuery(
    branchDiffPreviewInput && selectedCommitSha === null && activeThread && gitCwd
      ? vcsEnvironment.status({
          environmentId: activeThread.environmentId,
          input: { cwd: gitCwd },
        })
      : null,
  );
  const statusRevision =
    selectedGitScope === "unstaged"
      ? workingTreeStatusRevision(gitCwdStatusQuery.data)
      : branchChangesStatusRevision(gitCwdStatusQuery.data);
  // Read under the workspace mutation id so mutations made while hidden still refetch on show.
  const branchDiffPreviewAtom =
    branchDiffPreviewInput && activeThread
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: activeThread.environmentId,
            input: branchDiffPreviewInput,
          }),
          canRefreshGitDiff ? workspaceMutationId : undefined,
          statusRevision === undefined ? {} : { detail: statusRevision },
        )
      : null;
  const branchDiffPreview = useEnvironmentQuery(branchDiffPreviewAtom, messages);
  // Keep the last loaded preview for this scope while hidden so AnnotatableCodeView stays mounted.
  const preview = useRetainedScopedValue(
    branchDiffPreviewScopeKey,
    branchDiffPreview.data,
    branchDiffPreview.error === null,
  );
  const previewDataUpdatedAt =
    useRetainedScopedValue(
      branchDiffPreviewScopeKey,
      branchDiffPreview.data !== null ? branchDiffPreview.dataUpdatedAt : null,
      branchDiffPreview.error === null,
    ) ?? 0;
  const workerPoolReady = useDiffWorkerPoolReady(useDiffWorkerPool());
  const branchDiffPreviewIsPending = useEnvironmentQueryRefresh(branchDiffPreviewAtom).isPending;
  const branchCommitsQuery = useEnvironmentQuery(
    visible &&
      (scopePickerOpen || selectedCommitSha !== null) &&
      isGitRepo &&
      canReadFiles &&
      activeThread &&
      gitCwd
      ? reviewEnvironment.branchCommits({
          environmentId: activeThread.environmentId,
          input: {
            cwd: gitCwd,
            ...(rememberedBaseRef ? { baseRef: rememberedBaseRef } : {}),
          },
        })
      : null,
    messages,
  );
  const activeThreadRefreshKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}`
    : null;

  const selectedGitSource = preview?.sources.find(
    (source) =>
      source.kind ===
      (selectedGitScope === "unstaged"
        ? "working-tree"
        : selectedGitScope === "commit"
          ? "commit"
          : "branch-range"),
  );
  const comparisonHeadRef =
    selectedGitSource?.headRef ??
    (gitRepository === null ? gitStatusData?.refName : null) ??
    "HEAD";
  const comparisonBaseRef =
    selectedGitSource?.baseRef ??
    selectedBaseRef ??
    gt({ context: "compare against the default base ref" })`Automatic`;
  const selectedCommitSubject =
    selectedCommitSha !== null && selectedGitSource?.headRef === selectedCommitSha
      ? selectedGitSource.commitSubject
      : undefined;
  const selectedGitScopeLabel =
    selectedCommitSha !== null
      ? (selectedCommitSubject ?? gt`Commit ${{ sha: selectedCommitSha.slice(0, 7) }}`)
      : selectedGitScope === "unstaged"
        ? gt`Uncommitted`
        : gt`Changes`;
  const selectedTurnLabel = gt`Turn ${{ count: selectedCheckpointTurnCount ?? "?" }}`;
  const selectedScopeLabel = toolCallSelection
    ? gt`Tool call`
    : selectedRunId === null
      ? selectedCommitSha !== null
        ? (selectedCommitSubject ?? gt({ context: "a git commit" })`Commit`)
        : selectedGitScopeLabel
      : !selectedTurn
        ? gt`Unavailable reply`
        : selectedTurn.runId === latestTurn?.runId
          ? gt`Latest turn`
          : selectedTurnLabel;
  const repositoryTitle =
    isGitSelection && gitRepository !== null ? gitRepository.name + " · " : "";
  const reviewSectionTitle = toolCallSelection
    ? gt`Tool call`
    : selectedTurn
      ? selectedTurnLabel
      : repositoryTitle + selectedGitScopeLabel;
  // The project's remote is the thread folder's; another repository's commits are not on it.
  const commitLinkIdentity =
    gitRepository === null && !gitRepositoryResolving ? activeProject?.repositoryIdentity : null;
  const refreshPreviewQuery = branchDiffPreview.refresh;
  const refreshPreviewFromUserAction = () => {
    if (activeThread && branchDiffPreviewInput) {
      reviewEnvironment.markDiffPreviewUserRefresh(atomRegistry, {
        environmentId: activeThread.environmentId,
        input: branchDiffPreviewInput,
      });
    }
    refreshPreviewQuery();
  };
  const refreshDiffFromUserAction = toolCallSelection
    ? toolCallDetail.refresh
    : hasTurnDiff
      ? activeCheckpointDiff.refresh
      : canRefreshGitDiff && canReadFiles
        ? refreshPreviewFromUserAction
        : undefined;

  const threadFolderName = activeProject?.title ?? gt`Project folder`;
  const gitDiff = selectedGitSource?.diff;

  const { preview: toolCallPreview, loading: loadingToolCall } = toolCallDiffState(
    { ...toolCallDetail, data: toolCallItem === null ? null : { item: toolCallItem } },
    activeCwd,
    messages,
  );
  const turnSections =
    selectedTurn && checkpointDiffData
      ? turnDiffSections(checkpointDiffData, threadFolderName)
      : NO_TURN_DIFF_SECTIONS;
  // Sections only matter when a repository changed; otherwise the turn has its one patch.
  const repositorySections = turnSections.some((section) => section.repositoryPath !== null)
    ? turnSections
    : NO_TURN_DIFF_SECTIONS;
  const repositoryFilter =
    diffSelection.kind === "turn" ? (diffSelection.repository ?? null) : null;
  const selectedSection =
    repositorySections.find((section) => section.key === repositoryFilter) ?? null;
  const shownSections = selectedSection ? [selectedSection] : repositorySections;
  const selectedPatch = staleTurn
    ? undefined
    : toolCallSelection
      ? toolCallPreview?.patch
      : selectedTurn
        ? shownSections.length > 0
          ? shownSections.map(({ diff }) => (diff.endsWith("\n") ? diff : diff + "\n")).join("")
          : checkpointDiffData?.diff
        : gitDiff;
  const isSelectedPatchTruncated =
    toolCallPreview?.truncated === true ||
    (isGitSelection && selectedGitSource?.truncated === true) ||
    (!toolCallSelection &&
      selectedTurn !== undefined &&
      (shownSections.length > 0
        ? shownSections.some(({ diff }) => diff.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER))
        : selectedPatch?.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER) === true));
  const selectedPatchQuery = toolCallSelection
    ? toolCallDetail
    : selectedRunId !== null
      ? activeCheckpointDiff
      : branchDiffPreview;
  const selectedPatchData = toolCallSelection
    ? toolCallItem
    : selectedTurn
      ? checkpointDiffData
      : preview;
  const isLoadingSelectedPatch = toolCallSelection
    ? loadingToolCall
    : (isGitSelection && gitRepositoryResolving) ||
      (selectedPatchQuery.isPending &&
        (selectedPatchData === null ||
          (isGitSelection &&
            preview?.incomplete === true &&
            selectedGitSource?.files?.length === 0)));
  const selectedPatchError = selectedPatchQuery.error;
  const selectedPatchLoadingLabel = toolCallSelection
    ? gt`Loading tool call diff...`
    : selectedTurn
      ? gt`Loading checkpoint diff...`
      : selectedGitScope === "unstaged"
        ? gt`Loading uncommitted changes...`
        : selectedGitScope === "commit"
          ? gt`Loading commit...`
          : gt`Loading changes...`;
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges =
    hasResolvedPatch &&
    selectedPatch.trim().length === 0 &&
    !preview?.incomplete &&
    (!selectedGitSource?.patchesDeferred || selectedGitSource.files?.length === 0);
  const lazySource =
    isGitSelection &&
    (selectedGitSource?.truncated || selectedGitSource?.patchesDeferred) &&
    selectedGitSource.files?.length
      ? selectedGitSource
      : null;
  const renderablePatch =
    shownSections.length > 0
      ? getRenderablePatchSections(
          shownSections,
          `diff-panel:${resolvedTheme}`,
          undefined,
          messages,
        )
      : getRenderablePatch(
          lazySource ? undefined : selectedPatch,
          `diff-panel:${resolvedTheme}`,
          {
            compactPartialHunkOffsets: isGitSelection,
            ...(toolCallSelection ? { ignoreWhitespace: diffIgnoreWhitespace } : {}),
          },
          messages,
        );
  const patchTexts =
    renderablePatch?.kind === "files" && !isSelectedPatchTruncated
      ? filePatchTexts(selectedPatch, renderablePatch.files)
      : undefined;
  const recordedToolCallFileCount =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? (toolCallItem.changes?.length ?? 0)
      : 0;
  const omittedToolCallFiles =
    renderablePatch?.kind === "files"
      ? Math.max(0, recordedToolCallFileCount - renderablePatch.files.length)
      : 0;
  const fileStats = new Map(lazySource?.files?.map((file) => [file.path, file]));
  const sourceLineStat =
    isGitSelection && selectedGitSource?.files
      ? selectedGitSource.files.reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        )
      : null;
  const currentLoadDiffFiles =
    isGitSelection && activeThread && preview && selectedGitSource && canReadFiles
      ? createGitDiffFileContentsLoader(getDiffFileContents, {
          environmentId: activeThread.environmentId,
          cwd: preview.cwd,
          sourceKind: selectedGitSource.kind,
          baseRef: selectedGitSource.baseRef,
          headRef: selectedGitSource.headRef,
          cacheKey: selectedGitSource.diffHash,
        })
      : undefined;
  const loadDiffFiles: FileDiffContentsLoader = useStableCallback(async (fileDiff) => {
    if (!currentLoadDiffFiles) {
      throw new Error(gt`Diff file contents are unavailable for this selection.`);
    }
    return currentLoadDiffFiles(fileDiff);
  });
  const canSelectBranchBase = canReadFiles && canRefreshGitDiff && selectedGitScope === "branch";
  const branchRefsCwd = preview?.cwd ?? gitCwd;
  const {
    isPending: areFilePatchesPending,
    fileStates,
    retry,
    requestFile,
    renderableFiles,
    remainingFileCount,
    loadNextFiles,
  } = useReviewFilePatches({
    enabled: visible,
    environmentId: activeThread?.environmentId,
    cwd: preview?.cwd,
    source: lazySource,
    baseRef:
      selectedCommitSha !== null ? selectedBaseRef : (lazySource?.baseRef ?? selectedBaseRef),
    ignoreWhitespace: diffIgnoreWhitespace,
    theme: resolvedTheme,
    previewInput: branchDiffPreviewInput,
    preview: renderablePatch,
    startsFolded: settings.diffFilesCollapsed,
  });
  const refreshBranchDiffPreview = refreshPreviewQuery;
  const diffRefreshKey = `diff:${activeThreadRefreshKey ?? ""}`;

  // The panel stays mounted while hidden, and edits made outside codeQomposer bump no mutation id, so
  // showing it revalidates the diff; that also stands in for focus events missed while hidden.
  // A git diff is too costly to repeat on a timer nobody asked for. A diff read within the floor,
  // such as a mutation's refetch while hidden, already counts as that revalidation.
  useLiveRefresh(
    branchDiffPreview.data !== null && !branchDiffPreview.isPending
      ? () => {
          // A read that began after this render, as a thread switch's, is that revalidation.
          if (branchDiffPreviewIsPending()) return false;
          if (Date.now() - branchDiffPreview.dataUpdatedAt < LIVE_REFRESH_MIN_INTERVAL_MS) {
            return false;
          }
          refreshBranchDiffPreview();
          return true;
        }
      : null,
    {
      enabled: visible && canReadFiles && canRefreshGitDiff,
      key: diffRefreshKey,
      intervalMs: null,
      refreshOnShow: true,
    },
  );

  const isRefreshingDiff = selectedPatchQuery.isPending || areFilePatchesPending;
  const repeatedStatPaths = new Set<string>();
  if (lazySource) {
    const seenPaths = new Set<string>();
    for (const file of renderableFiles) {
      const path = resolveFileDiffPath(file);
      if (seenPaths.has(path)) repeatedStatPaths.add(path);
      seenPaths.add(path);
    }
  }
  const pathOccurrences = new Map<string, number>();
  const renderableFileEntries = buildFileDiffEntries(renderableFiles).map((entry) => {
    if (!isGitSelection) return entry;
    const { fileDiff } = entry;
    // Metadata's change type can be missing or differ from the patch's; key each path's identity by path.
    const pathKey = JSON.stringify([fileDiff.prevName ?? fileDiff.name, fileDiff.name]);
    const occurrence = pathOccurrences.get(pathKey) ?? 0;
    pathOccurrences.set(pathKey, occurrence + 1);
    return { ...entry, fileKey: `${pathKey}:${occurrence}` };
  });
  const diffFileKeys = renderableFileEntries.map((file) => file.fileKey);
  const defaultCollapsedDiffFileKeys =
    !toolCallSelection && settings.diffFilesCollapsed
      ? new Set(diffFileKeys)
      : EMPTY_COLLAPSED_DIFF_FILE_KEYS;
  const storedCollapsedDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey ? state.collapsedFileKeysByScopeKey[collapseScopeKey] : undefined,
  );
  const knownDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey ? state.knownFileKeysByScopeKey[collapseScopeKey] : undefined,
  );
  const collapsedDiffFileKeys = withNewFilesFolded(
    storedCollapsedDiffFileKeys,
    knownDiffFileKeys,
    defaultCollapsedDiffFileKeys,
  );
  const updateCollapsedDiffFiles = (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => {
    if (!collapseScopeKey) return;
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(
        collapseScopeKey,
        diffFileKeys,
        defaultCollapsedDiffFileKeys,
        update,
      );
  };
  const diffLineStat = sourceLineStat ?? getDiffLineStat(renderableFiles);
  const codeViewReveal = useCodeViewFileReveal();
  const codeViewScroll = useCodeViewScrollRestore();
  const attachCodeView = useStableCallback((handle: AnnotatableCodeViewHandle | null) => {
    codeViewScroll.attach(handle);
    codeViewReveal.attach(handle);
  });
  const flushCodeView = useStableCallback(() => {
    codeViewScroll.flush();
    codeViewReveal.flush();
  });
  const setDiffFileCollapsed = useStableCallback((fileKey: string, collapsed: boolean) => {
    updateCollapsedDiffFiles((current) => {
      if (current.has(fileKey) === collapsed) return current;
      const next = new Set(current);
      if (collapsed) next.add(fileKey);
      else next.delete(fileKey);
      return next;
    });
  });

  const incomplete = Boolean(
    preview?.incomplete ||
    omittedToolCallFiles ||
    (isSelectedPatchTruncated && !lazySource) ||
    selectedPatchError,
  );
  const selectGitRepository = (value: string) => {
    const nextPath = value === THREAD_FOLDER ? null : value;
    if (nextPath === (gitRepository?.repositoryPath ?? null)) return;
    if (!panelThreadRef) return;
    const store = useDiffPanelStore.getState();
    store.selectGitRepository(panelThreadRef, nextPath);
    // A commit or base ref of the repository being left means nothing in the next one.
    if (selectedCommitSha === null && rememberedBaseRef === null) return;
    store.selectBranchBaseRef(panelThreadRef, null);
    if (selectedGitScope === "unstaged") store.selectGitScope(panelThreadRef, "unstaged");
  };
  const comparisonTitle =
    diffSelection.kind === "branch"
      ? repositoryTitle +
        gt({ context: "git branch" })`Branch` +
        " · " +
        comparisonBaseRef +
        " ← " +
        comparisonHeadRef
      : diffSelection.kind === "commit"
        ? diffSelection.sha.slice(0, 7) + " · " + reviewSectionTitle
        : reviewSectionTitle;
  const review = useChangesReview({
    workspace,
    target: composerDraftTarget,
    threadRef: panelThreadRef,
    selection: diffSelection,
    onGitScope: (key) =>
      selectGitRepository(
        gitRepositories.find(({ cwd }) => key.includes(JSON.stringify(cwd)))?.repositoryPath ??
          THREAD_FOLDER,
      ),
    sectionId: reviewSectionId,
    sectionTitle: comparisonTitle,
    scopeKey,
    files: renderableFileEntries,
    // The totals count a path's patches together; a path listed twice shows each patch's own.
    stats:
      repeatedStatPaths.size === 0
        ? fileStats
        : new Map([...fileStats].filter(([path]) => !repeatedStatPaths.has(path))),
    loadNextFiles: remainingFileCount > 0 ? loadNextFiles : null,
    fileStates,
    listRead:
      (isGitSelection ? previewDataUpdatedAt : selectedPatchQuery.dataUpdatedAt) || undefined,
    hideTests: hideTestFiles,
    onHideTests: setHideTestFiles,
    ignoreWhitespace: diffIgnoreWhitespace,
    onIgnoreWhitespace: (value) => useDiffPanelSessionStore.getState().setIgnoreWhitespace(value),
    wrap: wordWrap,
    onWrap: setWordWrapOverride,
    split: diffLayout === "split",
    onSplit: (value) => {
      void updateClientSettings({ diffLayout: value ? "split" : "stacked" });
    },
    collapse: setDiffFileCollapsed,
    reveal: (key, range) => {
      const entry = renderableFileEntries.find((f) => f.fileKey === key);
      if (!entry) return;
      codeViewScroll.discard();
      setDiffFileCollapsed(key, false);
      if (lazySource) requestFile(resolveFileDiffPath(entry.fileDiff));
      codeViewReveal.request(key, range);
    },
    onChat: () => onChat?.(),
    onClose: () => onClose?.(),
    visible,
    incomplete: !incomplete
      ? null
      : selectedPatchError
        ? "failed"
        : omittedToolCallFiles > 0
          ? { omitted: omittedToolCallFiles }
          : preview?.incomplete
            ? "untracked"
            : "cut",
    approval:
      isGitSelection && gitRepository !== null
        ? { repository: gitRepository.name }
        : diffSelection.kind === "branch" &&
            diffSelection.baseRef === null &&
            !gitRepositoryResolving
          ? "full"
          : "part",
    onReviewAll: () => {
      if (!panelThreadRef) return;
      const store = useDiffPanelStore.getState();
      store.selectGitRepository(panelThreadRef, null);
      store.selectBranchBaseRef(panelThreadRef, null);
    },
    resolved: selectedSection === null && (hasNoNetChanges || renderableFileEntries.length > 0),
    stale: Boolean(
      selectedPatchError ||
      selectedPatchQuery.isPending ||
      staleTurn ||
      (isSelectedPatchTruncated && !lazySource),
    ),
  });
  const continuous = review.showAll && !review.guide;
  const viewerKey = continuous
    ? codeViewMountKey
    : JSON.stringify([codeViewMountKey, review.active?.key]);
  codeViewScroll.update(
    viewerKey,
    !isRefreshingDiff && (continuous ? remainingFileCount === 0 : !review.active?.pending),
    continuous && remainingFileCount > 0 ? () => loadNextFiles("restore") : null,
    CHANGES_HEADER_HEIGHT,
  );
  const renderLoadingBoundary = () =>
    continuous && remainingFileCount > 0 ? (
      <DiffFileLoadingBoundary load={loadNextFiles} count={remainingFileCount} />
    ) : null;
  const checks = reviewChecks(
    toolCallItems,
    selectedTurn?.runId ?? toolCallItem?.runId ?? latestRunId ?? latestTurn?.runId,
  );
  const shownFileKeys = (review.guide ? review.reading : review.visible).map((f) => f.key);
  const codeViewFiles = review.reading.map((file) => ({
    fileDiff: file.diff,
    filePath: file.path,
    fileKey: file.key,
    fileVersion: file.version,
    collapsed: collapsedDiffFileKeys.has(file.key) || file.pending,
  }));
  const pendingFiles = review.reading.filter((f) => f.pending).map((f) => f.diff);
  const allDiffFilesCollapsed = areAllDiffFilesCollapsed(shownFileKeys, collapsedDiffFileKeys);
  const revealDiffFile = (path: string) => {
    const file = review.all.find((f) => f.path === path);
    if (!file) return false;
    review.jump(file.key);
    return true;
  };
  // A file another view asked to reveal (a chat diff link): retried as the diff loads until it
  // holds the file, then not again until a new request, so it does not undo what the user did since.
  const externalRevealRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals an externally requested file in the diff viewer, retrying as the diff DOM loads
  useEffect(() => {
    if (!selectedFilePath) {
      externalRevealRef.current = null;
      return;
    }
    const key = JSON.stringify([collapseScopeKey, selectedFilePath, selectedFileRevealRequestId]);
    if (externalRevealRef.current === key) return;
    if (revealDiffFile(selectedFilePath)) {
      externalRevealRef.current = key;
    }
  }, [collapseScopeKey, selectedFilePath, selectedFileRevealRequestId, revealDiffFile]);

  // A tracked repository's file is named from the thread's folder; on disk it belongs to the
  // repository's own folder, which may sit outside the thread's.
  const repositoryFileTarget = (filePath: string) => {
    // A Git scope of a repository lists paths from that repository's folder.
    if (isGitSelection && gitRepository !== null) {
      const folder = workspaceRelativeFilePath(gitRepository.cwd, activeCwd);
      // A leading `~` reads as the home folder and a POSIX backslash as a separator.
      const readable = folder !== null && !folder.startsWith("~") && !folder.includes("\\");
      const threadPath = !readable ? null : folder === "." ? filePath : `${folder}/${filePath}`;
      return {
        path: filePath,
        // A path the file action would refuse (a POSIX path like `a:/repo`) opens in the editor.
        threadPath:
          threadPath !== null &&
          resolveDiffPathForWorkspace({
            filePath: threadPath,
            workspaceRoot: activeCwd,
            repositoryRoot: undefined,
          }) !== null
            ? threadPath
            : null,
        cwd: gitRepository.cwd,
      };
    }
    const match = repositorySectionForPath(repositorySections, filePath);
    if (match === null) return null;
    return {
      path: match.path,
      threadPath: isRelativePathInsideFolder(match.section.relativePath) ? filePath : null,
      cwd: selectedTurn?.repositories?.find(
        (repository) => repository.repositoryPath === match.section.repositoryPath,
      )?.cwd,
    };
  };
  // Only uncommitted and branch changes end at the working tree, the one version that can be shown.
  const workingTreeImagePath = (filePath: string) => {
    if (
      !isGitSelection ||
      selectedCommitSha !== null ||
      !activeCwd ||
      !isWorkspaceImagePreviewPath(filePath)
    ) {
      return null;
    }
    if (gitRepository !== null) return joinDiffFilePath(gitRepository.cwd, filePath);
    const workspacePath = resolveDiffPathForWorkspace({
      filePath,
      workspaceRoot: activeCwd,
      repositoryRoot: activeRepositoryRoot,
    });
    return workspacePath === null ? null : joinDiffFilePath(activeCwd, workspacePath);
  };
  const imagePreviewPath = (fileDiff: FileDiffMetadata) => {
    const filePath = resolveFileDiffPath(fileDiff);
    return fileDiff.hunks.length === 0 &&
      fileDiff.type !== "deleted" &&
      workingTreeImagePath(filePath) !== null
      ? filePath
      : null;
  };
  const renderImagePreview = (filePath: string) => {
    const absolutePath = workingTreeImagePath(filePath);
    if (!panelThreadRef || !activeCwd || absolutePath === null) return null;
    const resource = workspaceAssetResource({
      kind: "workspace-file",
      threadRef: panelThreadRef,
      draft: threadRef === null,
      workspaceRoot: activeCwd,
      absolutePath,
    });
    return resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file" ? (
      <div className="flex justify-center p-3">
        <ChatMarkdownAssetImage
          environmentId={panelThreadRef.environmentId}
          resource={resource}
          alt={filePath}
          workspaceRoot={activeCwd}
          // A binary change keeps the same diff metadata, and a draft has no mutation id: follow
          // each diff fetch so Refresh diff also re-reads the image.
          workspaceMutationId={`${workspaceMutationId ?? ""}:${previewDataUpdatedAt}`}
        />
      </div>
    ) : null;
  };
  const openDiffFile = (filePath: string) => {
    const repositoryFile = repositoryFileTarget(filePath);
    openDiffFilePrimaryAction({
      // The file viewer reads below the thread's folder; a repository outside it opens in the editor.
      threadRef: repositoryFile?.threadPath === null ? null : panelThreadRef,
      filePath:
        repositoryFile === null ? filePath : (repositoryFile.threadPath ?? repositoryFile.path),
      activeCwd: repositoryFile?.threadPath === null ? repositoryFile.cwd : activeCwd,
      repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
      openInEditor: (targetPath, options) => {
        void (async () => {
          const result = await openInPreferredEditor(targetPath, options);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            console.warn("Failed to open diff file in editor.", {
              operation: "open-diff-file",
              ...(threadRef
                ? {
                    environmentId: threadRef.environmentId,
                    threadId: threadRef.threadId,
                  }
                : {}),
              ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
            });
          }
        })();
      },
    });
  };
  // Until they load, unfolded files are one line high, so a fast scroll reaches many at once.
  const loadUnfoldedFile = useStableCallback((filePath: string) => {
    const unfolded = review.reading.filter((file) => !collapsedDiffFileKeys.has(file.key));
    requestFile(filePath, new Set(unfolded.map((file) => file.path)));
  });
  const toggleDiffFileCollapsed = useStableCallback((fileKey: string) => {
    const file = renderableFileEntries.find((file) => file.fileKey === fileKey);
    if (lazySource && file) requestFile(resolveFileDiffPath(file.fileDiff));
    const pending = file?.fileDiff.cacheKey?.endsWith(":pending") === true;
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      if (pending || next.has(fileKey)) {
        next.delete(fileKey);
      } else {
        next.add(fileKey);
      }
      return next;
    });
  });
  const toggleDiffFileCollapse = () => {
    codeViewScroll.discard();
    if (!review.guide) review.setShowAll(true);
    updateCollapsedDiffFiles((current) => toggleAllDiffFiles(shownFileKeys, current));
  };

  const scope =
    isGitSelection && selectedGitScope === "branch"
      ? comparisonBaseRef + " ← " + comparisonHeadRef
      : reviewSectionTitle;
  const panel = (
    <ChangesWorkspace
      c={review}
      loading={isLoadingSelectedPatch}
      messages={
        threadRef && canReadFiles && (isGitRepo || hasRepositoryChanges) && selectedTurn ? (
          <WorkspaceMessages
            threadRef={threadRef}
            onChat={onChat}
            turns={orderedTurnDiffSummaries}
            selected={selectedTurn}
            timestampFormat={settings.timestampFormat}
          />
        ) : null
      }
      scope={scope}
      title={serverThreadTitle ?? gt`Changes`}
      checks={checks}
      loadFiles={currentLoadDiffFiles ? loadDiffFiles : undefined}
      refresh={refreshDiffFromUserAction}
      refreshing={isRefreshingDiff}
      allFolded={allDiffFilesCollapsed}
      fold={toggleDiffFileCollapse}
      comparison={
        <ChangesComparison
          threadRef={panelThreadRef}
          selection={diffSelection}
          scopeLabel={selectedScopeLabel}
          turns={orderedTurnDiffSummaries}
          timestampFormat={settings.timestampFormat}
          commitsQuery={branchCommitsQuery}
          onScopePickerOpenChange={setScopePickerOpen}
          repository={commitLinkIdentity}
          repositories={
            isGitSelection && gitRepositories.length > 0
              ? {
                  selected: gitRepository?.repositoryPath ?? THREAD_FOLDER,
                  items: [
                    ...(threadFolderIsRepo
                      ? [{ value: THREAD_FOLDER, name: threadFolderName }]
                      : []),
                    ...gitRepositories.map(({ repositoryPath, name }) => ({
                      value: repositoryPath,
                      name,
                    })),
                  ],
                  onSelect: selectGitRepository,
                }
              : repositorySections.length > 0
                ? {
                    selected: selectedSection?.key ?? ALL_REPOSITORIES,
                    items: [
                      { value: ALL_REPOSITORIES, name: gt`All repositories` },
                      ...repositorySections.map(({ key, name, relativePath }) => ({
                        value: key,
                        name,
                        detail: relativePath === name ? "" : relativePath,
                      })),
                    ],
                    onSelect: (key) => {
                      if (!threadRef || !selectedTurn) return;
                      useDiffPanelStore
                        .getState()
                        .selectTurnRepository(
                          threadRef,
                          selectedTurn.runId,
                          key === ALL_REPOSITORIES ? null : key,
                        );
                    },
                  }
                : null
          }
          turnDiffsOnly={turnDiffsOnly}
          canReadFiles={canReadFiles}
          fileAccessError={fileAccess.isPending ? gt`Checking file access...` : fileAccess.error}
          baseRef={comparisonBaseRef}
          headRef={comparisonHeadRef}
          refsCwd={branchRefsCwd}
          toolCwd={gitRepository === null ? branchRefsCwd : activeCwd}
          canSelectBranchBase={canSelectBranchBase}
          fileCount={selectedGitSource?.files?.length ?? renderableFileEntries.length}
          stat={diffLineStat}
          incomplete={Boolean(
            preview?.incomplete ||
            omittedToolCallFiles ||
            (isSelectedPatchTruncated && !selectedGitSource?.files),
          )}
          currentBranch={gitRepository === null ? gitStatusData?.refName : null}
          repositoryPath={gitRepository?.repositoryPath ?? null}
          isGitRepo={isGitRepo}
          rememberedBaseRef={rememberedBaseRef}
          toolPath={toolCallItem?.type === "file_change" ? toolCallItem.fileName : undefined}
          commitParent={
            selectedGitSource?.kind === "commit" ? selectedGitSource.baseRef : undefined
          }
        />
      }
    >
      {!activeThread ? (
        <div className="cr-no-data">
          <span className="cr-empty-mark">
            <FileSearch size={24} />
          </span>
          <T>Select a thread to inspect turn diffs.</T>
        </div>
      ) : !isGitRepo && !hasRepositoryChanges && !toolCallSelection ? (
        <div className="cr-no-data">
          <span className="cr-empty-mark">
            <FileSearch size={24} />
          </span>
          <T>Turn diffs are unavailable because this project is not a git repository.</T>
        </div>
      ) : staleTurn ? (
        <div className="cr-no-data" role="status">
          <span className="cr-empty-mark">
            <FileSearch size={24} />
          </span>
          <h2>
            {selectedTurn?.status === "error"
              ? gt`Could not capture this checkpoint.`
              : gt`This reply’s checkpoint is no longer available.`}
          </h2>
          <p>{gt`Choose another reply or comparison from the scope menu.`}</p>
          {onChat && selectedRunId !== null && (!selectedTurn || !canReadFiles) && (
            <ReturnToReply
              runId={selectedRunId}
              assistantMessageId={selectedTurn?.assistantMessageId ?? null}
              onChat={onChat}
            />
          )}
        </div>
      ) : isGitSelection && !canReadFiles ? (
        fileAccess.isPending ? (
          <DiffPanelLoadingState label={gt`Checking file access...`} />
        ) : (
          <div className="cr-no-data">
            <span className="cr-empty-mark">
              <LockKeyhole size={24} />
            </span>
            {fileAccess.error ?? gt`This connection cannot read local diffs.`}
          </div>
        )
      ) : (
        <>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {preview?.incomplete && (selectedPatchError || !isLoadingSelectedPatch) && (
              <p className="cr-info-bar cr-row" role="status">
                {selectedPatchError
                  ? gt`Showing tracked changes. Untracked changes could not be loaded. Refresh to retry.`
                  : gt`Showing tracked changes. Checking untracked files...`}
              </p>
            )}
            {isSelectedPatchTruncated && !lazySource && (
              <p className="cr-info-bar cr-row" role="status">
                {isGitSelection && selectedGitSource?.files && !preview?.incomplete
                  ? gt`This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes.`
                  : gt`This preview exceeds the size limit. Changes shown are incomplete.`}
              </p>
            )}
            {omittedToolCallFiles > 0 && (
              <p className="cr-info-bar cr-row" role="status">
                {gt`This tool call changed ${{ recorded: recordedToolCallFileCount }} files. The recorded patch omits ${{ omitted: omittedToolCallFiles }} of them.`}
              </p>
            )}
            {selectedFilePath &&
              selectedTurn &&
              !isLoadingSelectedPatch &&
              !selectedPatchError &&
              !incomplete &&
              (hasNoNetChanges || renderablePatch?.kind === "files") &&
              !review.all.some((file) => file.path === selectedFilePath) && (
                <p className="cr-info-bar" role="status">
                  {gt`${{ path: selectedFilePath }} is missing from this reply’s patch.`}
                </p>
              )}
            {selectedPatchError && (renderablePatch || lazySource) && (
              <p className="cr-info-bar" role="alert">
                {gt`Could not refresh. This patch may be out of date.`} {selectedPatchError}
              </p>
            )}
            {!renderablePatch && toolCallPreview && toolCallPreview.content.length > 0 ? (
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
                <p className="text-muted-foreground">
                  <T>The provider recorded file content without a diff.</T>
                </p>
                {toolCallPreview.content.map(({ label, text }) => (
                  <div key={label} className="space-y-1">
                    <p className="text-muted-foreground">{label}</p>
                    <pre
                      className={cn(
                        "overflow-auto font-mono text-2xs",
                        wordWrap && "whitespace-pre-wrap wrap-break-word",
                      )}
                    >
                      {text === "" ? gt`Empty content.` : text}
                    </pre>
                  </div>
                ))}
              </div>
            ) : !renderablePatch && !lazySource ? (
              isLoadingSelectedPatch ? (
                <DiffPanelLoadingState label={selectedPatchLoadingLabel} />
              ) : (
                <div className="cr-no-data">
                  <span className="cr-empty-mark">
                    {hasNoNetChanges ? <CheckCircle2 size={27} /> : <FileSearch size={27} />}
                  </span>
                  <h2>
                    {selectedPatchError
                      ? gt`Could not load this patch.`
                      : hasNoNetChanges
                        ? gt`No net changes in this selection.`
                        : gt`No patch available for this selection.`}
                  </h2>
                  {selectedPatchError && <p role="alert">{selectedPatchError}</p>}
                  <div className="cr-row">
                    {refreshDiffFromUserAction && (
                      <button
                        type="button"
                        className="cr-btn"
                        onClick={() => refreshDiffFromUserAction()}
                      >
                        {gt`Refresh diff`}
                      </button>
                    )}
                    {onChat && (
                      <button type="button" className="cr-ink" onClick={onChat}>
                        {gt`Back to chat`}
                      </button>
                    )}
                  </div>
                </div>
              )
            ) : (lazySource || renderablePatch?.kind === "files") && !workerPoolReady ? (
              <DiffPanelLoadingState label={selectedPatchLoadingLabel} />
            ) : lazySource || renderablePatch?.kind === "files" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div
                  className="min-h-0 min-w-0 flex-1"
                  aria-keyshortcuts="Space Shift+Space"
                  onWheelCapture={codeViewReveal.cancel}
                  onTouchStartCapture={codeViewReveal.cancel}
                  onPointerDownCapture={codeViewReveal.cancel}
                  onKeyDownCapture={codeViewReveal.cancel}
                  onClickCapture={(event) => {
                    const action = getDiffHeaderClickAction(event.nativeEvent);
                    if (action?.type === "open") openDiffFile(action.filePath);
                    else if (action?.type === "toggle") toggleDiffFileCollapsed(action.fileKey);
                  }}
                  onContextMenuCapture={(event) => {
                    const composedPath = event.nativeEvent.composedPath?.() ?? [];
                    const title = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement && node.hasAttribute("data-title"),
                    );
                    const filePath = title?.textContent;
                    if (!filePath) return;
                    event.preventDefault();
                    const repositoryFile = repositoryFileTarget(filePath);
                    onFileContextMenu(
                      repositoryFile?.cwd === undefined
                        ? {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath,
                            workspaceRoot: activeCwd,
                            repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
                          }
                        : {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath: repositoryFile.path,
                            workspaceRoot: repositoryFile.cwd,
                          },
                      event,
                    );
                  }}
                >
                  <AnnotatableCodeView
                    key={viewerKey}
                    environmentId={activeThread?.environmentId}
                    projectId={activeThread?.projectId}
                    viewerRef={attachCodeView}
                    pins={review.pins}
                    suggestion={inlineReviewSuggestion(review, gt)}
                    onScroll={(scrollTop, source) => {
                      codeViewScroll.onScroll(scrollTop, source);
                      const threshold = scrollTop + Math.min(112, source.getHeight() * 0.3);
                      const item = source
                        .getRenderedItems()
                        .findLast((row) => (source.getTopForItem(row.id) ?? Infinity) <= threshold);
                      const atEnd =
                        scrollTop > 0 &&
                        scrollTop + source.getHeight() >= source.getScrollHeight() - 1;
                      const last = review.reading.at(-1);
                      if (
                        atEnd &&
                        last &&
                        review.active &&
                        (source.getTopForItem(review.active.key) ?? 0) < scrollTop - 2
                      )
                        review.track(last.key);
                      else if (item && !atEnd) review.track(item.id);
                    }}
                    codeViewKey={viewerKey}
                    className="h-full min-h-0 overflow-auto"
                    files={codeViewFiles}
                    pendingFiles={pendingFiles}
                    renderCodeViewFooter={renderLoadingBoundary}
                    sectionId={reviewSectionId}
                    sectionTitle={reviewSectionTitle}
                    composerDraftTarget={composerDraftTarget}
                    renderHeaderFilenameSuffix={(_diff, fileKey) => {
                      const file = review.byKey.get(fileKey);
                      if (!file) return null;
                      const state = fileStates.get(file.path);
                      return (
                        <>
                          <Numbers plus={file.additions} minus={file.deletions} />
                          {state && (state.error || state.stale || state.truncated) && (
                            <DiffFileStatus
                              error={state.error || state.stale}
                              retry={() =>
                                state.stale ? refreshPreviewFromUserAction() : retry(file.path)
                              }
                            />
                          )}
                        </>
                      );
                    }}
                    renderHeaderMetadata={(_diff, fileKey) => {
                      const file = review.byKey.get(fileKey);
                      if (!file) return null;
                      const texts = patchTexts ?? fileStates.get(file.path)?.patchTexts;
                      return (
                        <ChangesFileActions
                          c={review}
                          file={file}
                          patch={texts?.get(file.diff)}
                          workspaceRoot={isGitSelection ? gitCwd : activeCwd}
                        />
                      );
                    }}
                    onFileCollapsedChange={setDiffFileCollapsed}
                    imagePreviewPath={imagePreviewPath}
                    renderImagePreview={renderImagePreview}
                    renderHeaderPrefix={(fileDiff, fileKey, collapsed) => {
                      return (
                        <>
                          <DiffFileCollapseToggle
                            filePath={resolveFileDiffPath(fileDiff)}
                            range={
                              fileDiff.hunks[0]?.collapsedBefore
                                ? hunkRange(fileDiff.hunks[0])
                                : null
                            }
                            fileKey={fileKey}
                            collapsed={collapsed}
                            needsLoad={Boolean(
                              fileDiff.cacheKey?.endsWith(":pending") &&
                              !collapsedDiffFileKeys.has(fileKey),
                            )}
                            onToggle={toggleDiffFileCollapsed}
                            onLoadFile={loadUnfoldedFile}
                          />
                          <FileMark name={resolveFileDiffPath(fileDiff)} />
                        </>
                      );
                    }}
                    options={{
                      changesLayout: true,
                      diffStyle: review.split ? "split" : "unified",
                      lineDiffType: "word-alt",
                      overflow: wordWrap ? "wrap" : "scroll",
                      theme: diffThemeName,
                      preferredHighlighter: PREFERRED_HIGHLIGHTER,
                      themeType: resolvedTheme as DiffThemeType,
                      stickyHeaders: true,
                      pointerEventsOnScroll: true,
                      onPostRender: flushCodeView,
                      ...(currentLoadDiffFiles ? { loadDiffFiles } : {}),
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-2xs text-muted-foreground/75">
                    {renderablePatch?.kind === "raw" ? renderablePatch.reason : null}
                  </p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border/70 bg-background/70 p-3 font-mono text-2xs leading-relaxed text-muted-foreground/90",
                      wordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch?.kind === "raw" ? renderablePatch.text : null}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </ChangesWorkspace>
  );
  if (!workspace) return <div className="flex min-h-0 flex-1 flex-col">{panel}</div>;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col" data-workspace-diff>
        {panel}
      </div>
      <WorkspaceDiffContext
        value={{
          refresh: () => {
            if (canRefreshGitDiff && canReadFiles) refreshPreviewQuery();
          },
          comparison: JSON.stringify([scopeKey, diffIgnoreWhitespace]),
          shownHash: (path) => fileStates.get(path)?.diffHash,
          reviewFor: (path) => {
            // The Git tools below act on the thread's folder, never on another repository.
            if (!isGitSelection || gitRepository !== null || selectedGitScope === "commit")
              return undefined;
            const file = fileStats.get(path);
            if (!file) {
              // A comparison still loading has not said yet whether it holds this file.
              const loading =
                gitRepositoryResolving ||
                (branchDiffPreviewInput !== undefined &&
                  !selectedPatchError &&
                  (!selectedGitSource || selectedPatchQuery.isPending));
              return loading || review.all.some((entry) => entry.path === path) ? null : undefined;
            }
            const state = fileStates.get(path);
            if (
              !state?.diffHash ||
              state.refreshing ||
              state.stale ||
              state.truncated ||
              state.error ||
              selectedPatchQuery.isPending ||
              selectedPatchError
            ) {
              requestFile(path);
              return null;
            }
            return {
              path,
              previousPath: file.previousPath,
              sourceKind: selectedGitScope === "unstaged" ? "working-tree" : "branch-range",
              baseRef: lazySource?.baseRef ?? selectedBaseRef,
              ignoreWhitespace: diffIgnoreWhitespace,
              diffHash: state.diffHash,
            };
          },
        }}
      >
        {footer}
      </WorkspaceDiffContext>
    </>
  );
}
