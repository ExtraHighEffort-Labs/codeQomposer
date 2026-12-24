import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { contextMenuSourceOf } from "../contextMenuSource";
import {
  ClipboardApiUnavailableError,
  ClipboardWriteError,
  writeTextToClipboard,
} from "../hooks/useCopyToClipboard";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { readLocalApi } from "../localApi";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type M } from "gt-react";
import {
  ChevronDownIcon,
  FolderGit2Icon,
  FolderGitIcon,
  FolderIcon,
  GitBranchIcon,
  HourglassIcon,
  PlusIcon,
  ScaleIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  Fragment,
  type Ref,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  memo,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { useAtomValue } from "@effect/atom-react";
import {
  useComposerDraftStore,
  type ComposerThreadTarget,
  type DraftId,
} from "../composerDraftStore";
import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPinButton } from "./ProjectPinButton";
import { useProject } from "../state/entities";
import { environmentThreadShells } from "../state/threads";
import {
  ADD_TO_MACHINE_LABEL_CLASS,
  type EnvMode,
  type EnvironmentOption,
  type PreviousWorktreeSeed,
  resolveContextStripLabelsCompact,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  BranchToolbarBranchSelector,
  type BranchToolbarBranchSelectorHandle,
} from "./BranchToolbarBranchSelector";
import {
  BranchToolbarEnvironmentSelector,
  BranchToolbarMachineChoice,
  focusMachinePicker,
  useMachineRows,
} from "./BranchToolbarEnvironmentSelector";
import { resolveDraftLocation, resolveLocationPanelOpen } from "./BranchToolbarLocation.logic";
import type { DraftEnvironmentRoute } from "./chat/useDraftEnvironmentRouting";
import { openAddProjectToMachine } from "./AddProjectToMachineDialog";
import { type AddProjectTarget, useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { BranchToolbarEnvModeSelector } from "./BranchToolbarEnvModeSelector";
import { PreviousWorktreeItemContent } from "./PreviousWorktreeItemContent";
import { WorktreeRepositoriesControl } from "./WorktreeRepositoriesControl";
import { useWorktreeBaseBranch } from "../worktreeRepositoryChoiceStore";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./chat/threadDetailsPanelStyles";
import { ComposerControl } from "./chat/ComposerControl";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { Separator } from "./ui/separator";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { MiddleTruncate } from "./ui/middle-truncate";
import { ComposerSurface } from "./chat/ComposerSurface";
import {
  composerFloatingLayerProps as floatingLayerProps,
  useComposerMenuProps,
} from "./chat/composerEventScope";
import { cn } from "~/lib/utils";

import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

const isClipboardApiUnavailableError = Schema.is(ClipboardApiUnavailableError);
const EMPTY_ENVIRONMENT_OPTIONS: readonly EnvironmentOption[] = [];
const isClipboardWriteError = Schema.is(ClipboardWriteError);

const EMPTY_PREVIOUS_WORKTREE_SEED_ATOM = Atom.make<PreviousWorktreeSeed | null>(null);

const previousWorktreeSeedAtomFamily = Atom.family((key: string) => {
  const [environmentId, projectId, currentWorktreePath] = JSON.parse(key) as [
    EnvironmentId,
    ProjectId,
    string | null,
  ];
  const projectRefs = [scopeProjectRef(environmentId, projectId)];
  return Atom.make((get) =>
    resolvePreviousWorktreeSeed({
      threads: get(environmentThreadShells.threadShellsForProjectRefsAtom(projectRefs)),
      currentWorktreePath,
    }),
  ).pipe(
    Atom.withEquality(
      (previous: PreviousWorktreeSeed | null, next: PreviousWorktreeSeed | null) =>
        previous === next ||
        (previous !== null &&
          next !== null &&
          previous.branch === next.branch &&
          previous.worktreePath === next.worktreePath),
    ),
    Atom.setIdleTTL(5 * 60_000),
  );
});

export interface BranchToolbarHandle {
  openBranchPicker: () => void;
  usePreviousWorktree: () => void;
}

interface BranchToolbarProps {
  layout?: "composer" | "panel";
  panelSection?: "all" | "machine" | "workspace" | "branch";
  /** Marks the machine row's icon with local checkout or worktree, for when no workspace row shows. */
  badgeWorkspaceMode?: boolean;
  /** The machine row is hidden, so the workspace row shows even for a folder with no worktrees. */
  machineRowHidden?: boolean;
  forceNewWorktree?: boolean;
  ref?: Ref<BranchToolbarHandle>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  /** Offers the workspace choice: the project folder is a repository or tracks one. */
  showGitControls: boolean;
  /** False when the project folder has no branch of its own to pick. Defaults to `showGitControls`. */
  showBranchControls?: boolean;
  draftId?: DraftId;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  machineLocked?: boolean;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  composerTarget?: ComposerThreadTarget | undefined;
  /** Shown at the end of the composer strip, such as the new thread's permissions. */
  trailing?: ReactNode;
  availableEnvironments?: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  /** A machine switch in flight and Auto's progress, so a new draft names where Send goes. */
  environmentRoute?: DraftEnvironmentRoute | undefined;
}

function showWorkspaceContextMenu(event: ReactMouseEvent, workspacePath: string, m: M) {
  const api = readLocalApi();
  if (!api) return;
  event.preventDefault();
  event.stopPropagation();
  void api.contextMenu
    .show(
      [{ id: "copy-path", label: m(msg("Copy full path")), icon: "copy" }],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    )
    .then((action) => {
      if (action !== "copy-path") return;
      const clipboardPath = formatFilePathForClipboard(workspacePath);
      void writeTextToClipboard(clipboardPath, {
        target: "workspace path",
        unavailableMessage: msg("Clipboard API is unavailable while copying workspace path."),
        failureMessage: msg("Failed to copy workspace path to the clipboard."),
      }).then(undefined, (error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Failed to copy path")),
            description: isClipboardApiUnavailableError(error)
              ? m(msg("Clipboard API is unavailable while copying workspace path."))
              : isClipboardWriteError(error)
                ? m(msg("Failed to copy workspace path to the clipboard."))
                : (thrownErrorMessage(error, m) ?? m(msg("An error occurred."))),
          }),
        );
      });
    });
}

