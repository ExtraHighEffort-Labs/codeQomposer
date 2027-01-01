import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, plural, part, n, type M } from "gt-react";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { type EnvironmentId, type ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxActiveOrder,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  partitionThreadList,
  resolveOlderSettledScopes,
  canLeadThreadList,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import {
  activeSortKeys,
  sortActiveThreadsByOrderKey,
  sortSettledThreads,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  pinnedThreadsByGroup,
  threadGroupPinTargets,
} from "@t3tools/client-runtime/state/thread-groups";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  leadFor,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ContextMenuItem,
  type KeybindingCommand,
  type ScopedThreadRef,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";

import { ChevronDownIcon, PinIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  lazy,
  memo,
  Suspense,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  type AnyRouter,
  useParams,
  useRouter,
  type HistoryState,
  useMatches,
} from "@tanstack/react-router";
import { useStore } from "zustand";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import { groupIconColor } from "../projectIconColors";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isEditableFocused, isKeybindingCaptureTarget } from "../lib/editableFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  isSubfolderOfRepositoryGroup,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScope,
  filterSidebarProjectScopeKeysByEnvironment,
  resolveSidebarProjectScopeKey,
  getSidebarProjectSettingsKey,
  projectKeyToPath,
  sidebarTeamLabels,
  sidebarTeamNames,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useNewThreadForTarget } from "../hooks/useHandleNewThread";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { openAddProject } from "./AddProjectToMachineDialog";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigEnvironmentIds,
  useQuietThreadShells,
  readEnvironmentThreadGroupsEnabled,
  useAnyEnvironmentHiding,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects, projectIconFallbacksByKeyAtom } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { openScratchProjectDialog } from "./sidebar/scratchProjectDialogState";
import { openUsageDialog } from "./usage/usageDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import {
  buildDraftActionMenuItems,
  buildGroupMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  joinMenuGroups,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { popOutThread } from "../threadPopoutActions";
import {
  applySidebarThreadDrop,
  resolveThreadLastVisitedAt,
  groupSidebarThreadsByProject,
  showProjectFolder,
  splitTeamRowChats,
  recentProjectThreads,
  isNewEmptyProjectFolder,
  newProjectFolderEndsAt,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarGroupMove,
  threadGroupDestinations,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  resolveSidebarMoveTargets,
  sidebarListItemId,
  sidebarRowOrder,
  sidebarThreadKeyAtY,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { ProjectSymbol } from "./sidebar/ProjectSymbol";
import { ConversationDetails } from "./sidebar/ConversationDetails";
import { useConversationActions } from "./sidebar/ConversationActions";
import { ConversationArchive, useConversationArchive } from "./sidebar/ConversationArchive";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import {
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { reportThreadFailure, runThreadBatch, threadActionOutcome } from "./sidebar/threadBatch";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { blockConfirmationShortcut } from "../shortcuts/dispatcher";
import { TeamRoster } from "~/components/roles/TeamRoster";
import { sidebarTeamsAtom } from "~/state/roles";
import { SidebarContent, SidebarGroup, useSidebar } from "./ui/sidebar";
import { Button } from "./ui/button";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "./ThreadGroupDialog";
import {
  outlineGroupId,
  outlineSection,
  SidebarThreadGroup,
  useSidebarOutlines,
} from "./sidebar/SidebarThreadGroup";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { restoreFocusOnThreadReenter } from "../lib/terminalFocus";
import { SidebarProjectScopeMenu } from "./sidebar/SidebarProjectScopeMenu";
import { useSidebarEnvironmentFilterSummary } from "./sidebar/SidebarEnvironmentFilter";
import {
  ConversationSelection,
  type ConversationFilter,
  SidebarListHeading,
  SidebarThreadHeader,
} from "./sidebar/SidebarThreadHeader";
import { DraftId, useComposerDraftStore, usePromotingDraftThreadKeys } from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  activeSearchResultIndex,
  createSearchHighlight,
  SidebarRecentSearches,
  SidebarThreadSearchResults,
} from "./sidebar/SidebarSearchResults";
import {
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import { ComparisonRows } from "./chat/ComparisonLinks";
import {
  SidebarDraftBlock,
  useDraftMatches,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import { useAttentionItems } from "./sidebar/SidebarAttentionBlock";
import { useInboxReminders } from "./sidebar/InboxReminders";
import { inboxItemKey } from "./sidebar/InboxReminders.logic";
import { projectActivity, projectThreadTree } from "./sidebar/projectActivity.logic";
import {
  ProjectActivityStatus,
  ProjectPostcard,
  type ProjectRowRenderer,
  ProjectSelection,
} from "./sidebar/ProjectPostcard";
import { PostcardRequest } from "./sidebar/PostcardRequest";
import { openWorkTarget } from "./project/openWorkTarget";
import { SidebarRailNav } from "./sidebar/SidebarRailNav";
import { useResultsDrawer } from "./sidebar/useResultsDrawer";
import { sidebarFolderRowId } from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  ConversationDrawer,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

const scratchWorkspaceRootsAtom = Atom.make((get) => {
  const next = new Map(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) => [environmentId, config.scratchWorkspaceRoot ?? null] as const,
    ),
  );
  const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, string | null>>());
  return previous?.size === next.size && [...next].every(([id, root]) => previous.get(id) === root)
    ? previous
    : next;
}).pipe(Atom.withLabel("sidebar-scratch-workspace-roots"));

// Rows call the strategy only while dragging, so between drags one fixed strategy keeps them still.
const IDLE_SORTING_STRATEGY = () => null;

// A new strategy changes SortableContext's value, which re-renders every row. React Compiler can't
// memoize one built in the sidebar body from the derived drag order, but it memoizes one built here.
function SidebarSortableContext({
  children,
  items,
  dragging,
  enabled,
  settledOrder,
  settledExpanded,
  settledVisibleCount,
  routeThreadKey,
  snoozedThreadCount,
}: Required<
  Omit<Parameters<typeof createSidebarSortingStrategy>[0], "cardHeight" | "slimHeight">
> & {
  dragging: boolean;
  children: ReactNode;
}) {
  const strategy = dragging
    ? createSidebarSortingStrategy({
        items,
        enabled,
        settledOrder,
        settledExpanded,
        settledVisibleCount,
        routeThreadKey,
        snoozedThreadCount,
      })
    : IDLE_SORTING_STRATEGY;
  return (
    <SortableContext items={items.map(sidebarListItemId)} strategy={strategy}>
      {children}
    </SortableContext>
  );
}

type ThreadGroupOutline = Parameters<typeof SidebarThreadGroup>[0]["outline"];

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const FOLDED_FAMILIES = Schema.Array(Schema.String);
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];
const EMPTY_PROJECT_KEYS: readonly string[] = [];

const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();
const sortSettled = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  /** Set when the drop moves the thread to another group (`to`), or out of its group. */
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
};

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes and the Working shelf's exit grace depend on the clock, so the
  // precise snooze-wake tick and the inbox tracker's expiry version are inputs:
  // a new key repartitions without waking the root on every wall-clock minute.
  readonly clockKey: string;
}

function deriveSidebarReorderKeys(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly visibleThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly inboxReturnAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly draggableThreadKeys: ReadonlySet<string>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
}) {
  const pinnedKeysById = new Map(
    input.threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
  );
  const activeKeysById = new Map<string, string | null>(
    input.threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
  );
  for (const [thread, key] of activeSortKeys(
    input.activeThreads,
    input.workingShelfEnabled ? inboxActiveOrder(input.inboxReturnAt) : undefined,
    input.visibleThreads,
  )) {
    activeKeysById.set(threadShellKey(thread), key);
  }
  const reorderableKeys = new Set<string>();
  for (const key of input.draggableThreadKeys) {
    const ref = parseScopedThreadKey(key);
    if (ref !== null && input.operableEnvironments.has(ref.environmentId)) reorderableKeys.add(key);
  }
  return { pinnedKeysById, activeKeysById, reorderableKeys };
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

// Keep arrow-key navigation and route reveals above the sticky drawers.
function reserveDrawerSpace(drawers: HTMLLIElement) {
  const viewport = drawers.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (!viewport) return;
  const previous = viewport.style.scrollPaddingBottom;
  const stop = observeResize(drawers, ([entry]) => {
    if (entry)
      viewport.style.scrollPaddingBottom = `${entry.borderBoxSize[0]?.blockSize ?? drawers.offsetHeight}px`;
  });
  return () => {
    stop();
    viewport.style.scrollPaddingBottom = previous;
  };
}

function sidebarJumpLabels(
  orderedThreadKeys: readonly string[],
  keybindings: Parameters<typeof shortcutLabelForCommand>[0],
) {
  const mapping: Record<string, string> = {};
  for (const [index, threadKey] of orderedThreadKeys.entries()) {
    const jumpCommand = threadJumpCommandForIndex(index);
    if (!jumpCommand) break;
    const label = shortcutLabelForCommand(keybindings, jumpCommand);
    if (label) mapping[threadKey] = label;
  }
  return mapping;
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function projectKeyOf(thread: Pick<SidebarThreadSummary, "environmentId" | "projectId">): string {
  return scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
}

const NO_DRAGGED_ORDER: readonly string[] = [];
function resolveDraggedSettledOrder(
  drag: { readonly activeKey: string; readonly occurredAt: string },
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  settledThreads: readonly EnvironmentThreadShell[],
) {
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDER;
  return sortSettledThreads([
    ...settledThreads.filter((candidate) => threadShellKey(candidate) !== drag.activeKey),
    applySidebarThreadDrop(thread, "settled", drag.occurredAt),
  ]).map(threadShellKey);
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

// Keep the full-list sort and drag sets independent of route reveals and shelf expansion.
function useSidebarThreadPartition(
  input: Omit<SidebarThreadPartitionInput, "clockKey">,
  // Wakes on rows the list's filter leaves out still move their totals.
  clockThreads: readonly EnvironmentThreadShell[],
) {
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(clockThreads);
  return partitionSidebarThreads({
    ...input,
    clockKey: `${snoozeWakeClock}:${inboxReturnsVersion}`,
  });
}

// Keep the unscoped group array and empty-folder predicate stable across route changes.
function useSidebarFolderOptions(input: {
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly scoped: readonly SidebarProjectSnapshot[] | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projectByKey: Parameters<typeof isNewEmptyProjectFolder>[1];
  readonly draftProjectKeys: readonly string[];
  readonly filter: ConversationFilter;
}) {
  const { groups, scoped, threads, projectByKey, draftProjectKeys, filter } = input;
  const draftsByProject = new Map<string, number>();
  for (const key of draftProjectKeys) draftsByProject.set(key, (draftsByProject.get(key) ?? 0) + 1);
  // The clock moves when a project stops being new, so the list does not render every minute.
  const newFolderClock = useSnoozeWakeClock(
    [...projectByKey.values()].map((project) => ({
      snoozedUntil: newProjectFolderEndsAt(project.createdAt),
    })),
  );
  const projectsWithConversations = new Set(
    threads.map((thread) => `${thread.environmentId}:${thread.projectId}`),
  );
  const isNewProjectFolder = (group: SidebarProjectSnapshot) =>
    isNewEmptyProjectFolder(group, projectByKey, projectsWithConversations, newFolderClock);
  return {
    // An archived project keeps a folder for its active threads, below the rest.
    folderGroups: scoped ?? [...pickableProjectGroups(groups), ...groups.filter((g) => g.archived)],
    isNewProjectFolder,
    projectsWithConversations,
    draftsByProject,
    keepEmptyFolders: (group: SidebarProjectSnapshot) =>
      filter === "all" &&
      (scoped !== null ||
        (group.pinned && !group.archived) ||
        group.memberProjectRefs.some((ref) =>
          draftsByProject.has(`${ref.environmentId}:${ref.projectId}`),
        ) ||
        isNewProjectFolder(group)),
  };
}

function useProjectActivity(
  threads: readonly EnvironmentThreadShell[],
  scope: ReadonlySet<string> | null,
) {
  const attention = useAttentionItems(threads);
  const reminders = useInboxReminders();
  return projectActivity(
    threads,
    reminders.hasReminders
      ? attention.filter((item) => !reminders.until(inboxItemKey(item)))
      : attention,
    scope,
  );
}

// Route reveals change the short lists independently of the project and family trees.
function useProjectRecents(
  folderTrees:
    | readonly {
        folder: {
          group: SidebarProjectSnapshot;
          threads: EnvironmentThreadShell[];
          pinned: boolean;
        };
        chats: readonly EnvironmentThreadShell[];
        threadCount: number;
        normal: readonly EnvironmentThreadShell[];
        older: readonly EnvironmentThreadShell[];
        collapsed: boolean;
        family: ReturnType<typeof projectThreadTree> | null;
      }[]
    | undefined,
  routeRowThreadKey: string | null,
  keepEmpty: (group: SidebarProjectSnapshot) => boolean,
) {
  const [expandedRecents, setExpandedRecents] = useState<ReadonlySet<string>>(new Set());
  const projectFolders =
    folderTrees
      ?.filter(({ folder }) => showProjectFolder(folder, keepEmpty))
      .map(({ folder, collapsed, family, normal, older, chats, threadCount }) => {
        const rows = family?.rows ?? chats;
        const recent =
          family &&
          normal !== rows &&
          routeRowThreadKey !== null &&
          !normal.some((t) => threadShellKey(t) === routeRowThreadKey) &&
          rows.some((t) => threadShellKey(t) === routeRowThreadKey)
            ? recentProjectThreads(rows, family.parentById, routeRowThreadKey)
            : normal;
        const showingAll = expandedRecents.has(folder.group.projectKey);
        const threads = collapsed
          ? routeThreadOnly(rows, routeRowThreadKey)
          : showingAll
            ? rows
            : recent;
        return {
          group: folder.group,
          collapsed,
          family,
          showingAll,
          moreCount: rows.length - recent.length,
          threadCount,
          recent,
          threads,
          // Keep other folded projects stable while revealing the open thread.
          hiddenThreads: collapsed
            ? threads.length
              ? rows.filter((thread) => thread !== threads[0])
              : rows
            : showingAll
              ? EMPTY_THREADS
              : recent === normal
                ? older
                : rows.filter((thread) => !recent.includes(thread)),
        };
      }) ?? null;
  return {
    projectFolders,
    toggleProjectRecents: (key: string) =>
      setExpandedRecents((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  // Every thread before the list's filter, for the parked totals.
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  readonly teamKeys: string;
  /** Team rows are on screen, each standing for all of a role's chats. */
  readonly teamRows: boolean;
  readonly pinExpanded: boolean;
  readonly filtering: boolean;
  readonly activityFilter: "attention" | "working" | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  // Folders already separate the work, so boring mode has no Working shelf.
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
  const partition = useSidebarThreadPartition(
    {
      threads,
      scopedProjectKeys,
      delegatedUnderParent,
      serverConfigs,
      connectedEnvironmentIds,
      optimisticDrop,
      workingShelfEnabled,
      sortActiveBySend: folderGroups !== null,
    },
    input.allThreads,
  );
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const [foldedActivity, setFoldedActivity] = useState<ReadonlySet<string>>(new Set());
  const { activityFilter } = input;
  const activeThreads = activityFilter ? threads : partition.activeThreads;
  const workingThreads = activityFilter ? EMPTY_THREADS : partition.workingThreads;
  const snoozedThreads = activityFilter ? EMPTY_THREADS : partition.snoozedThreads;
  const allSettled = activityFilter ? EMPTY_THREADS : partition.settledThreads;
  const allPins = activityFilter ? EMPTY_THREADS : partition.pinnedThreads;
  const folderRows =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(folderGroups, activeThreads, allPins);
  const teams = useAtomValue(sidebarTeamsAtom(input.teamKeys));
  const teamProjects = new Set(
    input.teamRows
      ? folderRows
          ?.filter((folder) => showProjectFolder(folder, keepEmpty))
          .flatMap(({ group }) => group.memberProjectRefs.map(scopedProjectKey))
      : undefined,
  );
  const teamRowRole = (thread: EnvironmentThreadShell) => {
    const role = teams.byThread(thread);
    return role && !role.archived && teamProjects.has(projectKeyOf(thread)) ? role : undefined;
  };
  const inTeamRow = (thread: EnvironmentThreadShell) => teamRowRole(thread) !== undefined;
  const settledThreads = allSettled.some(inTeamRow)
    ? allSettled.filter((thread) => !inTeamRow(thread))
    : allSettled;
  const routeThread = routeThreadOnly(threads, routeRowThreadKey)[0];
  const roleChatProject = routeThread && inTeamRow(routeThread) ? projectKeyOf(routeThread) : null;
  // The Team row already marks an open role chat, so a closed shelf does not reveal it again.
  const revealThreadKey = roleChatProject === null ? routeRowThreadKey : null;
  const shelfRouteThreadKey = revealThreadKey === departingThreadKey ? null : revealThreadKey;
  const pinnedThreads = input.pinExpanded ? allPins : routeThreadOnly(allPins, revealThreadKey);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys,
    }),
    // A closed or absent drawer reads no pages; a filtered list shows it only for its own rows.
    expanded:
      !activityFilter && settledShelfExpanded && (!input.filtering || settledThreads.length > 0),
    visibleCount: settledVisibleCount,
  });
  // An activity tab lists no parked rows, but its links to them keep their totals.
  const parked = activityFilter
    ? partitionThreadList({
        threads: input.allThreads,
        now: partition.snoozeNow,
        scopedProjectKeys,
        delegatedUnderParent,
      })
    : null;
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    workingRouteThreadKey: routeRowThreadKey,
    parkedRouteThreadKey: shelfRouteThreadKey,
    settledLimit: settledVisibleCount,
    isListedSettled: olderSettledShelf.isListed,
    unloadedSettledCount: input.filtering
      ? 0
      : olderSettledShelf.unloadedCount(partition.visibleThreads),
  });
  // An open list shows a pinned or snoozed role chat as its own row, which takes the highlight.
  const routeHasOwnRow =
    routeRowThreadKey !== null &&
    [...pinnedThreads, ...shelves.visibleSnoozedThreads].some(
      (thread) => threadShellKey(thread) === routeRowThreadKey,
    );
  const openTeamProject = routeHasOwnRow ? null : roleChatProject;
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    shelves.listedSettledThreads,
  );
  const {
    settledCount,
    hiddenSettledCount,
    visibleSettledThreads,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
  const hidingTags = useAnyEnvironmentHiding();
  const unloadedInTotal = parked
    ? olderSettledShelf.unloadedCount(parked.visibleThreads)
    : settledCount - settledThreads.length;
  const [closedFamilies, setClosedFamilies] = useLocalStorage(
    "cq:sidebar:closed-families",
    [],
    FOLDED_FAMILIES,
  );
  const familyRevealKey = closedFamilies.length > 0 ? routeRowThreadKey : null;
  const foldedFamilies = new Set(closedFamilies);
  const isCollapsed = (group: SidebarProjectSnapshot) =>
    activityFilter
      ? foldedActivity.has(`${activityFilter}:${group.projectKey}`)
      : !resolveProjectExpanded(projectExpandedById, sidebarFolderExpansionKeys(group));
  const folderTrees = folderRows?.map((folder) => {
    const collapsed = isCollapsed(folder.group);
    const { chats, roleCount } = splitTeamRowChats(folder.threads, teamRowRole);
    const threadCount = chats.length + roleCount;
    const family =
      !activityFilter && !collapsed
        ? projectThreadTree(chats, foldedFamilies, familyRevealKey)
        : null;
    const rows = family?.rows ?? chats;
    const normal =
      family && !input.filtering
        ? recentProjectThreads(family.rows, family.parentById, null)
        : rows;
    const older = normal === rows ? EMPTY_THREADS : rows.filter((t) => !normal.includes(t));
    return { folder, collapsed, family, normal, older, chats, threadCount };
  });
  const { projectFolders, toggleProjectRecents } = useProjectRecents(
    folderTrees,
    routeRowThreadKey,
    keepEmpty,
  );
  const orderedThreads = [
    ...pinnedThreads,
    ...(projectFolders?.flatMap((folder) => folder.threads) ?? activeThreads),
    ...visibleWorkingThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [allSettled, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    draggableThreadKeys: partition.draggableThreadKeys,
    visibleThreads: partition.visibleThreads,
    inboxReturnAt: partition.inboxReturnAt,
    workingShelfEnabled,
    snoozeNow: partition.snoozeNow,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    pinnedThreads,
    pinCount: allPins.length,
    visibleSettledThreads,
    searchableThreads:
      optimisticDrop === null && !activityFilter
        ? partition.searchableThreads
        : [...allPins, ...activeThreads, ...workingThreads, ...snoozedThreads, ...allSettled],
    settledVisibleCount,
    settledCount,
    snoozedTotal: parked ? parked.snoozedThreads.length : snoozedThreads.length,
    // A thread not loaded yet may be one a tag filter hides, so a total that needs it is unknown.
    settledTotal:
      hidingTags && unloadedInTotal > 0
        ? null
        : (parked?.settledThreads ?? settledThreads).length + unloadedInTotal,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    teams,
    openTeamProject,
    routeHasOwnRow,
    projectFolders,
    toggleProjectRecents,
    foldedFamilies,
    toggleFamily: (id: string) =>
      setClosedFamilies((previous) =>
        previous.includes(id) ? previous.filter((key) => key !== id) : [...previous, id],
      ),
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      if (activityFilter) {
        const id = `${activityFilter}:${group.projectKey}`;
        setFoldedActivity((current) => {
          const next = new Set(current);
          if (!next.delete(id)) next.add(id);
          return next;
        });
        return;
      }
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads,
    now: preciseNow,
    scopedProjectKeys,
    delegatedUnderParent,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    sortSettled,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) {
              // A drop can pin a member of the thread's group. Hold it in Pinned until that lands.
              const orderKey = optimisticDrop.assignedKeys.get(threadKey);
              return optimisticDrop.section === "pinned" &&
                orderKey !== undefined &&
                thread.pinnedAt == null
                ? {
                    section: "pinned",
                    thread: {
                      ...thread,
                      pinnedAt: optimisticDrop.occurredAt,
                      pinOrderKey: orderKey,
                    },
                  }
                : null;
            }
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const grouped = optimisticDrop.group
              ? { ...projected, group: optimisticDrop.group.to }
              : projected;
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && !grouped.group && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? grouped
                : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  // Folders list arranged threads below the ones they sort by send time.
  const activeThreads = sortActiveBySend
    ? [
        ...partition.activeThreads.filter((thread) => thread.activeOrderKey == null),
        ...sortActiveThreadsByOrderKey(
          partition.activeThreads.filter((thread) => thread.activeOrderKey != null),
        ),
      ]
    : partition.activeThreads;
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? activeThreads
        : orderItemsByPreferredIds({
            items: activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    visibleThreads: partition.visibleThreads,
    searchableThreads: partition.searchableThreads,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  // The group write goes last, so the drop holds its place until that write lands.
  // With thread groups off the shells list no group, so the write could never show here.
  if (
    optimisticDrop.group &&
    (thread.group?.id ?? null) === optimisticDrop.group.from &&
    readEnvironmentThreadGroupsEnabled(thread.environmentId)
  )
    return false;
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const orderKeyFor = (key: string) => {
    const row = canonicalByKey.get(key);
    return (optimisticDrop.section === "pinned" ? row?.pinOrderKey : row?.activeOrderKey) ?? null;
  };
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = orderKeyFor(threadKey);
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => heldKeys.has(threadKey) && orderKeyFor(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// A list filtered inside the sidebar itself is new on every render, which sorts every thread again.
function useShownConnectedEnvironmentIds(excludedEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const connected = useConnectedEnvironmentIds();
  return excludedEnvironmentIds.size === 0
    ? connected
    : connected.filter((id) => !excludedEnvironmentIds.has(id));
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups(excludedEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const allServerConfigs = useServerConfigEnvironmentIds();
  const serverConfigs =
    excludedEnvironmentIds.size === 0
      ? allServerConfigs
      : new Set([...allServerConfigs].filter((id) => !excludedEnvironmentIds.has(id)));
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectFoldersEnabled = useClientSettings((s) => s.projectFoldersEnabled);
  const sortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const projectGroups = useOrderWhileOpen(
    useSidebarProjectGroups(excludedEnvironmentIds),
    (group) => `${sortOrder}:${group.projectKey}`,
    projectFoldersEnabled && sortOrder !== "manual",
  );
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const projectIconFallbacksByKey = useAtomValue(projectIconFallbacksByKeyAtom(groupingSettings));
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map<string, string>(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => {
        const key = `${ref.environmentId}:${ref.projectId}` as const;
        const project = projectByKey.get(key);
        return [
          key,
          project && isSubfolderOfRepositoryGroup(group.projectKey, project)
            ? project.title
            : group.displayName,
        ] as const;
      }),
    ),
  );
  const scopeGroups = pickableProjectGroups(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const {
    projectScopeKeys: chosenProjectScopeKeys,
    projectGroups: chosenProjectGroups,
    scopedProjectKeys: chosenScopeProjectKeys,
  } = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: groupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  });
  return {
    scopeGroups,
    persistedProjectScopeKeys,
    chosenProjectGroups,
    chosenProjectScopeKeys,
    chosenScopeProjectKeys,
    allProjectSnapshotsReady,
    projectGroupingSettings: groupingSettings,
    environments,
    projects,
    serverConfigs,
    projectGroups,
    projectFoldersEnabled,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  };
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

const IllustrationDialog = lazy(() => import("./sidebar/IllustrationDialog"));
const ProjectRemovalReview = lazy(() => import("./settings/ProjectRemovalReview"));

export default function Sidebar({
  routeReveal,
  railHost = null,
}: {
  routeReveal: SidebarRouteReveal;
  /** The desktop rail stays mounted when the conversation list opens. */
  railHost?: HTMLElement | null;
}) {
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const { shownTarget } = useShownThreadRouteTarget();
  return (
    <SidebarContents
      routeReveal={routeReveal}
      railHost={railHost}
      routeTarget={shownTarget}
      isMobile={isMobile}
      setOpen={setOpen}
      setOpenMobile={setOpenMobile}
    />
  );
}

// Compact and modal pages can change the rail without changing the list. Rebuilding
// the sortable context makes every mounted row look up its index again.
const SidebarContents = memo(function SidebarContents({
  routeReveal,
  railHost,
  routeTarget,
  isMobile,
  setOpen,
  setOpenMobile,
}: Pick<ReturnType<typeof useSidebar>, "isMobile" | "setOpen" | "setOpenMobile"> & {
  routeReveal: SidebarRouteReveal;
  railHost: HTMLElement | null;
  routeTarget: ThreadRouteTarget | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excludedEnvironmentIds = new Set(excludedIds);
  const hasEnvironmentFilter = excludedEnvironmentIds.size > 0;
  const {
    environments,
    projects,
    serverConfigs,
    projectGroups,
    projectFoldersEnabled,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    scopeGroups,
    persistedProjectScopeKeys,
    chosenProjectGroups,
    chosenProjectScopeKeys,
    chosenScopeProjectKeys,
    allProjectSnapshotsReady,
    projectGroupingSettings,
    projectIconFallbacksByKey,
  } = useSidebarLookups(excludedEnvironmentIds);
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const composerRef = useComposerHandleContext();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    requestThreadsUnpinConfirmation,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    markThreadUnreadWithResult,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const setThreadGroup = useOrchestrationCommand(threadEnvironment.setGroup, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const groupTintEnabled = useClientSettings((settings) => settings.sidebarThreadGroupTint);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useNewThreadForTarget(routeTarget);
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useMarkThreadVisited();
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread =
    routeTarget?.kind === "draft" ? newThreadContext.activeDraftThread : null;
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const threadSearchButtonRef = useRef<HTMLButtonElement>(null);
  const { showActions, actionsDialog } = useConversationActions();
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [illustrationKey, setIllustrationKey] = useState<string | null>(null);
  const illustratingProject = illustrationKey
    ? projectGroups.find((group) => group.projectKey === illustrationKey)
    : undefined;
  const [removingProjectKey, setRemovingProjectKey] = useState<string | null>(null);
  const removingProject = removingProjectKey
    ? projectGroups.find((group) => group.projectKey === removingProjectKey)
    : null;
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const selecting = useThreadSelectionStore((s) => s.selecting);
  const startSelection = useThreadSelectionStore((s) => s.startSelection);
  const selectedKeys = useThreadSelectionStore((s) => s.selectedThreadKeys);
  const selectionMode = selecting || selectedKeys.size > 0;
  const [archiveExpanded, setArchiveExpanded] = useLocalStorage(
    "cq:sidebar:archive",
    false,
    Schema.Boolean,
  );
  const [pinExpanded, setPinExpanded] = useLocalStorage("cq:sidebar:pins", true, Schema.Boolean);
  const clearSearchHistoryRef = useRef<HTMLButtonElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const recentSearches = useSearchQueryHistoryStore((state) => state.queries);
  const [searchHighlight] = useState(createSearchHighlight);
  const isSearchHighlightMoved = useStore(searchHighlight, ({ key }) => key !== null);
  const [lostSearchHighlightKey, setLostSearchHighlightKey] = useState<string | null>(null);
  const clearSearchHighlight = () => searchHighlight.setState({ key: null, scrollIntoView: true });
  const connectedEnvironmentIds = useShownConnectedEnvironmentIds(excludedEnvironmentIds);
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const filterPositions = useRef(new Map<ConversationFilter, number>());
  const closeRecentSearches = () => {
    setSearchFocused(false);
    if (threadSearchQuery.trim() === "") clearSearchHighlight();
  };
  const changeFilter = (next: ConversationFilter) => {
    closeRecentSearches();
    if (next === filter) return;
    const viewport = sidebarContentRef.current?.closest("[data-slot=scroll-area-viewport]");
    if (viewport) filterPositions.current.set(filter, viewport.scrollTop);
    clearSelection();
    setFilter(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore the viewport only when switching between lists, never during a streamed update
  useLayoutEffect(() => {
    const top = filterPositions.current.get(filter);
    if (filterPositions.current.size) {
      sidebarContentRef.current
        ?.closest("[data-slot=scroll-area-viewport]")
        ?.scrollTo({ top: top ?? 0 });
    }
  }, [filter]);
  const dragLabelOffsetRef = useRef(0);
  const dragCarriedRef = useRef<{ height: number; contentHeight: number } | null>(null);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    /** The group the dragged thread would join or stay in. */
    readonly targetGroup: string | null;
    readonly contextDrag: boolean;
    /** How far drop hints and a row turning into a card can reach past the list end. */
    readonly reach: number;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const folderMoveRowRef = useRef<HTMLElement | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const showAddProject = useStableCallback(() => {
    if (isMobile) setOpenMobile(false);
    openAddProject();
  });
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    clearSelection();
    filterPositions.current.clear();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const showRecentSearches = searchFocused && !isSearchingThreads && recentSearches.length > 0;
  const showThreadList = !isSearchingThreads && !showRecentSearches;
  const allThreads = useQuietThreadShells(isSearchingThreads);
  const threads =
    excludedEnvironmentIds.size === 0
      ? allThreads
      : allThreads.filter((thread) => !excludedEnvironmentIds.has(thread.environmentId));
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const projectedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const visited = useUiStateStore((s) => (filter === "unread" ? s.threadLastVisitedAtById : null));
  const overviewProject = useParams({ strict: false, select: (params) => params.projectKey });
  const routeRowThreadRef =
    routeThreadRef && resolveListedAncestorThreadRef(routeThreadRef, threads);
  const routeRowThreadKey = routeRowThreadRef && scopedThreadKey(routeRowThreadRef);
  const showDrafts = filter === "all" || filter === "draft";
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: !showThreadList,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = JSON.stringify([projectScopeKeys, excludedIds]);
  const changeEnvironmentFilter = useStableCallback((next: ReadonlySet<EnvironmentId>) => {
    const keys = filterSidebarProjectScopeKeysByEnvironment({
      groups: projectGroups,
      environmentIds: environments.map((environment) => environment.environmentId),
      keys: persistedProjectScopeKeys,
      settings: projectGroupingSettings,
      excludedEnvironmentIds: next,
    });
    clearSelection();
    clearSearchHighlight();
    scrollSidebarToTop(sidebarContentRef.current);
    useUiStateStore.setState({
      sidebarExcludedEnvironmentIds: [...next],
      sidebarProjectScopeKeys: [...keys],
    });
  });
  const toggleProjectScopeKey = useStableCallback((key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? persistedProjectScopeKeys.filter(
            (candidate) =>
              resolveSidebarProjectScopeKey({
                groups: projectGroups,
                key: candidate,
                settings: projectGroupingSettings,
              }) !== key,
          )
        : [...persistedProjectScopeKeys, key],
    ),
  );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const scratchWorkspaceRoots = useAtomValue(scratchWorkspaceRootsAtom);
  const scratchMachineLabelFor = (
    thread: Pick<SidebarThreadSummary, "environmentId" | "projectId">,
  ) => {
    if (!showProjectEnvironments) return null;
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (!project || !isScratchProject(project, scratchWorkspaceRoots.get(thread.environmentId))) {
      return null;
    }
    return environmentLabelById.get(thread.environmentId) ?? null;
  };
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const activity = useProjectActivity(projectedThreads, scopedProjectKeys);
  const activityFilter = filter === "working" || filter === "attention" ? filter : null;
  const listedThreads = activityFilter
    ? activity[activityFilter]
    : filter === "draft"
      ? EMPTY_THREADS
      : filter === "unread"
        ? projectedThreads.filter((t) =>
            hasUnseenCompletion({
              ...t,
              lastVisitedAt: resolveThreadLastVisitedAt(
                t.lastVisitedAt,
                visited?.[threadShellKey(t)],
              ),
            }),
          )
        : projectedThreads;
  const archive = useConversationArchive({
    expanded: archiveExpanded,
    scopedProjectKeys,
    query: threadSearchQuery,
    projectGroups,
    excludedEnvironmentIds,
  });
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          connectedEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const threadSearch = useThreadSearch(connectedEnvironmentIds, threadSearchQuery, {
    ...(scopedProjectGroups.length === 0
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(scopedProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const scopedDrafts = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
    excludedEnvironmentIds,
  );
  const draftIds = showDrafts ? scopedDrafts.draftIds : EMPTY_DRAFT_IDS;
  const draftProjectKeys = showDrafts ? scopedDrafts.draftProjectKeys : EMPTY_PROJECT_KEYS;
  const visibleDraftSessionCount = draftProjectKeys.length;
  const {
    folderGroups,
    keepEmptyFolders,
    isNewProjectFolder,
    draftsByProject,
    projectsWithConversations,
  } = useSidebarFolderOptions({
    groups: projectGroups,
    scoped: scopedProjectGroups.length === 0 ? null : scopedProjectGroups,
    threads,
    projectByKey,
    draftProjectKeys,
    filter,
  });
  const activeDraftKey = useComposerDraftStore((store) => {
    const session = routeDraftIdForRows && store.draftThreadsByThreadKey[routeDraftIdForRows];
    return session && session.promotedTo == null
      ? `${session.environmentId}:${session.projectId}`
      : null;
  });

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/settings/projects",
        search: {
          project: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
          machine: undefined,
        },
      });
    },
  );
  const openProjectOverview = useStableCallback((projectGroup: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(projectGroup.projectKey) },
    });
  });
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const [draggedProjectKey, setDraggedProjectKey] = useState<string | null>(null);
  const draggedProject =
    draggedProjectKey === null
      ? undefined
      : projectGroups.find((group) => group.projectKey === draggedProjectKey);
  const dropProject = useStableCallback((target: SidebarProjectSnapshot) => {
    if (!draggedProject) return;
    useUiStateStore
      .getState()
      .reorderProjects(
        projectGroups,
        projectGroups.indexOf(draggedProject),
        projectGroups.indexOf(target),
      );
    setDraggedProjectKey(null);
  });
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(readNewThreadProjectRef(scopeProjectRef(target.environmentId, target.id)));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
      custom = false,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const scoped = projectScopeKeys.length === 1 && projectScopeKeys[0] === group.projectKey;
        const items: ContextMenuItem[] = [
          { id: "project-overview", label: gt`Project overview` },
          { id: "new-thread", label: gt`New thread` },
          ...(canPinProject(group)
            ? [
                group.pinned
                  ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                  : { id: "pin", label: gt`Pin project`, icon: "pin" },
              ]
            : []),
          ...(!group.archived
            ? [
                {
                  id: "filter-by-project",
                  label: scoped ? gt`Show all projects` : gt`Only this project`,
                },
              ]
            : []),
          {
            id: "copy-path",
            label: custom ? gt`Copy folder path` : gt`Copy path`,
            separatorBefore: true,
            ...(custom ? { detail: group.workspaceRoot } : {}),
          },
          ...(!group.isScratch && !group.archived
            ? [{ id: "illustration", label: gt`Change illustration…` }]
            : []),
          { id: "project-settings", label: gt`Project settings`, icon: "settings" },
          { id: "delete", label: gt`Delete project…`, destructive: true, separatorBefore: true },
        ];
        const clicked = await settlePromise(() =>
          custom
            ? showActions(items, position, {
                kind: "project",
                title: group.displayName,
                subtitle: environmentLabelById.get(group.environmentId) ?? group.workspaceRoot,
                icon: <ProjectSymbol project={group} size={28} />,
              })
            : api.contextMenu.show(items, position, source),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-overview":
            openProjectOverview(group);
            return;
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "filter-by-project":
            setProjectScopeKeys(scoped ? [] : [group.projectKey]);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "illustration":
            setIllustrationKey(group.projectKey);
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
          case "delete":
            setRemovingProjectKey(group.projectKey);
            return;
        }
      })();
    },
  );

  const showTeams = showThreadList && !selectionMode && filter === "all" && projectFoldersEnabled;
  const teamKeys = folderGroups
    .filter(
      (group) =>
        keepEmptyFolders(group) ||
        group.memberProjectRefs.some((ref) => projectsWithConversations.has(scopedProjectKey(ref))),
    )
    .flatMap((group) =>
      group.memberProjects
        .filter(
          (project) => !isScratchProject(project, scratchWorkspaceRoots.get(project.environmentId)),
        )
        .map((project) => scopedProjectKey(scopeProjectRef(project.environmentId, project.id))),
    )
    .join("\n");
  const {
    teams,
    openTeamProject,
    routeHasOwnRow,
    pinnedThreads,
    pinCount,
    visibleSettledThreads,
    draggableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    visibleThreads,
    inboxReturnAt,
    workingShelfEnabled,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    snoozedTotal,
    settledTotal,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    toggleProjectRecents,
    foldedFamilies,
    toggleFamily,
    toggleProjectFolder,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: allOrderedThreadKeys,
    threadByKey,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreads,
    allThreads: projectedThreads,
    pinExpanded,
    filtering: filter !== "all",
    activityFilter,
    delegatedUnderParent,
    routeRowThreadKey: activityFilter ? routeThreadKey : routeRowThreadKey,
    departingThreadKey,
    teamKeys,
    // Selecting hides Team, so its chats join the list and can be selected too.
    teamRows: filter === "all" && projectFoldersEnabled && !selectionMode,
    folderGroups: projectFoldersEnabled || activityFilter ? folderGroups : null,
    keepEmptyFolders,
  });

  const onToggleProject = useStableCallback((group: SidebarProjectSnapshot) => {
    const folder = projectFolders?.find((row) => row.group.projectKey === group.projectKey);
    if (folder && !folder.collapsed) removeFromSelection(folder.threads.map(threadShellKey));
    toggleProjectFolder(group);
  });

  const onToggleRecents = useStableCallback((key: string) => {
    if (selectionMode) {
      const folder = projectFolders?.find((item) => item.group.projectKey === key);
      if (folder?.showingAll) {
        const kept = new Set(folder.recent.map(threadShellKey));
        removeFromSelection(folder.threads.map(threadShellKey).filter((id) => !kept.has(id)));
      }
    }
    toggleProjectRecents(key);
  });

  const setThreadGroups = useSetThreadGroups();
  const { outlines, groupOutlines, groupOutlinesByGroup, toggleGroup, orderedThreadKeys } =
    useSidebarOutlines({
      sections: [
        ["pinned", pinExpanded ? pinnedThreads : []],
        ["active", projectFolders === null ? activeThreads : []],
        ["working", workingShelfExpanded ? visibleWorkingThreads : []],
        ["snoozed", snoozedShelfExpanded ? visibleSnoozedThreads : []],
        ["settled", settledShelfExpanded ? renderedSettledThreads : []],
      ],
      routeKey: routeRowThreadKey,
      threadKeys: allOrderedThreadKeys,
      settledThreads,
      loadedThreads: threads,
    });
  const pinnedByGroup = pinnedThreadsByGroup(threads);
  const groupPinTargets = (outline: ThreadGroupOutline) =>
    threadGroupPinTargets(
      { section: outline.section, groupId: outline.group.id },
      outline.members,
      pinnedByGroup,
    );
  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    return project && !project.isScratch ? project.title : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const searchSubjectOf = (key: string) => {
    const thread = threadByMatchKey?.get(key);
    return thread
      ? threadSearchSubject(
          thread,
          searchProjectTitleOf(thread),
          searchEnvironmentLabelOf?.(thread),
        )
      : undefined;
  };
  // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
  const searchRankedAt = Date.now();
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => searchSubjectOf(threadSearchMatchKey(match)),
          foldSearchQuery(threadSearchQuery),
          searchRankedAt,
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    {
      locked: isSearchHighlightMoved || threadSearch.isSettled,
      canLead: (key) =>
        canLeadThreadList({
          match: serverMatchByKey.get(key),
          subject: searchSubjectOf(key),
          openThreadKey: routeRowThreadKey,
          query: threadSearch.query,
          now: searchRankedAt,
        }),
    },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const leadKey = leadFor(messageOrder, threadSearchQuery);
  const { results: threadSearchResults, contentMatches: threadContentResults } = searchThreadList(
    searchCandidates,
    threadSearchQuery,
    new Map(messageOrder.keys.map((key) => [key, { leads: key === leadKey }])),
    undefined,
    {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
      titleLimit: 50,
    },
  );
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const searchResultKeys = showRecentSearches
    ? recentSearches
    : threadSearchResults.map(threadShellKey);

  // Reads the highlight without following it, so a move does not render the sidebar.
  const missingSearchHighlightKey = useStore(searchHighlight, ({ key }) =>
    key === null || searchResultKeys.includes(key) ? null : key,
  );
  if (missingSearchHighlightKey !== null && missingSearchHighlightKey !== lostSearchHighlightKey) {
    setLostSearchHighlightKey(missingSearchHighlightKey);
  }
  const readActiveSearchResultIndex = () =>
    activeSearchResultIndex(searchResultKeys, searchHighlight.getState().key, showRecentSearches);
  const highlightSearchResult = (index: number, isKeyboard: boolean) => {
    // Setting the same null again can still render the sidebar once.
    if (lostSearchHighlightKey !== null) setLostSearchHighlightKey(null);
    searchHighlight.setState({
      key: searchResultKeys[index] ?? null,
      isKeyboard,
      scrollIntoView: isKeyboard,
    });
  };
  const highlightHoveredSearchResult = useStableCallback((index: number) => {
    if (readActiveSearchResultIndex() !== index) highlightSearchResult(index, false);
  });

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  const settledSearchKeys = new Set(
    isSearchingThreads
      ? searchResultKeys.filter((key) => sectionByThreadKey.get(key) === "settled")
      : undefined,
  );
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);

  const orphanDraftKeys = new Set(
    draftProjectKeys.filter((key) => !projectDisplayNameByKey.has(key)),
  );
  const draftIdsIn = (scope: ReadonlySet<string>, currentOnly = false) =>
    draftIds.filter(
      (id, index) =>
        scope.has(draftProjectKeys[index]!) && (!currentOnly || id === routeDraftIdForRows),
    );
  const listedDraftIds =
    projectFolders === null || isSearchingThreads ? draftIds : draftIdsIn(orphanDraftKeys);
  const folderDraftIds = new Map(
    projectFolders?.map(({ group, collapsed }) => [
      group.projectKey,
      draftIdsIn(
        new Set(group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`)),
        collapsed,
      ),
    ]),
  );
  // Jumps and traversal follow the rows as they are drawn. Search shows other rows, so
  // drafts drop out while it is open.
  const draftIdByRowKey = new Map<string, DraftId>(
    showThreadList
      ? [...listedDraftIds, ...[...folderDraftIds.values()].flat()].map((id) => [`draft:${id}`, id])
      : [],
  );
  const orderedRowKeys = sidebarRowOrder({
    threadKeys: orderedThreadKeys,
    // A collapsed group draws no rows, so its hidden pins hold no place.
    pinnedCount: pinnedKeys.filter(
      (key) => key === routeRowThreadKey || !outlines.get(key)?.collapsed,
    ).length,
    listedDraftIds: showThreadList ? listedDraftIds : EMPTY_DRAFT_IDS,
    folders: showThreadList
      ? (projectFolders?.map((folder) => ({
          draftIds: folderDraftIds.get(folder.group.projectKey) ?? EMPTY_DRAFT_IDS,
          threadCount: folder.threads.length,
        })) ?? null)
      : null,
  });
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const jumpLabelByKey = showJumpHints ? sidebarJumpLabels(orderedRowKeys, keybindings) : null;
  const draftJumpLabelById = jumpLabelByKey
    ? new Map(
        [...draftIdByRowKey].flatMap(([rowKey, id]) => {
          const label = jumpLabelByKey[rowKey];
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const openThreadRoute = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    clearSelection();
    return openThreadRoute(threadRef, state);
  };

  const navigateToDraft = (draftId: DraftId, state?: HistoryState) => {
    if (isSearchingThreads) useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    setThreadSearchQuery("");
    clearSearchHighlight();
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/draft/$draftId",
      params: { draftId },
      ...(state ? { state } : {}),
    });
  };

  const handleFileDrop = useStableCallback(
    async (target: ScopedThreadRef | DraftId, files: File[]) => {
      const location =
        typeof target === "string"
          ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
          : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
      const landedBefore =
        router.buildLocation(location).pathname === router.state.location.pathname;
      if (landedBefore) {
        queuePendingFileDrop({ target, files });
        return;
      }

      // Hand files to the composer only once this drop's own history entry commits. Wait on that
      // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
      // and settles it early when a later navigation starts.
      const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
      const settled = Promise.withResolvers<void>();
      let queuedId: string | null = null;
      const unsubscribeCommit = router.history.subscribe(({ location }) => {
        if (location.state.sidebarFileDropId !== navigationId) return;
        if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
        settled.resolve();
      });
      const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
        if (state.sidebarFileDropId === navigationId) settled.resolve();
      });
      const state = { sidebarFileDropId: navigationId };
      const navigation =
        typeof target === "string"
          ? navigateToDraft(target, state)
          : navigateToThread(target, state);
      navigation.catch(() => {
        if (queuedId !== null) clearPendingFileDrop(queuedId);
        settled.resolve();
      });
      await settled.promise;
      unsubscribeCommit();
      unsubscribeBlocked();
    },
  );

  const changeThreadSearch = (query: string) => {
    setThreadSearchQuery(query);
    searchHighlight.setState({ key: null, isKeyboard: false, scrollIntoView: true });
  };
  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    changeThreadSearch("");
  };
  const selectThreadSearchResult = useStableCallback((thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  });
  const openThreadSearch = () => {
    flushSync(() => {
      if (!isMobile) setOpen(true);
      else setOpenMobile(true);
    });
    threadSearchInputRef.current?.focus({ preventScroll: true });
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (isSearchingThreads) {
        clearThreadSearch();
        return;
      }
      // The search button sits in the same header, so moving to it does not count as leaving.
      closeRecentSearches();
      if (threadSearchButtonRef.current) threadSearchButtonRef.current.focus();
      else event.currentTarget.blur();
      return;
    }
    const count = searchResultKeys.length;
    if (count === 0) {
      if (event.key === "Enter" && isSearchingThreads)
        useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
      return;
    }
    const activeIndex = readActiveSearchResultIndex();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = activeIndex < 0 && step < 0 ? 0 : activeIndex;
      highlightSearchResult((from + step + count) % count, true);
      return;
    }
    if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault();
      if (showRecentSearches) {
        changeThreadSearch(recentSearches[activeIndex]!);
        return;
      }
      const result = threadSearchResults[activeIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  // Opening running work also puts aside a right panel that would cover the chat.
  const openWorkingThread = (threadRef: ScopedThreadRef) =>
    void openWorkTarget(
      { environmentId: threadRef.environmentId, id: threadRef.threadId },
      navigateToThread,
    );
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick || (selectionMode && !event.shiftKey)) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (routeThreadKey === threadKey) {
      if (isTrailingDoubleClick(event.detail)) return;
      // Staying on the same route skips the usual thread-entry focus effect.
      if (event.detail === 1 && !isMobile && !window.matchMedia("(pointer: coarse)").matches) {
        const { terminalOpen } = selectThreadTerminalUiState(
          useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
          threadRef,
        );
        if (!terminalOpen) composerRef?.current?.focusAtEnd();
      }
    }
    if (activityFilter === "working") openWorkingThread(threadRef);
    else navigateToThread(threadRef);
    if (routeThreadKey !== threadKey) return;
    const doc = event.currentTarget.ownerDocument;
    restoreFocusOnThreadReenter(threadRef, doc);
    if (renamingThreadKey === threadKey) return;
    // Focus left the row, so its own F2 rename cannot see the key; honour F2 as the next key.
    const disarm = () => {
      doc.removeEventListener("keydown", onNextKey, true);
      doc.removeEventListener("pointerdown", disarm, true);
    };
    const onNextKey = (keyEvent: KeyboardEvent) => {
      disarm();
      const thread = threadByKeyRef.current.get(threadKey);
      if (keyEvent.key !== "F2" || keyEvent.defaultPrevented || !thread) return;
      // Focus may be back in a terminal, which must not also send F2 to its program.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      startThreadRename(threadRef, thread.title);
    };
    doc.addEventListener("keydown", onNextKey, true);
    doc.addEventListener("pointerdown", disarm, true);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const sections = sectionByThreadKeyRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            const section = sections.get(key);
            return thread &&
              section !== "settled" &&
              section !== "snoozed" &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    const navigate = coParkingKeys ? openThreadRoute : navigateToThread;
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigate(nextRef);
      else if (shell) {
        void handleNewThread(
          readNewThreadProjectRef(scopeProjectRef(shell.environmentId, shell.projectId)),
        );
      } else void router.navigate({ to: "/" });
    };
  };

  const performSettle = async (
    threadRef: ScopedThreadRef,
    coSettlingKeys?: ReadonlySet<string>,
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (settlingThreadKeysRef.current.has(threadKey)) return { status: "skipped" } as const;
    settlingThreadKeysRef.current.add(threadKey);
    const navigateAfterSettle = planForwardNavigation(threadKey, coSettlingKeys);
    if (navigateAfterSettle) departRouteThread(threadKey);
    const result = await settleThread(threadRef).finally(() =>
      settlingThreadKeysRef.current.delete(threadKey),
    );
    if (
      result._tag === "Success" &&
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "settle",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSettle?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return threadActionOutcome(result);
  };
  const attemptSettle = useStableCallback(
    (threadRef: ScopedThreadRef, opts: { coSettlingKeys?: ReadonlySet<string> } = {}) => {
      void (async () => {
        const outcome = await performSettle(threadRef, opts.coSettlingKeys);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettle), [attemptSettle]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = useStableCallback((threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unsettle thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });
  const attemptUnsnooze = useStableCallback((threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const restrictCarriedRows: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, dragCarriedRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
    // Last: keeping the heading on screen must not push its members past the content end.
    restrictCarriedRows,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Folder rows drag out to the composer or onto another project's folder. Folders own their
  // order, so nothing sorts in the list.
  const isContextDrag =
    filter !== "all" ||
    !pinExpanded ||
    projectFolders !== null ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    endThreadContextDrag();
    showFolderMoveTarget(null);
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  // A dragged heading carries the listed threads of its group. The callbacks below read refs
  // only: a render value here would stop the compiler from caching them.
  const groupDragThreads = (key: string) => {
    const groupId = outlineGroupId(key);
    const section = outlineSection(key);
    // A group can list in two sections. The heading carries the rows under it only.
    return groupId === undefined
      ? []
      : [...threadByKeyRef.current.values()].filter(
          (thread) =>
            thread.group?.id === groupId &&
            sectionByThreadKeyRef.current.get(threadShellKey(thread)) === section,
        );
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const members = groupDragThreads(key);
    if (members.length > 0)
      return members.map((member) => scopeThreadRef(member.environmentId, member.id));
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  // The folder a lone thread would move to, opened in the menu's "Move to project" dialog.
  const resolveFolderMove = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (
      !thread ||
      contextDragThreads().length !== 1 ||
      !canMoveThreadWorkspace(thread) ||
      !threadRuntimeCanArchive(thread.runtime)
    ) {
      return null;
    }
    const row = document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>("[data-project-folder]");
    const group = row
      ? projectGroupsRef.current.find((group) => group.projectKey === row.dataset.projectFolder)
      : undefined;
    const members = group?.memberProjects.filter(
      (member) => member.environmentId === thread.environmentId,
    );
    if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
    const project = members.find((member) => !member.archivedAt && !member.isScratch);
    return project ? { row, thread, projectId: project.id } : null;
  };
  const showFolderMoveTarget = (row: HTMLElement | null) => {
    if (folderMoveRowRef.current === row) return;
    folderMoveRowRef.current?.removeAttribute("data-thread-move-over");
    row?.setAttribute("data-thread-move-over", "");
    folderMoveRowRef.current = row;
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    const scroll = dragScrollRef.current;
    const updateDragState = () =>
      setDragState((current) =>
        current === null || current.contextDrag === contextDrag
          ? current
          : { ...current, contextDrag },
      );
    // The list regains the labels' room before the scroll back, or a short list clamps it.
    if (!contextDrag && scroll?.outside) flushSync(updateDragState);
    else updateDragState();
    const folderMove = contextDrag ? null : resolveFolderMove(point);
    showFolderMoveTarget(folderMove?.row ?? null);
    if (!contextDrag) {
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
      }
      if (folderMove === null) {
        endThreadContextDrag();
        return false;
      }
      moveThreadContextDragGhost(point, {
        title: folderMove.thread.title.trim() || gt`Thread`,
        count: 1,
      });
      return true;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const dragKey = contextDragKeyRef.current ?? "";
    const threadRef = parseScopedThreadKey(dragKey);
    const title =
      groupDragThreads(dragKey)[0]?.group?.name ||
      (threadRef && readThreadShell(threadRef)?.title.trim()) ||
      gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    const folderMove = resolveFolderMove(point);
    if (folderMove) {
      const { thread, projectId } = folderMove;
      openThreadWorkspaceDialog(
        scopeThreadRef(thread.environmentId, thread.id),
        "project",
        projectId,
      );
      return true;
    }
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: useStableCallback(attachDragSensor),
    onFinish: useStableCallback(finishThreadDrag),
    onMove: useStableCallback(moveThreadContextDrag),
    onDrop: useStableCallback(dropThreadContextDrag),
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
          // Leaving the list backs out of the press: show no sweep, and a release there applies nothing.
          onMove: (point) => {
            if (!pointerOutsideThreadList(point)) return false;
            targetKey = null;
            sweptKeys = [];
            setActionSweep(null);
            return true;
          },
          onDrop: pointerOutsideThreadList,
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      confirmation?: ReturnType<typeof requestThreadGroupUnpinConfirmation>,
    ) => {
      void (async () => {
        const result = await confirmAndUnpinThread(threadRef, confirmation);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to unpin thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
      })();
    },
  );
  const pinThreadGroup = useStableCallback((outlineId: string) => {
    const outline = groupOutlines.get(outlineId);
    if (!outline) return;
    const targets = groupPinTargets(outline);
    if (!checkThreadOperations(targets, undefined, messages)) return;
    const refs = targets.map((member) => scopeThreadRef(member.environmentId, member.id));
    if (outline.section === "pinned") {
      const confirmation = requestThreadGroupUnpinConfirmation(outline.group.name);
      for (const ref of refs) attemptUnpin(ref, confirmation);
    } else {
      // Each pin goes to the top of Pinned, so pin the last thread first.
      for (const ref of refs.toReversed()) attemptPin(ref);
    }
  });

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    // A group moves within its section only, so its drag shows no section labels.
    const draggedGroup = groupOutlines.has(activeKey);
    const activeSection =
      sectionByThreadKey.get(activeKey) ?? groupOutlines.get(activeKey)?.section;
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight =
      (SIDEBAR_DRAG_LABEL_HEIGHT *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
      16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport && projectFolders === null && activeSection !== "working" && !draggedGroup
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    // The lifted row stops under the label of the first section it can drop in.
    const header = list?.querySelector<HTMLElement>(
      draggedGroup && activeSection === "active"
        ? '[data-testid="sidebar-pinned-divider"]'
        : '[data-testid="sidebar-pinned-header"]',
    );
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top -
        listRect.top +
        (draggedGroup ? 0 : labelHeight * scale);
    } else {
      dragLabelOffsetRef.current = 0;
    }
    const heading = draggedGroup
      ? list?.querySelector(`[data-sidebar-row="${CSS.escape(activeKey)}"]`)?.closest("li")
      : null;
    let carried = null;
    if (heading && viewport) {
      const members = new Set(groupOutlines.get(activeKey)!.members.map(threadShellKey));
      let last: Element = heading;
      for (
        let row = heading.nextElementSibling;
        row instanceof HTMLElement && members.has(row.dataset.threadItem ?? "");
        row = row.nextElementSibling
      ) {
        last = row;
      }
      carried = {
        height: last.getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom,
        contentHeight: viewport.scrollHeight,
      };
    }
    dragCarriedRef.current = carried;
    const firstShelf = list?.querySelector(
      '[data-testid="sidebar-working-header"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
    );
    const scale = labelHeight / SIDEBAR_DRAG_LABEL_HEIGHT;
    // Match the sorting strategy's measured card height and fallback when the list has only slim rows.
    const cardGrowth =
      activeSection === "settled" || activeSection === "snoozed"
        ? (list
            ?.querySelector('[data-testid="sidebar-row-card"]')
            ?.closest("li")
            ?.getBoundingClientRect().height ?? 82 * scale) -
          36 * scale
        : 0;
    const hints =
      Number(
        activeThreads.length === 0 || (activeSection === "active" && activeThreads.length === 1),
      ) +
      Number(
        renderedSettledThreads.length === 0 ||
          (activeSection === "settled" && renderedSettledThreads.length === 1),
      );
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      targetGroup: outlines.get(activeKey)?.group.id ?? null,
      contextDrag: false,
      // Two labels, the hints, and a slim row turning into a card, less the space above the shelves
      // and the room the list gains for the labels.
      reach:
        2 * labelHeight +
        hints * (36 * scale + 1) +
        cardGrowth -
        (firstShelf ? Number.parseFloat(getComputedStyle(firstShelf).marginTop) : 0) -
        (viewport && dragScrollRef.current
          ? Math.max(
              0,
              viewport.clientHeight + dragScrollRef.current.labelHeight - viewport.scrollHeight,
            )
          : 0),
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const showsEmptyState =
    showThreadList &&
    !hasProjectFolders &&
    visibleDraftSessionCount === 0 &&
    pinCount + activeThreads.length + workingThreads.length + snoozedThreads.length === 0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      rows: readonly string[] | readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      rows.flatMap((row): SidebarListItem[] => {
        const key = typeof row === "string" ? row : threadShellKey(row);
        const outline = outlines.get(key);
        if (!outline) return [{ kind: "thread", key, section }];
        const group = outline.group.id;
        return [
          ...(threadShellKey(outline.members[0]!) === key
            ? [
                {
                  kind: "group" as const,
                  key: outline.id,
                  section,
                  group,
                  ...(outline.collapsed ? { collapsed: true as const } : {}),
                },
              ]
            : []),
          {
            kind: "thread",
            key,
            section,
            group,
            // A collapsed group keeps the open thread's row, so the user can see where they are.
            ...(outline.collapsed && key !== routeRowThreadKey ? { hidden: true } : {}),
          },
        ];
      });
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasProjectFolders &&
      pinCount +
        activeThreads.length +
        workingThreads.length +
        snoozedThreads.length +
        settledCount ===
        0
    ) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    items.push(...rowsOf(pinnedKeys, "pinned"));
    items.push({ kind: "marker", marker: "pinned-divider" });
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...rowsOf(activeKeys, "active"));
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    if (snoozedThreads.length > 0 || filter === "all") {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...rowsOf(renderedSettledThreads, "settled"));
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? item.marker
        : item.section +
          ":" +
          item.key +
          (item.kind === "thread" && item.group
            ? ":" + item.group + (item.hidden ? ":hidden" : "")
            : item.kind === "group" && item.collapsed
              ? ":collapsed"
              : ""),
    )
    .join("\n");
  const makeOrder = () => ({
    key: sidebarListItemsKey,
    items: sidebarListItemsFresh,
  });
  const [savedOrder, setSavedOrder] = useState(makeOrder);
  const order = savedOrder.key === sidebarListItemsKey ? savedOrder : makeOrder();
  if (order !== savedOrder) setSavedOrder(order);
  const sidebarListItems = order.items;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind !== "marker" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    filter,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.showingAll}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    archiveExpanded,
    pinExpanded,
    showsEmptyState,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    const targetSection = target?.section ?? null;
    const targetGroup = target?.group ?? null;
    setDragState((current) =>
      current === null ||
      current.activeKey !== String(event.active.id) ||
      (current.targetSection === targetSection && current.targetGroup === targetGroup)
        ? current
        : { ...current, targetSection, targetGroup },
    );
  };
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const draggedSettledOrder =
    dragState === null
      ? NO_DRAGGED_ORDER
      : resolveDraggedSettledOrder(dragState, threadByKey, settledThreads);
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  // Built on demand: only a drag or a move reads these, never a streamed update.
  const orderKeys = () =>
    deriveSidebarReorderKeys({
      threads: listedThreads,
      activeThreads,
      visibleThreads,
      workingShelfEnabled,
      inboxReturnAt,
      draggableThreadKeys,
      operableEnvironments,
    });
  const draggedKey = dragState?.activeKey;
  const dragActivationY = dragState?.activationY;
  // What dropping the dragged row on `overId` does. Null when the drop changes nothing.
  // Dragging a row can move it between groups; moving it one step from the menu never does.
  const planDrop = (
    activeKey: string,
    overId: string,
    { pinnedKeysById, activeKeysById, reorderableKeys }: ReturnType<typeof orderKeys>,
    canRegroup: boolean,
  ) => {
    const target = resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    if (target === null) return null;
    const outline = groupOutlines.get(activeKey);
    if (outline) {
      const pinned = target.section === "pinned";
      const order = pinned ? target.pinnedOrder : target.activeOrder;
      const current = pinned ? pinnedKeys : activeKeys;
      if (order.every((key, index) => key === current[index])) return null;
      // Unpinned members of a pinned group follow its pinned members and hold no place of their own.
      const members = outline.members.filter((member) => !pinned || member.pinnedAt != null);
      const assignments = planSidebarGroupMove({
        members: members.map(threadShellKey),
        target,
        keysById: pinned ? pinnedKeysById : activeKeysById,
        reorderableKeys,
      });
      const thread = members[0];
      if (!assignments || !thread) return null;
      return {
        target,
        thread,
        source: outline.section,
        group: undefined,
        plan: pinned
          ? ({ kind: "reorder-pinned", order, assignments } as const)
          : ({
              kind: "move-active",
              order,
              assignments,
              unpin: false,
              unsettle: false,
              unsnooze: false,
            } as const),
      };
    }
    const thread = threadByKey.get(activeKey);
    const listed = sectionByThreadKey.get(activeKey);
    if (thread === undefined || listed === undefined) return null;
    // An unpinned member of a pinned group lists under Pinned. A drop there pins it.
    const source = listed === "pinned" && thread.pinnedAt == null ? "active" : listed;
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection: source,
      activePinned: thread.pinnedAt != null,
      activeSettled: thread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(thread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    // A pin with no key goes to the top of Pinned, and the thread's group would go with it.
    if (
      (listed === "pinned" || target.group !== null) &&
      plan.kind === "pin" &&
      plan.orderKey === undefined
    )
      return null;
    const from = thread.group?.id ?? null;
    const to = target.group === null ? null : groupOutlinesByGroup.get(target.group)?.group;
    // A thread that comes back from Snoozed or Settled keeps its group wherever it lands.
    const group =
      !canRegroup ||
      to === undefined ||
      target.group === from ||
      (listed !== "pinned" && listed !== "active") ||
      !reorderableKeys.has(activeKey) ||
      !readEnvironmentThreadGroupsEnabled(thread.environmentId)
        ? undefined
        : { from, to };
    if (plan.kind === "none") {
      // No plan also means the order could not be written. Only a drop that keeps the order and
      // leaves the group's first place alone can change the group with no key write.
      const order = target.section === "pinned" ? target.pinnedOrder : target.activeOrder;
      const current = target.section === "pinned" ? pinnedKeys : activeKeys;
      if (
        group === undefined ||
        target.section !== source ||
        target.heir !== undefined ||
        order.length !== current.length ||
        order.some((key, index) => key !== current[index])
      )
        return null;
    }
    return { target, thread, source, group, plan };
  };
  const dndCollisionDetection = (() => {
    if (draggedKey === undefined) return createSidebarCollisionDetection(() => true);
    const keys = orderKeys();
    return createSidebarCollisionDetection((id) => planDrop(draggedKey, id, keys, true) !== null, {
      items: sidebarListItems,
      activationY: dragActivationY ?? null,
    });
  })();
  const applyThreadMove = (movedKey: string, overKey: string, canRegroup: boolean) => {
    if (filter !== "all" || isSearchingThreads || optimisticDrop || selectionMode) return;
    const keys = orderKeys();
    const planned = planDrop(movedKey, overKey, keys, canRegroup);
    if (planned === null) return;
    const { plan, target, thread: activeThread, group } = planned;
    const activeKey = threadShellKey(activeThread);
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    // A move can assign order keys to neighbors outside a project's short list.
    const placementThreads =
      projectFolders !== null && plan.kind === "move-active"
        ? new Map(activeThreads.map((thread) => [threadShellKey(thread), thread] as const))
        : threadByKey;
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = placementThreads.get(key);
          return thread ? [thread] : [];
        }),
        undefined,
        messages,
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: planned.source,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order:
        plan.kind === "settle"
          ? null
          : plan.kind !== "none"
            ? plan.order
            : target.section === "pinned"
              ? target.pinnedOrder
              : target.activeOrder,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map(listedThreads.map((row) => [threadShellKey(row), row.activeOrderKey ?? null]))
          : keys.pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      ...(group ? { group } : {}),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to unsettle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
        case "none":
          break;
      }
      const keyWrites =
        plan.kind === "pin" ? plan.extraAssignments : plan.kind === "none" ? [] : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = placementThreads.get(assignment.id);
        if (thread === undefined) continue;
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          !(await run(
            plan.kind === "move-active"
              ? reorderActiveThread(ref, assignment.orderKey)
              : // An unpinned member of a pinned group has no key to reorder. The key pins it.
                thread.pinnedAt == null
                ? pinThread(ref, { orderKey: assignment.orderKey })
                : reorderPinnedThread(ref, assignment.orderKey),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
      if (group) {
        await run(
          setThreadGroup({
            environmentId: activeThread.environmentId,
            input: {
              threadId: activeThread.id,
              group: group.to,
              expectedGroup: activeThread.group ?? null,
            },
          }),
          gt`Failed to update the thread group`,
        );
      }
    })();
  };
  const handleThreadDragEnd = (event: DragEndEvent) => {
    if (isContextDrag) return;
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    if (overId !== undefined) applyThreadMove(String(event.active.id), String(overId), true);
  };
  const moveNeighbors = (key: string) => {
    const section = sectionByThreadKey.get(key);
    if (
      filter !== "all" ||
      isSearchingThreads ||
      selectionMode ||
      optimisticDrop ||
      !draggableThreadKeys.has(key) ||
      (section !== "active" && section !== "pinned")
    )
      return null;
    if (section === "pinned" || projectFolders === null)
      return resolveSidebarMoveTargets(sidebarListItems, key);
    const order =
      projectFolders
        .find((folder) => folder.threads.some((thread) => threadShellKey(thread) === key))
        ?.threads.map(threadShellKey)
        .filter((id) => sectionByThreadKey.get(id) === section) ?? [];
    const index = order.indexOf(key);
    return index < 0 || order.length < 2 ? null : { up: order[index - 1], down: order[index + 1] };
  };
  const moveOneStep = useStableCallback(
    (key: string, direction: "up" | "down", expected: string | undefined) => {
      if (expected && moveNeighbors(key)?.[direction] === expected)
        applyThreadMove(key, expected, false);
    },
  );
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil).finally(() =>
      snoozingThreadKeysRef.current.delete(threadKey),
    );
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's snooze handler in the module-level snoozeAndAdvance registry
  useEffect(() => registerSnoozeAndAdvance(attemptSnooze), [attemptSnooze]);

  const snoozeThreads = async (
    selectedThreads: readonly EnvironmentThreadShell[],
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    const coSnoozingKeys = new Set(selectedThreads.map(threadShellKey));
    await runThreadBatch({
      messages,
      threads: selectedThreads,
      canOperate: (thread) => canOperateThreads([thread], true),
      failureTitle: gt`Failed to snooze thread`,
      run: (ref) => performSnooze(ref, preset, { coSnoozingKeys }),
    });
  };

  const handleMultiSelectContextMenu = useStableCallback(
    async (
      position: { x: number; y: number },
      source: ContextMenuSource,
      custom = false,
      quickAction?: "archive" | "snooze",
    ) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem(
        {
          supportedCount: titleRegenerationThreads.length,
          actionableCount: regeneratableTitleThreads.length,
        },
        messages,
      );
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem(
        {
          pinnedCount: pinnedSelectedThreads.length,
        },
        messages,
      );
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun, thread.source) &&
          threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
        messages,
      );
      const groups = joinableGroups(selectedThreads);
      // Same groups as the single-thread menu: status, edit and organize, remove.
      const items = joinMenuGroups<string>([
        [
          ...(unpinMenuItem
            ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
            : []),
          ...(canSnoozeSelection
            ? [
                {
                  id: "snooze",
                  label: gt`Snooze (${{ count }})`,
                  disabled: !canOperateThreads(selectedThreads, true),
                  children: [
                    ...snoozePresets.map((preset) => ({
                      id: `snooze:${preset.id}`,
                      label: preset.label,
                      detail: preset.whenLabel,
                      disabled: !canOperateThreads(selectedThreads, true),
                    })),
                    {
                      id: "snooze:custom",
                      label: gt`Custom…`,
                      separatorBefore: snoozePresets.length > 0,
                      disabled: !canOperateThreads(selectedThreads, true),
                    },
                  ],
                },
              ]
            : []),
          {
            id: "settle",
            label: gt`Settle (${{ count: settlingThreads.length }})`,
            disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
          },
          ...(markUnreadThreads.length > 0
            ? [
                {
                  id: "mark-unread",
                  label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                },
              ]
            : []),
        ],
        [
          ...(titleRegenerationMenuItem
            ? [
                {
                  ...titleRegenerationMenuItem,
                  disabled:
                    titleRegenerationMenuItem.disabled ||
                    !canOperateThreads(regeneratableTitleThreads),
                },
              ]
            : []),
          ...(groups
            ? buildGroupMenuItems(
                {
                  grouped: selectedThreads.some((thread) => thread.group),
                  groups,
                  disabled: !canOperateThreads(selectedThreads),
                },
                messages,
              )
            : []),
        ],
        [
          {
            id: "archive",
            label: gt`Archive (${{ count }})`,
            disabled:
              !canOperateThreads(selectedThreads) ||
              selectedThreads.some((thread) => !threadRuntimeCanArchive(thread.runtime)),
          },
          {
            id: "delete",
            label: gt`Delete (${{ count }})`,
            destructive: true,
            disabled: !canOperateThreads(selectedThreads),
          },
        ],
      ]);
      const clicked = await settlePromise(() => {
        if (quickAction) {
          const item = items.find((candidate) => candidate.id === quickAction);
          if (!item || item.disabled) return Promise.resolve(null);
          if (quickAction === "archive") return Promise.resolve("archive");
          return showActions(item.children ?? [], position, { kind: "bulk", title: item.label });
        }
        return custom
          ? showActions(items, position, { kind: "bulk", title: gt`${{ count }} selected` })
          : api.contextMenu.show(items, position, source);
      });
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const canOperate = (thread: Pick<SidebarThreadSummary, "environmentId">) =>
        canOperateThreads([thread], isThreadTriageAction(clicked.value ?? ""));
      // Read again: a group can be renamed or removed while the menu is open.
      const joined = joinableGroups(selectedThreads)?.find(
        (g) => clicked.value === `group:${g.id}`,
      );
      if (joined || clicked.value === "group" || clicked.value === "ungroup") {
        if (!checkThreadOperations(selectedThreads, undefined, messages)) return;
        clearSelection();
        if (joined)
          void setThreadGroups(selectedThreads.map((thread) => ({ thread, group: joined })));
        else if (clicked.value === "group")
          openThreadGroupDialog({ kind: "add", threads: selectedThreads });
        else void setThreadGroups(ungrouped(selectedThreads));
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
                messages,
              );
        if (preset) {
          await snoozeThreads(selectedThreads, preset);
        }
        return;
      }
      if (clicked.value === "unpin") {
        const confirmation =
          pinnedSelectedThreads.length > 1
            ? requestThreadsUnpinConfirmation(pinnedSelectedThreads.length)
            : undefined;
        await runThreadBatch({
          messages,
          threads: pinnedSelectedThreads,
          canOperate,
          serial: true,
          failureTitle: gt`Failed to unpin thread`,
          run: async (ref) => {
            const result = await confirmAndUnpinThread(ref, confirmation);
            return result._tag === "Success" && result.value === null
              ? { status: "skipped" }
              : threadActionOutcome(result);
          },
        });
        return;
      }
      if (clicked.value === "regenerate-title") {
        const completed: Awaited<ReturnType<typeof regenerateThreadTitle>>[] = [];
        await runThreadBatch({
          messages,
          threads: regeneratableTitleThreads,
          canOperate,
          failureTitle: gt`Failed to regenerate thread title`,
          run: async ({ environmentId, threadId }) => {
            const result = await regenerateThreadTitle({ environmentId, input: { threadId } });
            if (result._tag === "Success") {
              if (result.value?.status === "failed") {
                return {
                  status: "failure",
                  error: new Error(result.value.message ?? gt`Title generation failed.`),
                };
              }
              completed.push(result);
            }
            return threadActionOutcome(result);
          },
        });
        const toast = titleRegenerationToast(completed, messages);
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        const threads = settlingThreads.filter((thread) => {
          const current = threadByKeyRef.current.get(threadShellKey(thread));
          return current && current.settledOverride !== "settled";
        });
        const coSettlingKeys = new Set(threads.map(threadShellKey));
        await runThreadBatch({
          messages,
          threads,
          canOperate,
          failureTitle: gt`Failed to settle thread`,
          run: (ref) => performSettle(ref, coSettlingKeys),
        });
        return;
      }
      if (clicked.value === "mark-unread") {
        await runThreadBatch({
          messages,
          threads: markUnreadThreads,
          failureTitle: gt`Failed to mark thread unread`,
          run: async (ref) => threadActionOutcome(await markThreadUnreadWithResult(ref)),
        });
        return;
      }
      if (clicked.value === "archive") {
        if (confirmThreadArchive) {
          const confirmed = await settlePromise(() =>
            api.dialogs.confirm(
              gt`${plural(
                { count },
                {
                  one: part`Archive ${n} conversation?`,
                  other: part`Archive ${n} conversations?`,
                },
              )}`,
            ),
          );
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        await runThreadBatch({
          messages,
          threads: selectedThreads,
          canOperate,
          serial: true,
          failureTitle: gt`Failed to archive thread`,
          run: async (ref, thread) => {
            const current = threadByKeyRef.current.get(scopedThreadKey(ref));
            if (!current) return { status: "skipped" };
            if (!threadRuntimeCanArchive(current.runtime)) {
              return {
                status: "failure",
                error: new Error(gt`Cannot archive while the provider is active.`),
              };
            }
            let archived = false;
            const result = await archiveThread(ref, {
              onArchived: () => {
                archived = true;
              },
            });
            const outcome = threadActionOutcome(result);
            if (!archived) return outcome;
            if (outcome.status === "failure") {
              reportThreadFailure(
                thread,
                gt`Thread archived, but navigation failed`,
                outcome.error,
                messages,
              );
            }
            return { status: "success" };
          },
        });
        return;
      }
      if (clicked.value !== "delete") return;
      if (!checkThreadOperations(selectedThreads, undefined, messages)) return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
          undefined,
          messages,
        )
      )
        return;
      const { deletedThreadKeys } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          const result = await deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
          const outcome = threadActionOutcome(result);
          if (outcome.status === "failure") {
            reportThreadFailure(thread, gt`Failed to delete thread`, outcome.error, messages);
          }
          return result;
        },
      });
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
      if (!useThreadSelectionStore.getState().hasSelection()) clearSelection();
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (
      draftId: DraftId,
      position: { x: number; y: number },
      source: ContextMenuSource,
      custom = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const items = buildDraftActionMenuItems(
          {
            hasPath: Boolean(workspacePath),
            hasBranch: Boolean(session.branch),
            hasProject: projectGroup != null,
          },
          messages,
        );
        const clicked = await settlePromise(() =>
          custom
            ? showActions(items, position, {
                kind: "draft",
                title: gt`Unsent draft`,
                subtitle: projectGroup?.displayName ?? session.branch ?? "",
                icon: projectGroup && <ProjectSymbol project={projectGroup} size={28} />,
              })
            : api.contextMenu.show(items, position, source),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      custom = false,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source, custom);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const section = sectionByThreadKeyRef.current.get(threadKey);
        const isSettled = section === "settled";
        const isSnoozed = section === "snoozed";
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
          messages,
        );
        // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
        const wasPoppedOut = isThreadPoppedOut(threadRef);
        const threadProjectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
          ),
        );
        const items = buildSidebarThreadMenuItems(
          {
            canOperate: readEnvironmentScope(
              threadRef.environmentId,
              AuthOrchestrationOperateScope,
            ),
            canTriage: threadTriagePermitted(threadRef.environmentId),
            ...(readEnvironmentThreadGroupsEnabled(thread.environmentId)
              ? { grouped: !!thread.group }
              : {}),
            branch: thread.branch ?? null,
            isPinned,
            isSettled,
            isSnoozed,
            canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
            isRegeneratingTitle,
            isRunning: !threadRuntimeCanArchive(thread.runtime),
            hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
            canShareWithGuest: appAtomRegistry.get(canShareWithGuestAtom(threadRef.environmentId)),
            canMoveWorkspace: canMoveThreadWorkspace(thread),
            canContinueElsewhere:
              threadCanStartHandoff(thread.handoff) && readCanMoveThreads(threadRef.environmentId),
            canTurnIntoProject: canTurnThreadIntoProject(threadRef),
            canRename: !fromSearch,
            // With Labs off, an open window still offers its way back.
            canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
            isPoppedOut: wasPoppedOut,
            ...(threadKey === routeThreadKey
              ? {
                  shortcutLabel: (command: KeybindingCommand) =>
                    shortcutLabelForCommand(keybindings, command),
                }
              : {}),
            supports: {
              settlement: configLoaded,
              snooze: configLoaded,
              pinning: configLoaded,
              titleRegeneration: configLoaded,
            },
            snoozePresets,
            confirmsDelete: confirmThreadDelete,
          },
          messages,
        );
        const neighbors = custom && !fromSearch ? moveNeighbors(threadKey) : null;
        const orderMenu = neighbors
          ? [
              {
                id: "order" as const,
                label: gt`Move thread`,
                disabled: !canOperateThreads([thread]),
                children: [
                  { id: "move-up" as const, label: gt`Move up`, disabled: !neighbors.up },
                  { id: "move-down" as const, label: gt`Move down`, disabled: !neighbors.down },
                ],
              },
            ]
          : [];
        const clicked = await settlePromise(() =>
          custom
            ? showActions(
                [
                  { id: "thread-details" as const, label: gt`Thread details` },
                  ...orderMenu,
                  ...items,
                ],
                position,
                {
                  kind: "thread",
                  title: thread.title,
                  subtitle: [threadProjectGroup?.displayName, thread.branch]
                    .filter(Boolean)
                    .join(" / "),
                  icon: threadProjectGroup && (
                    <ProjectSymbol project={threadProjectGroup} size={28} />
                  ),
                },
              )
            : api.contextMenu.show(items, position, source, { minWidth: 176 }),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value === "thread-details") {
          setInspecting(threadKey);
          return;
        }
        if (clicked.value === "order") return;
        if (clicked.value === "move-up" || clicked.value === "move-down") {
          const direction = clicked.value === "move-up" ? "up" : "down";
          moveOneStep(threadKey, direction, neighbors?.[direction]);
          return;
        }
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "group":
            openThreadGroupDialog({ kind: "add", threads: [thread] });
            return;
          case "ungroup":
            void setThreadGroups(ungrouped([thread]));
            return;
          case "popout":
            if (wasPoppedOut) closeThreadPopout(threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project":
            openScratchProjectDialog(threadRef);
            return;
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "usage":
            openUsageDialog({
              startWithSummary: true,
              environmentId: threadRef.environmentId,
              scope: { kind: "thread", threadId: threadRef.threadId },
              title: thread.title,
            });
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, false, true),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isKeybindingCaptureTarget(event.target)) return;
      if (
        !capture &&
        selectionMode &&
        event.key.toLowerCase() === "a" &&
        (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.target instanceof HTMLElement &&
        event.target.closest(".cq-conversations") &&
        !event.target.isContentEditable &&
        !event.target.closest(
          'input,textarea,select,[role="textbox"],[role="dialog"],[role="menu"]',
        )
      ) {
        event.preventDefault();
        startSelection(orderedThreadKeys);
        return;
      }
      if (
        !capture &&
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.target instanceof HTMLElement &&
        !isEditableFocused(event.target) &&
        !event.target.closest('[role="dialog"],[role="menu"],.xterm') &&
        !document.querySelector('[aria-modal="true"],dialog[open]') &&
        !isMobile
      ) {
        event.preventDefault();
        openThreadSearch();
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    isMobile,
    openThreadSearch,
    selectionMode,
    startSelection,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    orderedThreadKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const viewed = newThreadContext.activeThread ?? newThreadContext.activeDraftThread;
  const teamRef = useRef<HTMLDivElement>(null);
  const teamProject = viewed
    ? projectByKey.get(`${viewed.environmentId}:${viewed.projectId}`)
    : (projectGroups.find((group) => projectKeyToPath(group.projectKey) === overviewProject) ??
      (scopedProjectGroups.length === 1 ? scopedProjectGroups[0] : undefined));
  const teamKey =
    teamProject && scopedProjectKey(scopeProjectRef(teamProject.environmentId, teamProject.id));
  const teamFolder =
    showTeams && teamKey && teams.available.has(teamKey)
      ? projectFolders?.find(({ group }) =>
          group.memberProjectRefs.some((ref) => scopedProjectKey(ref) === teamKey),
        )
      : undefined;
  const hasTeam = (member: { environmentId: EnvironmentId; id: ProjectId }) =>
    teams.available.has(scopedProjectKey(scopeProjectRef(member.environmentId, member.id)));
  const showTeam = useStableCallback(() => {
    if (teamFolder?.collapsed) onToggleProject(teamFolder.group);
    requestAnimationFrame(() => {
      teamRef.current?.scrollIntoView({ block: "nearest" });
      teamRef.current?.querySelector("button")?.focus({ preventScroll: true });
    });
  });
  const canReuseCurrentProject = shouldCreateNewThreadInCurrentProject(
    hasEnvironmentFilter,
    scopeGroups.length,
    projectGroups.length,
    Boolean(viewed),
  );
  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      scopedProjectGroups:
        hasEnvironmentFilter && scopeGroups.length === 1 ? scopeGroups : scopedProjectGroups,
      viewed,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(readNewThreadProjectRef(scopedProjectRef));
      return;
    }
    if (event?.shiftKey || canReuseCurrentProject) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread: (ref) => handleNewThread(readNewThreadProjectRef(ref)),
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (canReuseCurrentProject ? shortcutLabelForCommand(keybindings, "chat.newLocal") : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  const environmentFilter = useSidebarEnvironmentFilterSummary(
    environments,
    excludedEnvironmentIds,
  );
  const projectScope = (
    <SidebarProjectScopeMenu
      environments={environments}
      excludedEnvironmentIds={excludedEnvironmentIds}
      onChangeEnvironmentFilter={changeEnvironmentFilter}
      scopeGroups={scopeGroups}
      scopedProjectGroups={scopedProjectGroups}
      projectScopeKeys={projectScopeKeys}
      showProjectEnvironments={showProjectEnvironments}
      primaryEnvironmentId={primaryEnvironmentId}
      environmentMachineById={environmentMachineById}
      keybindings={keybindings}
      onSetProjectScopeKeys={setProjectScopeKeys}
      onToggleProjectScopeKey={toggleProjectScopeKey}
      onOpenProjectSettings={openProjectSettings}
      onOpenAddProject={showAddProject}
    />
  );
  const inspected = inspecting ? threads.find((t) => threadShellKey(t) === inspecting) : null;
  const selectable = selectedKeys.size
    ? orderedThreadKeys.filter((key) => selectedKeys.has(key))
    : [];
  const selected = selectable.map((key) => threadByKey.get(key)!);
  const writableHosts = useEnvironmentsWithScope(selected, AuthOrchestrationOperateScope);
  const canAct =
    selected.length > 0 && selected.every((thread) => writableHosts.has(thread.environmentId));
  const onSelectionAction = (
    event: ReactMouseEvent<HTMLButtonElement>,
    quickAction?: "snooze" | "archive",
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    void handleMultiSelectContextMenu(
      { x: rect.right, y: rect.top },
      event.detail === 0 ? "keyboard" : "mouse",
      true,
      quickAction,
    );
  };
  const selection = {
    count: selectable.length,
    total: orderedThreadKeys.length,
    onAll: () =>
      startSelection(selectable.length === orderedThreadKeys.length ? [] : orderedThreadKeys),
    onDone: clearSelection,
    onActions: onSelectionAction,
  };
  const archiveMatches =
    filter === "all" &&
    isSearchingThreads &&
    (archive.rows.length > 0 || archive.isLoading || !!archive.error);
  const matchedDrafts = useDraftMatches({
    draftIds: isSearchingThreads ? draftIds : EMPTY_DRAFT_IDS,
    routeDraftComposer: scopedDrafts.routeDraftComposer,
    terminalLabels: draftTerminalLabels,
    projectByKey,
    projectDisplayNameByKey,
    routeDraftId: routeDraftIdForRows,
    query: threadSearchQuery,
  });
  const searchDrawer = useResultsDrawer(
    isSearchingThreads
      ? [
          ...matchedDrafts.map((match) => match.draftId),
          ...searchResultKeys,
          ...(archiveMatches ? archive.rows.map((row) => row.key) : []),
        ]
      : null,
  );
  const [archiveQueryFold, setArchiveQueryFold] = useState<string | null>(null);
  const archiveDrawer =
    ((filter === "all" || activityFilter) && !isSearchingThreads) || archiveMatches ? (
      <ConversationDrawer
        shelf="archive"
        label={gt`Archived`}
        count={archive.count}
        expanded={
          isSearchingThreads
            ? archiveQueryFold !== threadSearchQuery
            : !activityFilter && archiveExpanded
        }
        onToggle={() => {
          if (isSearchingThreads && !activityFilter) {
            setArchiveQueryFold(archiveQueryFold === threadSearchQuery ? null : threadSearchQuery);
            return;
          }
          // Another device may have archived since these rows were read.
          if (archive.loaded && (activityFilter || !archiveExpanded)) archive.refresh();
          if (activityFilter) {
            changeFilter("all");
            setArchiveExpanded(true);
          } else {
            setArchiveExpanded((open) => !open);
          }
        }}
      >
        <ConversationArchive
          archive={archive}
          onRestore={(ref) => {
            clearThreadSearch();
            return navigateToThread(ref);
          }}
        />
      </ConversationDrawer>
    ) : null;
  const inFolders = projectFolders !== null;
  const largeList = threadByKey.size > 80;
  const draggedOutline =
    dragState === null || isContextDrag ? undefined : groupOutlines.get(dragState.activeKey);
  const rowActions = {
    onThreadClick: handleThreadClickStable,
    onThreadActivate: navigateToThread,
    onStartRename: startThreadRename,
    onRenameTitleChange: setRenamingTitle,
    onCommitRename: commitThreadRename,
    onCancelRename: cancelThreadRename,
    onContextMenu: handleThreadContextMenu,
    onSettle: attemptSettle,
    onActionSweepStart: startActionSweep,
    onUnsettle: attemptUnsettle,
    onSnooze: attemptSnooze,
    onUnsnooze: attemptUnsnooze,
    onUnpin: attemptUnpin,
    onAcknowledgeWoke: acknowledgeWoke,
    onFileDropThreads: handleFileDrop,
  };
  const threadRow = (
    thread: EnvironmentThreadShell,
    section: SidebarSection,
    eager: boolean,
    rowKey: string | null,
    routeKey: string | null,
    // The tree row of the project folder this row sits in.
    folderRow?: string,
    // The Working tab's tree nests rows but does not fold them.
    family?:
      | (Pick<ReturnType<typeof projectThreadTree>, "nested" | "parentById"> & {
          readonly parents?: ReadonlySet<string>;
        })
      | null,
  ) => {
    const threadKey = threadShellKey(thread);
    const isCard = section === "active" || section === "pinned" || section === "working";
    const projectPin = inFolders && section === "pinned";
    const outline = outlines.get(threadKey);
    const request =
      (folderRow || projectPin) && filter === "all" && !selectionMode
        ? activity.byThread
            .get(threadKey)
            ?.find(({ kind }) => kind === "question" || kind === "approval")
        : undefined;
    const rowVariant = outline
      ? projectPin
        ? "folder-outline"
        : "outline"
      : projectPin
        ? "folder-pin"
        : folderRow
          ? folderRowsMultiline
            ? "folder-multiline"
            : "folder"
          : isCard
            ? "card"
            : "slim";
    return (
      <SortableThreadRow
        key={threadKey}
        roleIdentity={teams.byThread(thread)}
        defer={largeList && !eager && dragState === null && !selectionMode && !request}
        {...rowActions}
        sortableId={threadKey}
        isSelected={selectedKeys.has(threadKey)}
        selectionMode={selectionMode}
        contextDrag={isContextDrag}
        sortableDisabled={
          selectionMode ||
          renamingThreadKey === threadKey ||
          !draggableThreadKeys.has(threadKey) ||
          optimisticDrop !== null
        }
        thread={thread}
        variant={rowVariant}
        lastInGroup={outline?.collapsed === true || outline?.members.at(-1) === thread}
        followsGroupDrag={outline !== undefined && outline === draggedOutline}
        dragInGroup={
          dragState?.activeKey === threadKey && !isContextDrag
            ? dragState.targetSection !== "settled" && dragState.targetGroup !== null
            : null
        }
        groupTint={groupTintEnabled ? groupIconColor(outline?.group.icon) : undefined}
        layout={rowLayout}
        section={section}
        nested={family?.nested.has(threadKey) ?? false}
        quickReply={
          request && (
            <PostcardRequest
              inline
              item={request}
              active={threadKey === routeKey}
              onOpen={() => {
                void openWorkTarget(thread, navigateToThread);
              }}
            />
          )
        }
        showsActivity={activityFilter === "working"}
        onThreadOpen={activityFilter === "working" ? openWorkingThread : undefined}
        {...(family?.parents?.has(threadKey) && !selectionMode
          ? {
              familyExpanded: !foldedFamilies.has(threadKey),
              onToggleFamily: toggleFamily,
            }
          : {})}
        navigationParent={
          family?.parentById.get(threadKey) ??
          outline?.id ??
          folderRow ??
          (section === "pinned" ||
          section === "working" ||
          section === "snoozed" ||
          section === "settled"
            ? `shelf:${section}`
            : undefined)
        }
        variantAction={
          section === "snoozed" ? "unsnooze" : section === "settled" ? "unsettle" : "settle"
        }
        serverConfigured={serverConfigs.has(thread.environmentId)}
        isPinned={thread.pinnedAt != null}
        dropVerb={
          dragState?.activeKey === threadKey
            ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
            : null
        }
        dragOverPinned={dragState?.activeKey === threadKey && dragTargetSection === "pinned"}
        sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
        snoozedUntil={
          section === "snoozed" && !outline?.sharedWakeAt ? (thread.snoozedUntil ?? null) : null
        }
        wokeAt={threadWokeAt(thread, { now: snoozeNow })}
        isActive={rowKey === threadKey}
        revealRef={rowKey === threadKey ? revealActiveRow : undefined}
        isRouteThread={routeKey === threadKey}
        readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
        jumpLabel={jumpLabelByKey?.[threadKey] ?? null}
        currentEnvironmentId={primaryEnvironmentId}
        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
        environmentMachine={environmentMachineById.get(thread.environmentId) ?? "server"}
        scratchMachineLabel={scratchMachineLabelFor(thread)}
        project={projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null}
        projectIconFallbacks={projectIconFallbacksByKey.get(
          `${thread.environmentId}:${thread.projectId}`,
        )}
        projectDisplayName={
          projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
        }
        providerEntryByInstanceId={
          providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES
        }
        timestampFormat={timestampFormat}
        isRenaming={renamingThreadKey === threadKey}
        renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
      />
    );
  };
  const renderProjectRow: ProjectRowRenderer = (
    thread,
    family,
    parent,
    eager,
    rowKey,
    routeKey,
  ) => {
    const id = threadShellKey(thread);
    const active = id === routeKey;
    const onOpen = () => {
      void openWorkTarget(thread, navigateToThread);
    };
    if (!selectionMode && activityFilter === "attention") {
      return activity.byThread.get(id)?.map((item) => (
        <li key={item.key}>
          <PostcardRequest item={item} active={active} onOpen={onOpen} navigationParent={parent} />
        </li>
      ));
    }
    const tree = activityFilter === "working" ? activity : family;
    return threadRow(thread, "active", eager, rowKey, routeKey, parent, tree);
  };
  const eagerRows = new Set(orderedThreadKeys.slice(0, 18));
  const renderThreadRow = (thread: EnvironmentThreadShell, section: SidebarSection) =>
    threadRow(
      thread,
      section,
      eagerRows.has(threadShellKey(thread)),
      routeRowThreadKey,
      routeThreadKey,
    );
  const renderGroupHeading = (outline: ThreadGroupOutline) => {
    const pinTargets = groupPinTargets(outline);
    return (
      <SidebarThreadGroup
        key={outline.id}
        outline={outline}
        tint={groupTintEnabled ? groupIconColor(outline.group.icon) : undefined}
        canEdit={canOperateThreads(outline.members)}
        canSettle={canOperateThreads(outline.members, true)}
        canPin={
          pinTargets.length > 0 &&
          pinTargets.every((member) => serverConfigs.has(member.environmentId)) &&
          canOperateThreads(pinTargets)
        }
        onPin={pinThreadGroup}
        contextDrag={isContextDrag}
        draggable={
          (outline.section === "pinned" || outline.section === "active") &&
          optimisticDrop === null &&
          !selectionMode
        }
        timestampFormat={timestampFormat}
        onSnooze={(choice) => void snoozeThreads(outline.members, choice)}
        onWake={() => {
          if (!checkThreadOperations(outline.members, true, messages)) return;
          for (const member of outline.members)
            attemptUnsnooze(scopeThreadRef(member.environmentId, member.id));
        }}
        onToggle={() => {
          if (!outline.collapsed) removeFromSelection(outline.members.map(threadShellKey));
          toggleGroup(outline.section, outline.group.id);
        }}
        onSettle={() => {
          if (!checkThreadOperations(outline.members, true, messages)) return;
          if (outline.section === "settled") {
            for (const member of outline.members)
              attemptUnsettle(scopeThreadRef(member.environmentId, member.id));
          } else {
            settleThreads(outline.members.map(threadShellKey));
          }
        }}
        newThreadDestinations={() =>
          threadGroupDestinations({
            members: threads.filter(
              (t) => t.group?.id === outline.group.id && t.archivedAt === null,
            ),
            projectLabel: (projectRef) => {
              const key = `${projectRef.environmentId}:${projectRef.projectId}` as const;
              const project = projectByKey.get(key);
              return project &&
                project.archivedAt == null &&
                connectedEnvironmentIds.includes(projectRef.environmentId) &&
                readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
                readEnvironmentScope(projectRef.environmentId, AuthOrchestrationOperateScope)
                ? (projectDisplayNameByKey.get(key) ?? project.title)
                : null;
            },
            environmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
          })
        }
        onNewThread={(projectRef) => {
          if (isMobile) setOpenMobile(false);
          void handleNewThread(projectRef, { group: outline.group });
        }}
        onEdit={(kind) => {
          const members = threads.filter(
            (t) => t.group?.id === outline.group.id && t.archivedAt === null,
          );
          if (checkThreadOperations(members, undefined, messages))
            openThreadGroupDialog({
              kind,
              group: outline.group,
              threads: members,
            });
        }}
      />
    );
  };
  const renderRows = (rows: readonly EnvironmentThreadShell[], section: SidebarSection) =>
    rows.flatMap((thread) => {
      const threadKey = threadShellKey(thread);
      const outline = outlines.get(threadKey);
      return [
        outline?.members[0] === thread && renderGroupHeading(outline),
        // A collapsed group keeps the open thread's row, so the user can see where they are.
        (!outline?.collapsed || threadKey === routeRowThreadKey) &&
          renderThreadRow(thread, section),
      ];
    });
  const renderDrafts = (ids: readonly DraftId[]) =>
    ids.length > 0 && (
      <SidebarDraftBlock
        key="draft-sessions"
        draftIds={ids}
        routeDraftComposer={scopedDrafts.routeDraftComposer}
        terminalLabels={draftTerminalLabels}
        jumpLabelByDraftId={draftJumpLabelById}
        projectByKey={projectByKey}
        projectIconFallbacksByKey={projectIconFallbacksByKey}
        projectDisplayNameByKey={projectDisplayNameByKey}
        routeDraftId={routeDraftIdForRows}
        query={threadSearchQuery}
        onNavigateToDraft={navigateToDraft}
        onDraftContextMenu={handleDraftContextMenu}
        onFileDropDraft={handleFileDrop}
      />
    );
  const drafts = renderDrafts(listedDraftIds);
  const listHeading = projectGroups.length > 0 && (
    <SidebarListHeading
      filter={filter}
      attentionCount={activity.count}
      workingCount={activity.working.length}
      onFilter={changeFilter}
      selectionMode={selectionMode}
      canSelect={!isSearchingThreads && orderedThreadKeys.length > 0}
      onSelect={() => {
        closeRecentSearches();
        if (selectionMode) clearSelection();
        else startSelection([]);
      }}
    />
  );
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader
        isElectron={isElectron}
        onNewThread={handleNewThreadClick}
        newThreadShortcutLabel={newThreadShortcutLabel}
        newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
        showNewThreadInProjectHint={!canReuseCurrentProject}
        projectScope={projectGroups.length > 0 || hasEnvironmentFilter ? projectScope : null}
        projectScopeLabel={[
          scopedProjectGroups.map((project) => project.displayName).join(", "),
          environmentFilter.active ? environmentFilter.label : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <SidebarContent
        ref={sidebarContentRef}
        className={cn(
          "min-h-full",
          // dnd-kit scrolls by the labels that open above the lifted row; a short list must have that room.
          dragState !== null &&
            !isContextDrag &&
            !groupOutlines.has(dragState.activeKey) &&
            (dragState.activeSection === "pinned"
              ? "min-h-[calc(100%+1.5rem)]"
              : "min-h-[calc(100%+3rem)]"),
        )}
        fixedHeader={
          <SidebarGroup
            className="z-[1]"
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (
                next &&
                (event.currentTarget.contains(next) || next === clearSearchHistoryRef.current)
              ) {
                return;
              }
              closeRecentSearches();
            }}
          >
            <SidebarThreadHeader
              searchButtonRef={threadSearchButtonRef}
              filter={filter}
              onFilter={changeFilter}
              onExpandProjects={
                projectFolders
                  ? (open) => {
                      if (!open) clearSelection();
                      for (const folder of projectFolders) {
                        if (folder.collapsed === open) toggleProjectFolder(folder.group);
                      }
                    }
                  : undefined
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                clearSelection();
                setArchiveQueryFold(null);
                changeThreadSearch(value);
              }}
              onSearchFocus={() => setSearchFocused(true)}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultKeys={searchResultKeys}
              searchHighlight={searchHighlight}
              onClearSearch={clearThreadSearch}
            />
            {listHeading}
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation" data-results-drawer={searchDrawer}>
          {showRecentSearches ? (
            <>
              <SidebarRecentSearches
                queries={recentSearches}
                highlight={searchHighlight}
                onHighlight={highlightHoveredSearchResult}
                onSelect={(query) => {
                  changeThreadSearch(query);
                  threadSearchInputRef.current?.focus();
                }}
              />
              <div className="mt-2 pl-0.5">
                <Button
                  ref={clearSearchHistoryRef}
                  size="xs-multiline"
                  variant="ghost-muted"
                  onPointerDown={(event) => event.preventDefault()}
                  onBlur={closeRecentSearches}
                  onClick={() => {
                    changeThreadSearch("");
                    useSearchQueryHistoryStore.getState().clear();
                    threadSearchInputRef.current?.focus();
                  }}
                >
                  <span className="text-xs font-normal opacity-75">{gt`Clear search history`}</span>
                </Button>
              </div>
            </>
          ) : null}
          {isSearchingThreads && showDrafts && <ul className="cq-search-drafts">{drafts}</ul>}
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <SidebarThreadSearchResults
                  rolesByThread={teams.byThread}
                  listRef={searchResultsListRef}
                  results={threadSearchResults}
                  resultKeys={searchResultKeys}
                  highlight={searchHighlight}
                  lostHighlightKey={lostSearchHighlightKey}
                  routeThreadKey={routeRowThreadKey}
                  settledThreadKeys={settledSearchKeys}
                  projectByKey={projectByKey}
                  projectIconFallbacksByKey={projectIconFallbacksByKey}
                  projectDisplayNameByKey={projectDisplayNameByKey}
                  environmentLabelById={environmentLabelById}
                  environmentMachineById={environmentMachineById}
                  providerEntriesByEnvironment={providerEntriesByEnvironment}
                  matchByKey={threadSearchMatchByKey}
                  searchQuery={threadSearchQuery}
                  searchMatchQuery={threadSearch.query}
                  onHighlight={highlightHoveredSearchResult}
                  onSelect={selectThreadSearchResult}
                  onContextMenu={handleSearchResultContextMenu}
                  onFileDropThreads={handleFileDrop}
                />
              </DndContext>
            ) : archiveMatches ? null : (
              <p
                role="status"
                className="cq-empty-results px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {isSearchingThreads && archiveDrawer && <ul>{archiveDrawer}</ul>}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {activityFilter && showThreadList ? (
            <ProjectActivityStatus
              filter={activityFilter}
              ready={allProjectSnapshotsReady}
              environmentIds={
                scopedProjectGroups.length
                  ? [...new Set(scopedProjectRefs.map((ref) => ref.environmentId))]
                  : [...environmentLabelById.keys()]
              }
              empty={showsEmptyState}
              onAll={() => {
                if (scopedProjectKeys) setProjectScopeKeys([]);
                changeFilter("all");
              }}
            />
          ) : showsEmptyState ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {filter !== "all" ? (
                <button
                  type="button"
                  className="cq-reset-filter"
                  onClick={() => changeFilter("all")}
                >
                  {gt`Clear filters`}
                </button>
              ) : projects.length === 0 && !allProjectSnapshotsReady ? (
                // Environments still answering: an empty list here is not yet a fact.
                <span role="status">
                  <T>Loading projects…</T>
                </span>
              ) : projects.length === 0 ? (
                <>
                  <span>
                    <T>Add a project folder to start a conversation.</T>
                  </span>
                  <button
                    type="button"
                    onClick={showAddProject}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active conversations in these projects`
                        : gt`No active conversations in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No conversations in these projects yet`
                        : gt`No conversations in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : hasEnvironmentFilter ? (
                <>
                  <span>
                    <T>No threads in the selected environments</T>
                  </span>
                  <button
                    type="button"
                    onClick={() => changeEnvironmentFilter(new Set())}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all environments</T>
                  </button>
                </>
              ) : (
                gt`No conversations yet`
              )}
            </div>
          ) : null}
          {showThreadList ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              <SidebarSortableContext
                items={sidebarListItems}
                dragging={dragState !== null}
                enabled={!isContextDrag}
                settledOrder={draggedSettledOrder}
                settledExpanded={settledShelfExpanded}
                settledVisibleCount={settledVisibleCount}
                routeThreadKey={routeRowThreadKey}
                snoozedThreadCount={snoozedThreads.length}
              >
                <ul
                  ref={attachTreeRef}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "cq-conversation-list relative flex flex-1 flex-col gap-px",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    // A group drag projects none.
                    dragState !== null &&
                      !isContextDrag &&
                      !groupOutlines.has(dragState.activeKey) &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-(--sidebar-drag-reach) after:h-px after:content-['']",
                  )}
                  style={
                    dragState === null
                      ? undefined
                      : ({ "--sidebar-drag-reach": `${dragState.reach}px` } as CSSProperties)
                  }
                >
                  {(() => {
                    const from =
                      isContextDrag || draggedOutline ? null : (dragState?.activeSection ?? null);
                    const extras = [
                      drafts,
                      filter === "all" && (
                        <ComparisonRows key="comparisons" scope={scopedProjectKeys} />
                      ),
                    ];
                    const items: ReactNode[] = [
                      projectFolders === null && extras,
                      pinCount > 0 && (
                        <li
                          key="pin-heading"
                          className="cq-pin-group"
                          data-thread-selection-safe=""
                        >
                          <button
                            type="button"
                            data-sidebar-row="shelf:pinned"
                            aria-expanded={pinExpanded}
                            onClick={() => {
                              if (pinExpanded)
                                removeFromSelection(pinnedThreads.map(threadShellKey));
                              setPinExpanded((expanded) => !expanded);
                            }}
                          >
                            <PinIcon size={14} aria-hidden />
                            {gt({ context: "sidebar section" })`Pinned`}
                            <small>{pinCount}</small>
                            <ChevronDownIcon size={13} aria-hidden />
                          </button>
                        </li>
                      ),
                    ];
                    // The drag order also includes rows hidden in project folders. Render just the displayed lists.
                    if (sidebarListItems.length) {
                      items.push(
                        <SidebarDragBoundary
                          key="pinned-header"
                          marker="pinned-header"
                          label={gt({ context: "sidebar section" })`Pinned`}
                          visible={from !== null}
                          isDropTarget={dragTargetSection === "pinned"}
                        />,
                      );
                      if (pinnedThreads.length) {
                        const pins = renderRows(pinnedThreads, "pinned");
                        if (projectFolders === null) items.push(...pins);
                        else
                          items.push(
                            <li key="project-pins" className="min-w-0">
                              <ul className="cq-postcard-rows" role="presentation">
                                {pins}
                              </ul>
                            </li>,
                          );
                      }
                      if (pinCount > 0)
                        items.push(<li key="pin-rule" className="cq-pin-rule" aria-hidden />);
                      items.push(
                        <SidebarDragBoundary
                          key="pinned-divider"
                          marker="pinned-divider"
                          label={gt({ context: "sidebar section" })`Active`}
                          visible={from !== null}
                          isDropTarget={dragTargetSection === "active"}
                        />,
                      );
                      if (projectFolders === null) {
                        items.push(
                          <SidebarSectionPlaceholder
                            key="active-placeholder"
                            marker="active-placeholder"
                            label={gt({ context: "sidebar section" })`Active`}
                            showHint={
                              from !== null &&
                              (activeThreads.length === 0 ||
                                (from === "active" &&
                                  activeThreads.length === 1 &&
                                  dragTargetSection !== null &&
                                  dragTargetSection !== "active"))
                            }
                            isDropTarget={dragTargetSection === "active"}
                          />,
                        );
                        items.push(...renderRows(activeThreads, "active"));
                      } else {
                        items.push(...extras);
                        if (pinCount && projectFolders.length) {
                          items.push(
                            <li
                              key="projects-heading"
                              className="px-2 pb-1 text-xs font-semibold text-sidebar-muted-foreground"
                            >
                              {gt`Projects`}
                            </li>,
                          );
                        }
                        const teamNames = sidebarTeamNames(
                          showTeams
                            ? projectFolders.map(({ group }) => ({
                                displayName: group.displayName,
                                memberProjects: group.memberProjects.filter(hasTeam),
                              }))
                            : [],
                        );
                        for (const folder of projectFolders) {
                          const { group } = folder;
                          const parent = sidebarFolderRowId(group.projectKey);
                          const memberKeys = group.memberProjectRefs.map(
                            (ref) => `${ref.environmentId}:${ref.projectId}`,
                          );
                          const teamMembers =
                            showTeams && !folder.collapsed
                              ? group.memberProjects.filter(hasTeam)
                              : [];
                          const teamLabels = sidebarTeamLabels(teamMembers);
                          const draftCount = memberKeys.reduce(
                            (count, key) => count + (draftsByProject.get(key) ?? 0),
                            0,
                          );
                          const currentDraft =
                            activeDraftKey !== null && memberKeys.includes(activeDraftKey);
                          const machines = new Set(
                            group.memberProjectRefs.map((ref) => ref.environmentId),
                          );
                          const label =
                            machines.size > 1
                              ? gt`${{ count: machines.size }} machines`
                              : (environmentLabelById.get(group.environmentId) ??
                                gt`This computer`);
                          const requests =
                            activityFilter === "attention"
                              ? [...folder.threads, ...folder.hiddenThreads].flatMap(
                                  (thread) => activity.byThread.get(threadShellKey(thread)) ?? [],
                                )
                              : undefined;
                          const workingCount = activity.working.filter((thread) =>
                            memberKeys.includes(`${thread.environmentId}:${thread.projectId}`),
                          ).length;
                          const contains = (id: string | null) =>
                            id !== null && folder.threads.some((t) => threadShellKey(t) === id);
                          const activeRow = contains(routeRowThreadKey) ? routeRowThreadKey : null;
                          const route =
                            routeThreadKey === routeRowThreadKey
                              ? activeRow
                              : contains(routeThreadKey)
                                ? routeThreadKey
                                : null;
                          const deferredFrom = largeList
                            ? folder.threads.findIndex((t) => !eagerRows.has(threadShellKey(t)))
                            : -1;
                          items.push(
                            <ProjectPostcard
                              key={parent}
                              group={group}
                              active={
                                overviewProject === projectKeyToPath(group.projectKey) ||
                                currentDraft ||
                                (openTeamProject !== null &&
                                  memberKeys.includes(openTeamProject)) ||
                                activeRow !== null
                              }
                              showStudio={showTeams && group.memberProjects.some(hasTeam)}
                              teams={
                                teamMembers.length > 0
                                  ? teamMembers.map((member, index) => {
                                      const key = scopedProjectKey(
                                        scopeProjectRef(member.environmentId, member.id),
                                      );
                                      return (
                                        <div key={key} ref={key === teamKey ? teamRef : undefined}>
                                          <TeamRoster
                                            sidebar
                                            environmentId={member.environmentId}
                                            projectId={member.id}
                                            place={teamNames.get(member)}
                                            {...(teamLabels[index]
                                              ? { label: teamLabels[index] }
                                              : {})}
                                            {...(!routeHasOwnRow &&
                                            routeRowThreadRef?.environmentId ===
                                              member.environmentId
                                              ? { threadId: routeRowThreadRef.threadId }
                                              : {})}
                                          />
                                        </div>
                                      );
                                    })
                                  : null
                              }
                              machineLabel={label}
                              workingCount={workingCount}
                              requests={requests}
                              renderRow={renderProjectRow}
                              threads={folder.threads}
                              family={folder.family}
                              rowKey={activeRow}
                              routeKey={route}
                              deferredFrom={deferredFrom}
                              threadCount={folder.threadCount + draftCount}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onDragProject={manualProjectOrder ? setDraggedProjectKey : undefined}
                              draggedProject={draggedProject}
                              onDropProject={dropProject}
                              isNew={!draftCount && isNewProjectFolder(group)}
                              onToggle={onToggleProject}
                              onToggleRecents={onToggleRecents}
                              showingAll={folder.showingAll}
                              moreCount={folder.moreCount}
                              onOpenOverview={openProjectOverview}
                              onContextMenu={handleProjectFolderContextMenu}
                            >
                              {renderDrafts(
                                folderDraftIds.get(group.projectKey) ?? EMPTY_DRAFT_IDS,
                              )}
                            </ProjectPostcard>,
                          );
                        }
                      }
                    }
                    const peek = (
                      list: readonly EnvironmentThreadShell[],
                      section: SidebarSection,
                    ) =>
                      list.length === 1 && routeRowThreadKey === threadShellKey(list[0]!) ? (
                        <ul>{renderThreadRow(list[0]!, section)}</ul>
                      ) : null;
                    items.push(
                      <li
                        key="drawers"
                        ref={reserveDrawerSpace}
                        className="cq-library-drawers"
                        hidden={
                          selectionMode &&
                          projectFolders !== null &&
                          !snoozedShelfExpanded &&
                          !settledShelfExpanded &&
                          !archiveExpanded
                        }
                        data-thread-selection-safe=""
                      >
                        <ul>
                          {workingThreads.length > 0 && (
                            <ConversationDrawer
                              shelf="working"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              expanded={workingShelfExpanded}
                              peek={peek(visibleWorkingThreads, "working")}
                              onToggle={() => {
                                if (workingShelfExpanded)
                                  removeFromSelection(workingThreads.map(threadShellKey));
                                toggleWorkingShelf();
                              }}
                            >
                              <ul>{renderRows(workingThreads, "working")}</ul>
                            </ConversationDrawer>
                          )}
                          {(snoozedThreads.length > 0 || filter === "all" || activityFilter) && (
                            <ConversationDrawer
                              shelf="snoozed"
                              label={gt({ context: "sidebar section" })`Snoozed`}
                              count={snoozedTotal}
                              expanded={!activityFilter && snoozedShelfExpanded}
                              peek={peek(visibleSnoozedThreads, "snoozed")}
                              onToggle={() => {
                                if (activityFilter) {
                                  changeFilter("all");
                                  if (!snoozedShelfExpanded) toggleSnoozedShelf();
                                  return;
                                }
                                if (snoozedShelfExpanded)
                                  removeFromSelection(snoozedThreads.map(threadShellKey));
                                toggleSnoozedShelf();
                              }}
                            >
                              {snoozedThreads.length ? (
                                <ul>{renderRows(snoozedThreads, "snoozed")}</ul>
                              ) : (
                                <p>{gt`No snoozed conversations`}</p>
                              )}
                            </ConversationDrawer>
                          )}
                          {(settledCount > 0 || filter === "all" || activityFilter) && (
                            <ConversationDrawer
                              shelf="settled"
                              label={gt({ context: "sidebar section" })`Settled`}
                              count={settledTotal}
                              expanded={!activityFilter && settledShelfExpanded}
                              peek={peek(renderedSettledThreads, "settled")}
                              isDropTarget={dragTargetSection === "settled"}
                              onToggle={() => {
                                if (activityFilter) {
                                  changeFilter("all");
                                  if (!settledShelfExpanded) toggleSettledShelf();
                                  return;
                                }
                                if (settledShelfExpanded)
                                  removeFromSelection(visibleSettledThreads.map(threadShellKey));
                                toggleSettledShelf();
                              }}
                              placeholder={
                                <SidebarSectionPlaceholder
                                  marker="settled-placeholder"
                                  label={gt({ context: "sidebar section" })`Settled`}
                                  showHint={
                                    from !== null &&
                                    (renderedSettledThreads.length === 0 ||
                                      (from === "settled" &&
                                        renderedSettledThreads.length === 1 &&
                                        dragTargetSection !== null &&
                                        dragTargetSection !== "settled"))
                                  }
                                  isDropTarget={dragTargetSection === "settled"}
                                />
                              }
                            >
                              <ul>
                                {renderRows(visibleSettledThreads, "settled")}
                                {!settledCount && (
                                  <li>
                                    <p>{gt`No settled conversations`}</p>
                                  </li>
                                )}
                                {settledShelfExpanded && hiddenSettledCount > 0 ? (
                                  <li className="list-none">
                                    <button
                                      type="button"
                                      data-sidebar-row="settled:more"
                                      data-sidebar-parent="shelf:settled"
                                      aria-disabled={olderSettledShelf.loading}
                                      onClick={() => {
                                        if (olderSettledShelf.loading) return;
                                        olderSettledShelf.retry();
                                        // A failed page was already counted when it was first asked for.
                                        if (!olderSettledFailed) showMoreSettled();
                                      }}
                                      className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default"
                                    >
                                      {/* Plus means "add", so revealing more uses a chevron. */}
                                      <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                                      {olderSettledShelf.loading
                                        ? gt`Loading`
                                        : olderSettledFailed
                                          ? gt`Could not load older threads. Retry`
                                          : gt`${plural(
                                              {
                                                count: Math.min(
                                                  hiddenSettledCount,
                                                  THREAD_LIST_SETTLED_PAGE_COUNT,
                                                ),
                                              },
                                              {
                                                one: part`Show ${{
                                                  count: Math.min(
                                                    hiddenSettledCount,
                                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                                  ),
                                                }} more`,
                                                other: part`Show ${{
                                                  count: Math.min(
                                                    hiddenSettledCount,
                                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                                  ),
                                                }} more`,
                                              },
                                            )}`}
                                    </button>
                                  </li>
                                ) : null}
                              </ul>
                            </ConversationDrawer>
                          )}
                          {archiveDrawer}
                        </ul>
                      </li>,
                    );
                    return items;
                  })()}
                </ul>
              </SidebarSortableContext>
            </DndContext>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      {selectionMode &&
        (projectFolders === null ? (
          <ConversationSelection {...selection} />
        ) : (
          <ProjectSelection
            {...selection}
            canArchive={
              canAct && selected.every((thread) => threadRuntimeCanArchive(thread.runtime))
            }
            canSnooze={
              selected.length > 0 &&
              canOperateThreads(selected, true) &&
              selected.every(
                (thread) =>
                  serverConfigs.has(thread.environmentId) && canSnooze(thread, { now: snoozeNow }),
              )
            }
          />
        ))}
      <SidebarChromeFooter
        isElectron={isElectron}
        onNewProject={showAddProject}
        onShowTeam={teamFolder ? showTeam : undefined}
      />
      {actionsDialog}
      {illustratingProject && (
        <Suspense fallback={null}>
          <IllustrationDialog
            key={JSON.stringify([illustratingProject.environmentId, illustratingProject.id])}
            group={illustratingProject}
            currentModel={
              threads.find(
                (thread) =>
                  thread.projectId === illustratingProject.id &&
                  thread.environmentId === illustratingProject.environmentId &&
                  threadShellKey(thread) === routeThreadKey,
              )?.modelSelection ?? null
            }
            onClose={() => setIllustrationKey(null)}
          />
        </Suspense>
      )}
      {removingProject && (
        <Suspense fallback={null}>
          <ProjectRemovalReview
            key={removingProject.projectKey}
            group={removingProject}
            sameNamed={projectGroups.filter(
              (other) =>
                other.projectKey !== removingProject.projectKey &&
                other.displayName === removingProject.displayName,
            )}
            dialog
            onClose={() => setRemovingProjectKey(null)}
            onRemoved={(members) => {
              setRemovingProjectKey(null);
              clearSelection();
              const all = members.length === removingProject.memberProjects.length;
              if (all && projectScopeKeys.includes(removingProject.projectKey)) {
                setProjectScopeKeys(
                  projectScopeKeys.filter((key) => key !== removingProject.projectKey),
                );
              }
              const active = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
              const losesThread =
                active &&
                members.some(
                  (member) =>
                    member.environmentId === active.environmentId && member.id === active.projectId,
                );
              const currentRoute = resolveThreadRouteTarget(
                router.state.matches.at(-1)?.params ?? {},
              );
              const losesDraft =
                all &&
                members.some((member) => activeDraftKey === `${member.environmentId}:${member.id}`);
              const losesOverview =
                all &&
                router.state.location.pathname ===
                  router.buildLocation({
                    to: "/projects/$projectKey",
                    params: { projectKey: projectKeyToPath(removingProject.projectKey) },
                  }).pathname;
              if (
                losesOverview ||
                (losesThread && readRouteThreadKey(router) === routeThreadKey) ||
                (losesDraft &&
                  currentRoute?.kind === "draft" &&
                  currentRoute.draftId === routeDraftIdForRows)
              ) {
                return router.navigate({ to: "/", replace: true });
              }
              return undefined;
            }}
          />
        </Suspense>
      )}
      {inspected && (
        <ConversationDetails
          thread={inspected}
          project={projectByKey.get(`${inspected.environmentId}:${inspected.projectId}`) ?? null}
          onClose={() => setInspecting(null)}
          onOpen={() => {
            setInspecting(null);
            void navigateToThread(scopeThreadRef(inspected.environmentId, inspected.id));
          }}
        />
      )}
      {railHost !== null && !isMobile
        ? createPortal(<SidebarRailNav threads={threads} isElectron={isElectron} />, railHost)
        : null}
    </SidebarFolderDrop>
  );
});