interface RunContextSelectorProps {
  mode?: "toolbar" | "machine" | "workspace";
  badgeWorkspaceMode?: boolean;
  workspaceRoot?: string;
  forceNewWorktree: boolean;
  /** False when the folder has no repository a worktree could come from. */
  offersWorkspaceModes: boolean;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  envModeLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[] | undefined;
  showEnvironmentPicker: boolean;
  showEnvironmentIndicator: boolean;
  onEnvironmentChange: ((environmentId: EnvironmentId) => void) | undefined;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel: string | null;
  previousWorktreeBranch: string | null;
  onUsePreviousWorktree: () => void;
  addTargets: readonly AddProjectTarget[];
  onAddToMachine: (environmentId: EnvironmentId) => void;
}

const RunContextSelector = memo(function RunContextSelector({
  mode = "toolbar",
  badgeWorkspaceMode = false,
  workspaceRoot,
  forceNewWorktree: requestedForceNewWorktree,
  offersWorkspaceModes,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  envModeLocked,
  environmentId,
  availableEnvironments,
  showEnvironmentPicker,
  showEnvironmentIndicator: showToolbarMachine,
  onEnvironmentChange,
  effectiveEnvMode: requestedEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  previousWorktreeBranch,
  onUsePreviousWorktree,
  addTargets,
  onAddToMachine,
}: RunContextSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const [menuOpen, setMenuOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const composerFloatingLayerProps = useComposerMenuProps();
  const orderedEnvironments = useOrderWhileOpen(
    availableEnvironments ?? [],
    (env) => env.environmentId,
    menuOpen,
  );
  const activeEnvironment =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  // A folder no worktree can come from runs threads in place, whatever mode was requested.
  const forceNewWorktree = offersWorkspaceModes && requestedForceNewWorktree;
  const effectiveEnvMode = offersWorkspaceModes ? requestedEnvMode : "local";
  const WorkspaceIcon =
    effectiveEnvMode === "worktree"
      ? FolderGit2Icon
      : activeWorktreePath && offersWorkspaceModes
        ? FolderGitIcon
        : FolderIcon;
  const workspaceLabel = forceNewWorktree
    ? resolveEnvModeLabel("worktree", m)
    : envModeLocked
      ? resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)
      : effectiveEnvMode === "worktree"
        ? resolveEnvModeLabel("worktree", m)
        : resolveCurrentWorkspaceLabel(activeWorktreePath, m);
  const isPanel = mode !== "toolbar";
  const showMachineMenu = mode !== "workspace" && (showEnvironmentPicker || addTargets.length > 0);
  const showWorkspaceMenu =
    mode !== "machine" && offersWorkspaceModes && (mode === "toolbar" || !forceNewWorktree);
  const isLocked =
    envLocked || (mode === "machine" ? !showMachineMenu : envModeLocked || !showWorkspaceMenu);
  const showEnvironmentIndicator = mode === "machine" || (mode === "toolbar" && showToolbarMachine);
  const machineLabel = autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`;
  const context = showEnvironmentIndicator ? machineLabel : workspaceLabel;
  const panelLabel = isPanel ? gt`Run context: ${{ context }}` : undefined;
  const workspacePath =
    forceNewWorktree || (effectiveEnvMode === "worktree" && !activeWorktreePath)
      ? null
      : (activeWorktreePath ?? workspaceRoot);
  const handleContextMenu = (event: ReactMouseEvent) => {
    if (isPanel && workspacePath) {
      showWorkspaceContextMenu(event, workspacePath, m);
    }
  };
  const workspaceIcon = (
    <SharedTooltipTrigger
      render={<span className="inline-flex shrink-0" />}
      label={
        isPanel ? (
          forceNewWorktree ? (
            gt`Each model starts in its own worktree.`
          ) : workspacePath ? (
            <bdi dir="ltr">{workspacePath}</bdi>
          ) : (
            workspaceLabel
          )
        ) : (
          workspaceLabel
        )
      }
    >
      <WorkspaceIcon className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"} />
    </SharedTooltipTrigger>
  );
  const environmentIcon = (
    <SharedTooltipTrigger
      render={<span className="relative inline-flex shrink-0" />}
      label={badgeWorkspaceMode ? `${machineLabel} · ${workspaceLabel}` : machineLabel}
    >
      {autoEnvironmentLabel ? (
        <ScaleIcon
          className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"}
          aria-hidden="true"
        />
      ) : (
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          // Wide machine glyphs need a little more box to match the square row icons.
          className={
            isPanel ? cn(THREAD_DETAILS_PANEL_ICON_CLASS, "-mx-px size-4.5") : "size-3 shrink-0"
          }
        />
      )}
      {badgeWorkspaceMode ? (
        <WorkspaceIcon
          className="absolute -end-1 -bottom-1 size-2.5 rounded-xs bg-popover text-muted-foreground"
          strokeWidth={2.5}
          aria-hidden="true"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
  const icon = showEnvironmentIndicator ? environmentIcon : workspaceIcon;
  const triggerContent = (
    <>
      {icon}
      <ComposerContextLabel displayMode={isPanel ? "panel" : "toolbar"}>
        {showEnvironmentIndicator ? (
          <span dir={textDirection(machineLabel)}>{machineLabel}</span>
        ) : mode === "toolbar" ? (
          (autoEnvironmentLabel ?? workspaceLabel)
        ) : (
          workspaceLabel
        )}
      </ComposerContextLabel>
      {mode === "machine" && !offersWorkspaceModes ? workspaceIcon : null}
    </>
  );

  if (isLocked) {
    return (
      <span
        className={cn(
          "inline-flex h-7 min-w-0 max-w-[48%] flex-initial items-center justify-start gap-1 rounded-md border border-transparent px-1.75 font-normal text-foreground/70 text-sm sm:h-6 sm:text-xs dark:text-muted-foreground",
          isPanel && "max-w-full",
          isPanel && THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
        )}
        onContextMenu={handleContextMenu}
        aria-label={panelLabel}
        data-composer-context-control
      >
        {triggerContent}
      </span>
    );
  }

  return (
    <Menu open={menuOpen} onOpenChange={setMenuOpen}>
      <MenuTrigger
        render={isPanel ? <ThreadDetailsControl part="select" /> : <ComposerControl size="xs" />}
        className={isPanel ? undefined : "min-w-0 max-w-[48%] flex-initial justify-start"}
        onContextMenu={handleContextMenu}
        onMouseDownCapture={
          isPanel
            ? (event) => {
                if (event.button !== 0 || event.ctrlKey) event.stopPropagation();
              }
            : undefined
        }
        aria-label={panelLabel}
        data-composer-context-control
        data-composer-shortcut={[
          showMachineMenu && showEnvironmentPicker ? "composer.host" : "",
          showWorkspaceMenu && !envModeLocked ? "composer.workspace" : "",
        ].join(" ")}
      >
        {triggerContent}
      </MenuTrigger>
      <MenuPopup
        align="start"
        side={isPanel ? "bottom" : "top"}
        className={
          isPanel
            ? "w-(--anchor-width)"
            : previousWorktreeLabel
              ? "w-[min(21rem,calc(100vw-2rem))]"
              : undefined
        }
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...(!isPanel ? composerFloatingLayerProps : {})}
      >
        {showMachineMenu ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>
                <T>Run on</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={autoEnvironmentLabel ? "auto" : environmentId}
                onValueChange={(value) =>
                  value === "auto"
                    ? onAutoEnvironment?.()
                    : onEnvironmentChange?.(value as EnvironmentId)
                }
              >
                {onAutoEnvironment && (
                  <MenuRadioItem
                    value="auto"
                    disabled={envLocked}
                    closeOnClick
                    onClick={() => {
                      if (autoEnvironmentLabel) onAutoEnvironment?.();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ScaleIcon className="size-3" aria-hidden="true" />
                      <span className="min-w-0 truncate">
                        {autoEnvironmentLabel ?? gt`Auto balance`}
                      </span>
                    </span>
                  </MenuRadioItem>
                )}
                {orderedEnvironments.map((env, index) => {
                  const showPinnedBreak = isPinnedSectionBoundary(
                    orderedEnvironments,
                    index,
                    (candidate) => candidate.pinned === true,
                  );
                  return (
                    <Fragment key={env.environmentId}>
                      {showPinnedBreak ? <MenuSeparator /> : null}
                      <MenuRadioItem
                        data-pin-item-id={env.environmentId}
                        disabled={
                          envLocked || (!onEnvironmentChange && env.environmentId !== environmentId)
                        }
                        value={env.environmentId}
                        closeOnClick
                      >
                        <span className="flex w-full min-w-0 items-center gap-1.5">
                          <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                          <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                            {env.label}
                          </span>
                          <ProjectPinButton
                            name={env.label}
                            pinned={env.pinned === true}
                            shortcutLabel={pinShortcutLabel}
                            onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                          />
                        </span>
                      </MenuRadioItem>
                    </Fragment>
                  );
                })}
              </MenuRadioGroup>
              {addTargets.length > 0 ? (
                <MenuSub>
                  <MenuSubTrigger>
                    <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                      <PlusIcon className="size-3" />
                      <span className="min-w-0 truncate">
                        <T>Add to another machine</T>
                      </span>
                    </span>
                  </MenuSubTrigger>
                  <MenuSubPopup {...(!isPanel ? composerFloatingLayerProps : {})}>
                    {addTargets.map((target) => (
                      <MenuItem
                        key={target.environmentId}
                        onClick={() => onAddToMachine(target.environmentId)}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <EnvironmentMachineIcon kind={target.machine} className="size-3" />
                          <span className="min-w-0 truncate" dir={textDirection(target.label)}>
                            {target.label}
                          </span>
                        </span>
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              ) : null}
            </MenuGroup>
            {showWorkspaceMenu ? <MenuSeparator /> : null}
          </>
        ) : null}
        {showWorkspaceMenu ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Workspace</T>
            </MenuGroupLabel>
            <MenuRadioGroup
              value={effectiveEnvMode}
              onValueChange={(value) => {
                if (value === "previous-worktree") {
                  onUsePreviousWorktree();
                  return;
                }
                onEnvModeChange(value as EnvMode);
              }}
            >
              <MenuRadioItem
                disabled={envModeLocked || forceNewWorktree}
                value="local"
                closeOnClick
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {activeWorktreePath ? (
                    <FolderGitIcon className="size-3" />
                  ) : (
                    <FolderIcon className="size-3" />
                  )}
                  <MiddleTruncate value={resolveCurrentWorkspaceLabel(activeWorktreePath, m)} />
                </span>
              </MenuRadioItem>
              <MenuRadioItem disabled={envModeLocked} value="worktree" closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderGit2Icon className="size-3" />
                  <span className="min-w-0 truncate">{resolveEnvModeLabel("worktree", m)}</span>
                </span>
              </MenuRadioItem>
              {previousWorktreeLabel ? (
                <MenuRadioItem disabled={envModeLocked} value="previous-worktree" closeOnClick>
                  <PreviousWorktreeItemContent branch={previousWorktreeBranch} />
                </MenuRadioItem>
              ) : null}
            </MenuRadioGroup>
          </MenuGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});

const COMPOSER_CONTEXT_MOTION_DURATION_MS = 180;
const COMPOSER_CONTEXT_MOTION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const COMPOSER_CONTEXT_LABEL_SELECTOR = "[data-composer-label]";

/** A hidden or squeezed label's scrollWidth loses its tail, causing label/icon flapping. */
function labelTextWidth(label: HTMLElement, range: Range): number {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  let width = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    width += range.getBoundingClientRect().width;
  }
  const motion = label.querySelector<HTMLElement>("[data-composer-label-motion]");
  const maxWidth = motion ? Number.parseFloat(getComputedStyle(motion).maxWidth) : Number.NaN;
  return Number.isFinite(maxWidth) ? Math.min(width, maxWidth) : width;
}

function animateLabelWidths(
  previousRects: ReadonlyMap<HTMLElement, DOMRect>,
  animations: Map<HTMLElement, Animation>,
) {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  for (const [label, previousRect] of previousRects) {
    if (!label.isConnected) continue;
    const nextWidth = label.getBoundingClientRect().width;
    if (Math.abs(previousRect.width - nextWidth) < 0.5) continue;

    const animation = label.animate(
      [
        { width: `${previousRect.width}px`, maxWidth: `${previousRect.width}px` },
        { width: `${nextWidth}px`, maxWidth: `${nextWidth}px` },
      ],
      {
        duration: COMPOSER_CONTEXT_MOTION_DURATION_MS,
        easing: COMPOSER_CONTEXT_MOTION_EASING,
        fill: "backwards",
      },
    );
    animations.set(label, animation);
    animation.addEventListener(
      "finish",
      () => {
        if (animations.get(label) === animation) animations.delete(label);
      },
      { once: true },
    );
  }
}

/**
 * Whether the strip's labels must collapse to icons. The strip is measured when
 * it, a control group or a hosted control resizes, when its text or children
 * change, and when fonts load, which covers everything the widths depend on.
 */
function useLabelsOverflow(): readonly [
  attach: (element: HTMLDivElement | null) => (() => void) | undefined,
  overflows: boolean,
] {
  const [overflows, setOverflows] = useState(false);

  const attach = (current: HTMLDivElement | null) => {
    if (!current) return;
    const labelAnimations = new Map<HTMLElement, Animation>();

    const measure = () => {
      // The committed attribute, not render state, so a stale closure cannot misread it.
      const compact = current.hasAttribute("data-compact");
      const stripWidth = current.clientWidth;
      if (stripWidth === 0) return;
      const stripStyle = getComputedStyle(current);
      const available =
        stripWidth -
        (Number.parseFloat(stripStyle.paddingInlineStart) || 0) -
        (Number.parseFloat(stripStyle.paddingInlineEnd) || 0);
      const contentWidth = (parent: Element): number => {
        const gap = Number.parseFloat(getComputedStyle(parent).columnGap) || 0;
        let width = 0;
        let counted = 0;
        for (const child of parent.children) {
          if (!(child instanceof HTMLElement)) continue;
          if (child.offsetWidth === 0) continue;
          const style = getComputedStyle(child);
          const position = style.position;
          if (position === "absolute" || position === "fixed") continue;
          width +=
            child.offsetWidth +
            (Number.parseFloat(style.marginInlineStart) || 0) +
            (Number.parseFloat(style.marginInlineEnd) || 0);
          counted += 1;
        }
        return width + gap * Math.max(0, counted - 1);
      };
      const stripGap = Number.parseFloat(stripStyle.columnGap) || 0;
      let needed = 0;
      let groups = 0;
      for (const child of current.children) {
        if (!(child instanceof HTMLElement)) continue;
        const width = contentWidth(child);
        if (width <= 1) continue;
        groups += 1;
        needed += width;
      }
      needed += stripGap * Math.max(0, groups - 1);
      const range = document.createRange();
      for (const label of current.querySelectorAll<HTMLElement>("[data-composer-label]")) {
        needed += Math.max(0, labelTextWidth(label, range) - label.getBoundingClientRect().width);
      }
      const nextOverflows = resolveContextStripLabelsCompact({
        compact,
        neededWidth: needed,
        availableWidth: available,
      });
      if (nextOverflows === compact) return;
      const previousRects = new Map(
        Array.from(current.querySelectorAll<HTMLElement>(COMPOSER_CONTEXT_LABEL_SELECTOR)).map(
          (label) => [label, label.getBoundingClientRect()] as const,
        ),
      );
      flushSync(() => setOverflows(nextOverflows));
      animateLabelWidths(previousRects, labelAnimations);
    };

    let stopResize = () => {};
    const observeSizes = () => {
      stopResize();
      stopResize = observeResize(
        [
          current,
          ...Array.from(current.children),
          ...Array.from(current.querySelectorAll(COMPOSER_CONTEXT_LABEL_SELECTOR)),
        ],
        measure,
      );
    };
    observeSizes();
    // Text and control changes alter natural widths without resizing a hidden
    // or squeezed label, so they re-measure too. Only added or removed elements
    // can change the observed set; re-subscribing delivers a measure itself.
    const mutations = new MutationObserver((records) => {
      const elementsChanged = records.some((record) =>
        [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element),
      );
      if (elementsChanged) observeSizes();
      else measure();
    });
    mutations.observe(current, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopResize();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
      for (const animation of labelAnimations.values()) animation.cancel();
    };
  };

  return [attach, overflows] as const;
}

interface DraftLocationLineHandle {
  expand: () => void;
}

interface DraftLocationLineProps {
  ref: Ref<DraftLocationLineHandle>;
  environmentId: EnvironmentId;
  draftId: DraftId;
  projectName: string;
  workspaceRoot: string;
  previousWorktreePath: string | null;
  onUseProjectCheckout: () => void;
  showGitControls: boolean;
  forceNewWorktree: boolean;
  envLocked: boolean;
  envModeLocked: boolean;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel: string | null;
  onUsePreviousWorktree: () => void;
  availableEnvironments: readonly EnvironmentOption[];
  autoEnvironmentLabel: string | undefined;
  onAutoEnvironment: (() => void) | undefined;
  onEnvironmentChange: ((environmentId: EnvironmentId) => void) | undefined;
  environmentRoute: DraftEnvironmentRoute | undefined;
  addTargets: readonly AddProjectTarget[];
  onAddToMachine: (environmentId: EnvironmentId) => void;
  branchSelector: ReactNode;
  repositoriesControl: ReactNode;
  trailing: ReactNode;
  onComposerFocusRequest: (() => void) | undefined;
}

// Keep the checkout popup mounted so the branch picker can seed the worktree base before opening.
function DraftLocationLine({
  ref,
  environmentId,
  draftId,
  projectName,
  workspaceRoot,
  previousWorktreePath,
  onUseProjectCheckout,
  showGitControls,
  forceNewWorktree,
  envLocked,
  envModeLocked,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  onUsePreviousWorktree,
  availableEnvironments,
  autoEnvironmentLabel,
  onAutoEnvironment,
  onEnvironmentChange,
  environmentRoute,
  addTargets,
  onAddToMachine,
  branchSelector,
  repositoriesControl,
  trailing,
  onComposerFocusRequest,
}: DraftLocationLineProps) {
  const gt = useGT();
  const m = useMessages();
  const machinePanelRef = useRef<HTMLDivElement>(null);
  const branch = useComposerDraftStore((store) => store.getDraftSession(draftId)?.branch ?? null);
  const autoPicked = useComposerDraftStore(
    (store) => (store.getDraftSession(draftId)?.loadBalancedEnvironmentId ?? null) !== null,
  );
  const { rows, rowOf } = useMachineRows(availableEnvironments);
  // Without a route from the caller, Auto counts as settled only once the draft names its pick.
  const auto =
    environmentRoute?.auto ??
    (autoEnvironmentLabel ? (autoPicked ? "resolved" : "checking") : null);
  const current = rowOf(environmentId);
  const location = resolveDraftLocation({
    environmentId,
    pendingEnvironmentId: environmentRoute?.pendingEnvironmentId ?? null,
    auto,
    machines: rows,
    block: current.block,
    canChange: !envLocked && onEnvironmentChange !== undefined,
  });
  const shown = rowOf(location.shownEnvironmentId);
  const attention = location.state === "lost" || location.state === "unresolved";

  const attentionKey = `${location.state}:${location.shownEnvironmentId}`;
  const [choice, setChoice] = useState<{ key: string; open: boolean } | null>(null);
  const machineOpen = resolveLocationPanelOpen({ choice, key: attentionKey, attention });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const canPickMachine =
    !envLocked &&
    (onEnvironmentChange !== undefined || onAutoEnvironment !== undefined || addTargets.length > 0);
  const setMachineOpen = (open: boolean) => {
    setChoice({ key: attentionKey, open });
    setPickerOpen(open && canPickMachine && !attention);
    if (open) setCheckoutOpen(false);
  };

  const setCheckoutVisible = (open: boolean) => {
    if (open && machineOpen) setMachineOpen(false);
    setCheckoutOpen(open);
  };
  useImperativeHandle(ref, () => ({
    expand: () => {
      if (!checkoutOpen) flushSync(() => setCheckoutVisible(true));
    },
  }));

  const waiting =
    location.state === "switching" ||
    location.state === "checking" ||
    location.state === "connecting";
  const machineSummary =
    location.state === "switching"
      ? gt`Switching to ${{ machine: shown.label }}…`
      : location.state === "checking"
        ? (autoEnvironmentLabel ?? gt`Checking machines…`)
        : location.state === "unresolved"
          ? (autoEnvironmentLabel ?? gt`Auto balance unavailable`)
          : auto === "resolved"
            ? gt`Auto · ${{ machine: shown.label }}`
            : shown.label;
  const MachineSummaryIcon = attention
    ? TriangleAlertIcon
    : waiting
      ? HourglassIcon
      : auto === "resolved"
        ? ScaleIcon
        : null;
  const newWorktree = forceNewWorktree || (effectiveEnvMode === "worktree" && !activeWorktreePath);
  const checkoutSummary = forceNewWorktree
    ? gt`Separate worktrees`
    : newWorktree
      ? resolveEnvModeLabel("worktree", m)
      : (branch ?? resolveCurrentWorkspaceLabel(activeWorktreePath, m));
  const chevron = (open: boolean) => (
    <ChevronDownIcon
      aria-hidden="true"
      data-composer-control-chevron
      className={cn(
        "size-3 transition-transform duration-(--motion-base) motion-reduce:transition-none",
        open && "rotate-180",
      )}
    />
  );

  return (
    <ComposerSurface.ContextStrip
      className="flex-wrap gap-1 text-xs font-normal text-foreground/70 dark:text-muted-foreground"
      data-draft-location={location.state}
    >
      <Popover open={machineOpen} onOpenChange={setMachineOpen}>
        <PopoverTrigger
          render={
            <ComposerControl size="xs" className="min-w-0 max-w-[60%] flex-initial justify-start" />
          }
          data-composer-context-control
          data-composer-shortcut={canPickMachine ? "composer.host" : undefined}
          data-environment-id={location.shownEnvironmentId}
        >
          {MachineSummaryIcon ? (
            <MachineSummaryIcon
              className={cn("size-3 shrink-0", attention && "text-warning-foreground")}
              aria-hidden="true"
            />
          ) : (
            <EnvironmentMachineIcon kind={shown.machine} className="size-3 shrink-0" />
          )}
          <ComposerContextLabel>{machineSummary}</ComposerContextLabel>
          {attention && shown.reason ? <span className="sr-only">{shown.reason}</span> : null}
          {showGitControls ? null : chevron(machineOpen)}
        </PopoverTrigger>
        <PopoverPopup
          {...floatingLayerProps}
          aria-label={gt`Where it runs`}
          align="start"
          width="lg"
          padding="compact"
          initialFocus={() => {
            if (!pickerOpen) return true;
            focusMachinePicker(machinePanelRef.current);
            return false;
          }}
        >
          <div ref={machinePanelRef} className="min-w-0 text-xs">
            <BranchToolbarMachineChoice
              location={location}
              rows={rows}
              current={current}
              shown={shown}
              auto={auto}
              autoEnvironmentLabel={autoEnvironmentLabel}
              onAutoEnvironment={onAutoEnvironment}
              onEnvironmentChange={onEnvironmentChange}
              envLocked={envLocked}
              projectName={projectName}
              projectPath={activeWorktreePath ?? workspaceRoot}
              branch={newWorktree ? null : branch}
              addTargets={addTargets}
              onAddToMachine={onAddToMachine}
              pickerOpen={pickerOpen}
              onPickerOpenChange={setPickerOpen}
              onChosen={() => {
                setMachineOpen(false);
                onComposerFocusRequest?.();
              }}
            />
          </div>
        </PopoverPopup>
      </Popover>
      {showGitControls ? (
        <>
          <Separator
            orientation="vertical"
            className="mx-0.5 h-3.5!"
            data-composer-context-control
          />
          <Popover open={checkoutOpen} onOpenChange={setCheckoutVisible}>
            <PopoverTrigger
              render={<ComposerControl size="xs" className="min-w-0 flex-initial justify-start" />}
              data-composer-context-control
              data-composer-shortcut={!envModeLocked ? "composer.workspace" : undefined}
            >
              <GitBranchIcon className="size-3 shrink-0" aria-hidden="true" />
              <ComposerContextLabel>{checkoutSummary}</ComposerContextLabel>
              {chevron(checkoutOpen)}
            </PopoverTrigger>
            <PopoverPopup
              {...floatingLayerProps}
              aria-label={gt`Checkout`}
              align="start"
              padding="none"
              keepMounted
              className="w-[min(22rem,calc(100vw-1.5rem))]"
            >
              <div className="grid min-w-0 gap-1 p-1">
                <BranchToolbarEnvModeSelector
                  displayMode="sheet"
                  forceNewWorktree={forceNewWorktree}
                  envLocked={envModeLocked}
                  effectiveEnvMode={effectiveEnvMode}
                  activeWorktreePath={activeWorktreePath}
                  onEnvModeChange={onEnvModeChange}
                  previousWorktreeLabel={previousWorktreeLabel}
                  onUsePreviousWorktree={onUsePreviousWorktree}
                  workspaceRoot={workspaceRoot}
                  previousWorktreePath={previousWorktreePath}
                  {...(activeWorktreePath ? { onUseProjectCheckout } : {})}
                />
                {branchSelector ? (
                  <div className="min-w-0 border-t px-1 pt-1">{branchSelector}</div>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
          {repositoriesControl}
        </>
      ) : null}
      {trailing ? <div className="ms-auto flex min-w-0 items-center">{trailing}</div> : null}
    </ComposerSurface.ContextStrip>
  );
}

export const BranchToolbar = memo(function BranchToolbar({
  layout = "composer",
  panelSection = "all",
  badgeWorkspaceMode = false,
  machineRowHidden = false,
  forceNewWorktree = false,
  ref,
  environmentId,
  threadId,
  projectId,
  worktreePath,
  isServerThread,
  showGitControls,
  showBranchControls = showGitControls,
  draftId,
  onEnvModeChange,
  envMode,
  activeThreadBranchOverride,
  onActiveThreadBranchOverrideChange,
  startFromOrigin,
  onStartFromOriginChange,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  machineLocked = envLocked,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  composerTarget,
  availableEnvironments,
  onEnvironmentChange,
  environmentRoute,
  trailing,
}: BranchToolbarProps) {
  const m = useMessages();
  const branchSelectorRef = useRef<BranchToolbarBranchSelectorHandle>(null);
  const locationLineRef = useRef<DraftLocationLineHandle>(null);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  // The composer retains resolved thread details while bootstrap cleanup can remove its shell.
  const activeProjectRef = scopeProjectRef(environmentId, projectId);
  const activeProject = useProject(activeProjectRef);
  const activeWorktreePath = forceNewWorktree ? null : worktreePath;
  const effectiveEnvMode = forceNewWorktree ? "worktree" : envMode;
  const envModeLocked = envLocked || (isServerThread && activeWorktreePath !== null);

  const canUsePreviousWorktree = !isServerThread && !envModeLocked && !forceNewWorktree;
  const previousWorktreeSeed = useAtomValue(
    canUsePreviousWorktree
      ? previousWorktreeSeedAtomFamily(
          JSON.stringify([environmentId, projectId, activeWorktreePath]),
        )
      : EMPTY_PREVIOUS_WORKTREE_SEED_ATOM,
  );
  const previousWorktreeLabel = previousWorktreeSeed
    ? resolvePreviousWorktreeLabel(previousWorktreeSeed, m)
    : null;
  const onUsePreviousWorktree = () => {
    if (!previousWorktreeSeed) return;
    setDraftThreadContext(draftId ?? threadRef, {
      branch: previousWorktreeSeed.branch,
      worktreePath: previousWorktreeSeed.worktreePath,
      envMode: "worktree",
      projectRef: activeProjectRef,
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      openBranchPicker: () => {
        // A new draft's branch control sits in its location panel, which must be open to anchor it.
        locationLineRef.current?.expand();
        branchSelectorRef.current?.open();
      },
      usePreviousWorktree: () => {
        if (!showGitControls || !canUsePreviousWorktree || !previousWorktreeSeed) return;
        onUsePreviousWorktree();
        onComposerFocusRequest?.();
      },
    }),
    [
      canUsePreviousWorktree,
      onComposerFocusRequest,
      onUsePreviousWorktree,
      previousWorktreeSeed,
      showGitControls,
    ],
  );

  const cloneTargets = useAddProjectTargets(activeProject, availableEnvironments);
  const addTargets = machineLocked ? [] : cloneTargets;
  const onAddToMachine = (targetEnvironmentId: EnvironmentId | null) =>
    openAddProjectToMachine({ projectRef: activeProjectRef, targetEnvironmentId });
  // A project on one machine still gets the picker when it can be added to another.
  const hasMultipleEnvironments = (availableEnvironments?.length ?? 0) > 1 || addTargets.length > 0;
  const showEnvironmentPicker =
    !machineLocked && hasMultipleEnvironments && onEnvironmentChange !== undefined;
  const activeEnvironmentOption =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  // Started threads get no handler but still show which machine they run on,
  // matching the strip visibility ChatView computes from the same inputs.
  const showEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });
  const [attachStrip, labelsOverflow] = useLabelsOverflow();
  const plainProjectBaseBranch = useWorktreeBaseBranch(activeProject ?? null);

  if (!activeProject) return null;

  const startsNewWorktree =
    showGitControls && effectiveEnvMode === "worktree" && activeWorktreePath === null;
  const offersRepositoryChoice =
    startsNewWorktree &&
    !isServerThread &&
    !envModeLocked &&
    (activeProject.trackedFolders?.length ?? 0) > 0;

  const runContextProps = {
    forceNewWorktree,
    offersWorkspaceModes: showGitControls,
    workspaceRoot: activeProject.workspaceRoot,
    autoEnvironmentLabel,
    onAutoEnvironment,
    envLocked,
    envModeLocked,
    environmentId,
    availableEnvironments,
    showEnvironmentPicker,
    showEnvironmentIndicator,
    onEnvironmentChange,
    effectiveEnvMode,
    activeWorktreePath,
    onEnvModeChange,
    previousWorktreeLabel,
    previousWorktreeBranch: previousWorktreeSeed?.branch ?? null,
    onUsePreviousWorktree,
    addTargets,
    onAddToMachine,
  } satisfies RunContextSelectorProps;

  if (layout === "panel") {
    const showMachine =
      activeEnvironmentOption !== null ||
      !!autoEnvironmentLabel ||
      showEnvironmentPicker ||
      (!envLocked && addTargets.length > 0);
    const showMachineRow = showMachine && (panelSection === "all" || panelSection === "machine");
    const showWorkspaceRow =
      (showGitControls || !showMachine || machineRowHidden) &&
      (panelSection === "all" || panelSection === "workspace");
    const showBranchRow = panelSection === "all" || panelSection === "branch";
    // Thread details hides a block only when it is `:empty`, so skip the wrapper too.
    if (!showMachineRow && !showWorkspaceRow && !showBranchRow) return null;
    return (
      <div className="flex w-full flex-col" data-thread-panel-run-context>
        {showMachineRow ? (
          <RunContextSelector
            {...runContextProps}
            mode="machine"
            badgeWorkspaceMode={badgeWorkspaceMode && showGitControls}
          />
        ) : null}
        {showWorkspaceRow ? <RunContextSelector {...runContextProps} mode="workspace" /> : null}
        {showBranchRow ? (
          <BranchToolbarBranchSelector
            displayMode="panel"
            forceNewWorktree={forceNewWorktree}
            className="w-full"
            environmentId={environmentId}
            threadId={threadId}
            {...(draftId ? { draftId } : {})}
            envLocked={envLocked}
            effectiveEnvModeOverride={effectiveEnvMode}
            {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
            {...(onActiveThreadBranchOverrideChange ? { onActiveThreadBranchOverrideChange } : {})}
            startFromOrigin={startFromOrigin}
            onStartFromOriginChange={onStartFromOriginChange}
            {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
            {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
            composerTarget={composerTarget}
          />
        ) : null}
      </div>
    );
  }

  const repositoriesControl = offersRepositoryChoice ? (
    <WorktreeRepositoriesControl
      project={activeProject}
      draftTarget={draftId ?? threadRef}
      offersBaseBranch={!showBranchControls}
    />
  ) : null;

  const renderBranchControl = (displayMode: "toolbar" | "sheet") => {
    if (!showGitControls) return null;
    if (!showBranchControls) {
      if (!startsNewWorktree) return null;
      return (
        <span
          className={
            displayMode === "sheet"
              ? "block px-1.75 py-1 text-xs"
              : "min-w-0 flex-initial truncate px-1.75 @xl/composer-surface:ml-auto"
          }
          data-composer-context-control
        >
          {plainProjectBaseBranch === ""
            ? m(msg("Each repository starts from its own default branch"))
            : m(
                msg`Repositories start from ${{ branch: plainProjectBaseBranch }} where they have it`,
              )}
        </span>
      );
    }
    return (
      <BranchToolbarBranchSelector
        forceNewWorktree={forceNewWorktree}
        ref={branchSelectorRef}
        displayMode={displayMode}
        className="min-w-0 flex-initial justify-end @xl/composer-surface:ml-auto"
        environmentId={environmentId}
        threadId={threadId}
        {...(draftId ? { draftId } : {})}
        envLocked={envLocked}
        effectiveEnvModeOverride={effectiveEnvMode}
        {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
        {...(onActiveThreadBranchOverrideChange ? { onActiveThreadBranchOverrideChange } : {})}
        startFromOrigin={startFromOrigin}
        onStartFromOriginChange={onStartFromOriginChange}
        {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
        {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
      />
    );
  };

  if (draftId && !isServerThread) {
    return (
      <DraftLocationLine
        key={draftId}
        ref={locationLineRef}
        environmentId={environmentId}
        draftId={draftId}
        projectName={activeProject.title}
        workspaceRoot={activeProject.workspaceRoot}
        previousWorktreePath={previousWorktreeSeed?.worktreePath ?? null}
        onUseProjectCheckout={() =>
          setDraftThreadContext(draftId, {
            worktreePath: null,
            branch: null,
            envMode: "local",
            projectRef: activeProjectRef,
          })
        }
        showGitControls={showGitControls}
        forceNewWorktree={forceNewWorktree}
        envLocked={envLocked}
        envModeLocked={envModeLocked}
        effectiveEnvMode={effectiveEnvMode}
        activeWorktreePath={activeWorktreePath}
        onEnvModeChange={onEnvModeChange}
        previousWorktreeLabel={previousWorktreeLabel}
        onUsePreviousWorktree={onUsePreviousWorktree}
        availableEnvironments={
          availableEnvironments ??
          (activeEnvironmentOption ? [activeEnvironmentOption] : EMPTY_ENVIRONMENT_OPTIONS)
        }
        autoEnvironmentLabel={autoEnvironmentLabel}
        onAutoEnvironment={onAutoEnvironment}
        onEnvironmentChange={showEnvironmentPicker ? onEnvironmentChange : undefined}
        environmentRoute={environmentRoute}
        addTargets={addTargets}
        onAddToMachine={onAddToMachine}
        branchSelector={renderBranchControl("sheet")}
        repositoriesControl={repositoriesControl}
        trailing={trailing}
        onComposerFocusRequest={onComposerFocusRequest}
      />
    );
  }

  return (
    <ComposerSurface.ContextStrip
      ref={attachStrip}
      data-compact={labelsOverflow ? "" : undefined}
      className={cn("gap-1 text-xs font-normal text-foreground/70 dark:text-muted-foreground")}
    >
      {showGitControls ? (
        <div className="contents @xl/composer-surface:hidden">
          <RunContextSelector {...runContextProps} />
        </div>
      ) : null}
      {showGitControls || showEnvironmentIndicator ? (
        <div
          className={cn(
            "min-h-7 min-w-10 items-center gap-1 sm:min-h-6",
            showGitControls ? "hidden @xl/composer-surface:flex" : "flex",
            "flex-1",
          )}
        >
          {showEnvironmentIndicator && availableEnvironments && (
            <>
              <BranchToolbarEnvironmentSelector
                autoEnvironmentLabel={autoEnvironmentLabel}
                onAutoEnvironment={onAutoEnvironment}
                envLocked={machineLocked}
                environmentId={environmentId}
                availableEnvironments={availableEnvironments}
                {...(showEnvironmentPicker ? { onEnvironmentChange } : {})}
                {...(addTargets.length > 0 ? { onAddToMachine: () => onAddToMachine(null) } : {})}
              />
              {showGitControls ? (
                <Separator
                  orientation="vertical"
                  className="mx-0.5 h-3.5!"
                  data-composer-context-control
                />
              ) : null}
            </>
          )}
          {showGitControls ? (
            <BranchToolbarEnvModeSelector
              forceNewWorktree={forceNewWorktree}
              envLocked={envModeLocked}
              effectiveEnvMode={effectiveEnvMode}
              activeWorktreePath={activeWorktreePath}
              onEnvModeChange={onEnvModeChange}
              previousWorktreeLabel={previousWorktreeLabel}
              previousWorktreeBranch={previousWorktreeSeed?.branch ?? null}
              onUsePreviousWorktree={onUsePreviousWorktree}
            />
          ) : null}
        </div>
      ) : null}

      {repositoriesControl}
      {renderBranchControl("toolbar")}
      {trailing}
    </ComposerSurface.ContextStrip>
  );
});
