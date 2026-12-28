import { formatModelSlugName } from "@t3tools/shared/model";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { asLaunchingThread } from "@t3tools/client-runtime/state/thread-inbox";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { ThreadTerminalStatusButton } from "../ThreadStatusIndicators";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { formatWorktreePathForDisplay } from "../../worktreeCleanup";
import { projectIconTintClassName } from "../../projectIconColors";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { useSupportsMultiplePullRequests } from "~/hooks/useSupportsMultiplePullRequests";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import { useDraggable } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";

import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import { type EnvironmentThreadSearchMatch } from "@t3tools/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadProviderStack,
  workingDurationShownMs,
} from "@t3tools/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectIconColor,
  type ProjectRole,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  AudioLinesIcon,
  ArrowRightLeftIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  EllipsisIcon,
  FlagTriangleRightIcon,
  FolderGit2Icon,
  GitBranchIcon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  memo,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { msg, mSource, T, useGT, useMessages, Var, plural, part, n } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

import { useRightPanelStore } from "../../rightPanelStore";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useUiStateStore } from "../../uiStateStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { vcsEnvironment, vcsBranchRevalidation } from "../../state/vcs";
import { useSharedThreadPullRequestBadge } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { formatUpcomingTimestamp, parseTimestampDate } from "../../timestampFormat";
import type { SidebarThreadSummary } from "../../types";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  shouldRecedeThreadListRow,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  animateSidebarLayoutChanges,
  resolveSidebarRowAccessibility,
  type SidebarDropVerb,
  type SidebarSection,
  resolveThreadLastVisitedAt,
  resolveWorkingStartedAt,
  useRetainedValue,
  withoutRemovedCheckout,
  useSidebarRowSubscriptionLease,
  setFileDragActive,
} from "../Sidebar.logic";
import { resolveLocalCheckoutBranchMismatch } from "../BranchToolbar.logic";
import {
  ThreadLinkedIssueBadgeControl,
  ThreadPullRequestBadgeControl,
  ThreadPullRequestsMiniList,
  ThreadWorktreeIndicator,
  prStatusIndicator,
  terminalStatusFromRunningIds,
  type TerminalStatusIndicator,
  useLinkedThreadPullRequestWithSupport,
  ThreadSearchPullRequestNumber,
} from "../ThreadStatusIndicators";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { useQuietThreadShell } from "../../state/entities";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { ThreadSearchMatchExcerpt } from "../ThreadSearchMatch";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { Badge } from "../ui/badge";
import { InlineButton } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarThreadHostPressureIcon,
  SidebarThreadHostPressureLine,
} from "./SidebarThreadHostPressure";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  resolveSidebarRowLines,
  sidebarRowItemFlexClassName,
  type SidebarRowItemId,
  type SidebarRowLayout,
  type SidebarRowToken,
  type SidebarRowVisibleLine,
} from "./sidebarRowLayout";
import { useThreadIntentPrefetch } from "./useThreadIntentPrefetch";
import { ActivityShimmerOverlay } from "../chat/TimelineRowParts";
import { PlanStateGlyph, type PlanState } from "../chat/PlanStateGlyph";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { visibleClock } from "~/lib/visibleClock";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { resolvePostcardRowTag } from "./PostcardRow.logic";
import { PostcardRowStatus } from "./PostcardRowStatus";
import { WorkingActivityLabel } from "./PostcardWorking";
import { ProjectSymbol } from "./ProjectSymbol";

// The fields thread rows show. Provider status pushes refresh `checkedAt`,
// status and auth on every provider; leaving those out keeps each
// environment's map, and every memoized row, stable across them.
export type SidebarProviderEntry = Pick<
  ProviderInstanceEntry,
  | "instanceId"
  | "driverKind"
  | "enabled"
  | "displayName"
  | "accentColor"
  | "acpRegistryAgentId"
  | "acpRegistryIconUrl"
  | "models"
>;
function PendingSyncLabel() {
  return (
    <SharedTooltipTrigger render={<span />} label={<T>Waiting to sync with its environment</T>}>
      <T>Pending</T>
    </SharedTooltipTrigger>
  );
}

// Subscribes to the minute tick itself, so only the label re-renders each
// minute. The minute is passed as the clock so it is the formatter's input.
export function RelativeTimeLabel(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  return props.timestamp === null
    ? null
    : formatCompactRelativeTime(props.timestamp, m, Date.parse(`${nowMinute}:00.000Z`));
}

export function SnoozeWakeLabel(props: { snoozedUntil: string }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  return snoozeWakeLabel(props.snoozedUntil, { now: `${nowMinute}:00.000Z` }, m);
}

function RowWakeLabel(props: { snoozedUntil: string; timestampFormat: TimestampFormat }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  return formatUpcomingTimestamp(
    props.snoozedUntil,
    props.timestampFormat,
    Date.parse(`${nowMinute}:00.000Z`),
    undefined,
    m,
  );
}

export function JumpHintBadge(props: { label: string }) {
  return (
    <Kbd aria-hidden data-jump-hint>
      {props.label}
    </Kbd>
  );
}

function WorkingDuration(props: { environmentId: EnvironmentId; startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <WorkingDurationLabel environmentId={props.environmentId} startedMs={startedMs} />;
}

// Self-ticking on the shared clock, keeping the snapshot stable until the displayed duration changes.
function WorkingDurationLabel(props: { environmentId: EnvironmentId; startedMs: number }) {
  const readShownMs = () =>
    workingDurationShownMs(
      toServerClock(props.environmentId, secondTick.getSnapshot()) - props.startedMs,
    );
  const clock = visibleClock(secondTick, useOwnerWindow());
  const shownMs = useSyncExternalStore(clock.subscribe, readShownMs, readShownMs);
  const messages = useMessages();
  return <span className="tabular-nums">{formatWorkingDurationLabel(shownMs, messages)}</span>;
}

function terminalProcessLabel(count: number, resolve: MessageResolver): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} terminal process running`,
        other: part`${{ count }} terminal processes running`,
      },
    )}`,
  );
}

// The compact provider's account tab ring reaches past the icon's right edge, and the tab hangs
// below it. A clipped line ending in it keeps room past its right edge without moving its items.
const LINE_BADGE_ROOM_CLASS_NAME = "-mr-0.75 pr-0.75";

export function SidebarProviderStack(props: {
  thread: SidebarThreadSummary;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const stack = resolveThreadProviderStack(props.thread);
  const currentInstanceId = stack[stack.length - 1]!;
  const currentEntry = props.providerEntryByInstanceId.get(currentInstanceId) ?? null;
  if (currentEntry === null) return null;
  const showInstanceBadge = shouldShowInstanceBadge(
    currentEntry,
    props.providerEntryByInstanceId.values(),
  );
  const current = (
    <ProviderInstanceIcon
      driverKind={currentEntry.driverKind}
      displayName={currentEntry.displayName}
      accentColor={currentEntry.accentColor}
      acpRegistryAgentId={currentEntry.acpRegistryAgentId}
      acpRegistryIconUrl={currentEntry.acpRegistryIconUrl}
      showBadge={showInstanceBadge}
      size="compact"
      iconClassName="opacity-60"
    />
  );
  if (stack.length === 1) {
    return <span className="inline-flex shrink-0 items-center">{current}</span>;
  }
  return (
    <span className="inline-flex shrink-0 items-center">
      {stack.slice(0, -1).map((instanceId) => {
        const entry = props.providerEntryByInstanceId.get(instanceId);
        if (entry === undefined) return null;
        return (
          <ProviderInstanceIcon
            key={instanceId}
            // The next icon overlaps this one. The mask cuts a circle around that icon's whole box
            // out of it, in rem so the cut follows the interface font size.
            className="-mr-1.5 [mask-image:radial-gradient(circle_at_0.78125rem_50%,transparent_0.5625rem,black_0.59375rem)]"
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            iconClassName="size-3 opacity-35 grayscale"
          />
        );
      })}
      {current}
    </span>
  );
}

type ThreadRoleIdentity = Pick<ProjectRole, "name" | "shortLabel">;

function threadRowHeading(
  thread: SidebarThreadSummary,
  role: ThreadRoleIdentity | undefined,
  resolve: MessageResolver = mSource,
) {
  const { title } = thread;
  if (!role) return { title, label: title, badge: null };

  const text = title.trim();
  // Numbered launch placeholders are only provisional until the first message.
  const numberedPlaceholder =
    thread.latestUserMessageAt === null && thread.latestRun === null && / thread \d+$/u.test(text);
  const placeholder =
    !text || (!thread.source.titleRenamed && (text === "New thread" || numberedPlaceholder));
  const label = placeholder
    ? `${role.name} · ${resolve(msg("New chat"))}`
    : text === role.name
      ? title
      : `${role.name} · ${title}`;
  return {
    title: placeholder ? label : title,
    label,
    badge: (
      <Badge variant="secondary" aria-hidden="true" dir="auto">
        {role.shortLabel}
      </Badge>
    ),
  };
}

function SidebarThreadTooltip({
  thread,
  title,
  project,
  projectIconFallbacks,
  projectDisplayName,
  environmentLabel,
  environmentMachine,
  providerEntry,
  providerEntryByInstanceId,
  showInstanceBadge,
  modelInstanceId,
  modelLabel,
  branchMismatch,
  terminalStatus,
  terminalProcessCount,
}: {
  thread: SidebarThreadSummary;
  title: string;
  project: ProjectFaviconProject | null;
  projectIconFallbacks: ReadonlyArray<ProjectFaviconProject>;
  projectDisplayName: string | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  providerEntry: SidebarProviderEntry | null;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  showInstanceBadge: boolean;
  modelInstanceId: string;
  modelLabel: string;
  branchMismatch: {
    threadBranch: string;
    currentBranch: string;
  } | null;
  terminalStatus: TerminalStatusIndicator | null;
  terminalProcessCount: number;
}) {
  const driverKind = providerEntry?.driverKind ?? null;
  const worktreePath = thread.worktreePath?.trim();
  const previousProviderNames = thread.providerInstanceHistory
    .filter((instanceId) => instanceId !== modelInstanceId)
    .map((instanceId) => providerEntryByInstanceId.get(instanceId)?.displayName ?? instanceId);
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  const gt = useGT();
  const m = useMessages();
  return (
    <ThreadHoverCard
      title={title}
      footer={
        supportsMultiplePullRequests &&
        thread.pullRequests.some((link) => link.source !== "stack-dismissed") ? (
          <div className="border-t border-border/60 pt-2 pl-0.5 text-xs text-muted-foreground">
            <ThreadPullRequestsMiniList
              environmentId={thread.environmentId}
              projectId={thread.projectId}
              pullRequests={thread.pullRequests}
            />
          </div>
        ) : null
      }
    >
      {projectDisplayName ? (
        <div className="flex min-w-0 items-center gap-2">
          {project ? (
            <ProjectFavicon
              project={project}
              fallbackProjects={projectIconFallbacks}
              className="size-3 shrink-0"
            />
          ) : null}
          <div
            className="min-w-0 truncate text-foreground/75"
            dir={textDirection(projectDisplayName)}
          >
            {projectDisplayName}
          </div>
        </div>
      ) : null}
      {environmentLabel ? (
        <div className="flex min-w-0 items-center gap-2">
          <EnvironmentMachineIcon
            kind={environmentMachine}
            className="size-3 shrink-0 stroke-muted-foreground"
          />
          <div
            className="min-w-0 truncate text-foreground/75"
            dir={textDirection(environmentLabel)}
          >
            {environmentLabel}
          </div>
        </div>
      ) : null}
      {thread.branch ? (
        <div className="flex min-w-0 items-center gap-2">
          <GitBranchIcon className="size-3 shrink-0 stroke-muted-foreground" />
          <MiddleTruncate value={thread.branch} className="flex" />
        </div>
      ) : null}
      {worktreePath ? (
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2Icon className="size-3 shrink-0 stroke-muted-foreground" />
          <MiddleTruncate value={formatWorktreePathForDisplay(worktreePath)} className="flex" />
        </div>
      ) : null}
      <SidebarThreadHostPressureLine environmentId={thread.environmentId} threadId={thread.id} />
      {branchMismatch ? (
        <div className="flex min-w-0 items-start gap-2 text-warning">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
          <div className="min-w-0 flex-1 wrap-break-word">
            <T>You're currently checked out on another branch.</T>
          </div>
        </div>
      ) : null}
      {driverKind ? (
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={driverKind}
            displayName={
              providerEntry?.displayName ?? thread.runtime?.providerName ?? modelInstanceId
            }
            accentColor={providerEntry?.accentColor}
            acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
            acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
            showBadge={showInstanceBadge && providerEntry?.accentColor !== undefined}
            badgeContent="none"
            badgeClassName="h-2 min-w-2 px-0"
            iconClassName="size-3 shrink-0 opacity-60"
          />
          <div className="min-w-0 truncate text-foreground/75">
            {showInstanceBadge && providerEntry
              ? `${modelLabel} · ${providerEntry.displayName}`
              : modelLabel}
          </div>
        </div>
      ) : null}
      {previousProviderNames.length > 0 ? (
        <div className="flex min-w-0 items-center gap-2">
          <ArrowRightLeftIcon className="size-3 shrink-0 stroke-muted-foreground" />
          <div className="min-w-0 truncate text-foreground/75">
            <T>
              Handed off from <Var>{previousProviderNames.join(", ")}</Var>
            </T>
          </div>
        </div>
      ) : null}
      {terminalStatus ? (
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon aria-hidden className={cn("size-3 shrink-0", terminalStatus.colorClass)} />
          <div className="min-w-0 truncate text-foreground/75">
            {terminalProcessLabel(terminalProcessCount, m)}
          </div>
        </div>
      ) : null}
      {thread.runtime?.lastError ? (
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            thread.runtime.lastErrorClass === "usage_limit" ? "text-warning" : "text-error",
          )}
        >
          <CircleAlertIcon className="size-3 shrink-0 stroke-current" />
          <div className="min-w-0 truncate">
            {thread.runtime.lastErrorClass === "usage_limit"
              ? gt`Usage limit reached`
              : gt`Error occurred`}
          </div>
        </div>
      ) : null}
    </ThreadHoverCard>
  );
}

function SnoozeMenuButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId;
}) {
  const { open, onOpenChange, onSnooze, timestampFormat, environmentId } = props;
  const gt = useGT();
  const messages = useMessages();
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages)
    : [];
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={gt`Snooze thread`}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                className="inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
              />
            }
          />
        }
        label={gt`Snooze thread`}
      >
        <ClockIcon className="size-3" />
      </SharedTooltipTrigger>
      <MenuPopup side="bottom" align="end">
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={(event) => {
              event.stopPropagation();
              const picked = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                environmentId,
                messages,
              );
              if (picked) onSnooze(picked);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async (event) => {
            event.stopPropagation();
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

type SortableThreadRowBag = Pick<
  ReturnType<typeof useSortable>,
  "listeners" | "setNodeRef" | "transform" | "transition" | "isDragging"
>;

const draftSurfaceClassName = "bg-warning/4 hover:bg-warning/8";
const draftPenClassName = "size-3 shrink-0 text-warning-foreground";

/**
 * The offset of the group heading being dragged, set on each of its member rows. The heading
 * writes it in the commit that moves it, so the group moves in one frame. On the list, each move
 * would restyle every row.
 */
export const SIDEBAR_GROUP_DRAG_OFFSET = "--sidebar-group-drag-y";
// useSortable memoizes on its `disabled` object, so a fresh one per render
// re-renders every row and marker on each sidebar update.
export const SIDEBAR_SORTABLE_DRAG_DISABLED = { draggable: true } as const;
export const SIDEBAR_SORTABLE_DRAG_ENABLED = { draggable: false } as const;

// Takes the row's props rather than a render function: a closure from the
// sidebar body is new on every sidebar render, which rebuilt the bag and
// re-rendered every memoized row with it.
type SortableProps = Omit<SidebarThreadRowProps, "sortable"> & {
  sortableId: string;
  sortableDisabled: boolean;
  contextDrag: boolean;
};

type RowUpdate = (entry: IntersectionObserverEntry) => void;
const observedRows = new Map<Element, RowUpdate>();
let observer: IntersectionObserver | undefined;

function watchRow(row: Element, update: RowUpdate) {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) observedRows.get(entry.target)?.(entry);
    },
    { scrollMargin: "640px 0px" },
  );
  observedRows.set(row, update);
  observer.observe(row);
  return () => {
    observedRows.delete(row);
    observer?.unobserve(row);
  };
}

type FolderWatch = { near: boolean; listeners: Set<(near: boolean) => void> };
const observedFolders = new Map<Element, FolderWatch>();
let folderObserver: IntersectionObserver | undefined;

function watchPlaceholder(row: Element, update: RowUpdate) {
  const folder = row.parentElement;
  if (
    !folder?.classList.contains("cq-postcard-rows") ||
    !("scrollMargin" in IntersectionObserver.prototype)
  ) {
    return watchRow(row, update);
  }

  folderObserver ??= new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const group = observedFolders.get(target);
        if (!group || group.near === isIntersecting) continue;
        group.near = isIntersecting;
        for (const notify of group.listeners) notify(isIntersecting);
      }
    },
    // Start observing placeholders before they reach the row observer's 640px preload band.
    { scrollMargin: "1280px 0px" },
  );
  let group = observedFolders.get(folder);
  if (!group) {
    group = { near: false, listeners: new Set() };
    observedFolders.set(folder, group);
    folderObserver.observe(folder);
  }
  let release = group.near ? watchRow(row, update) : undefined;
  const onProximity = (near: boolean) => {
    release?.();
    release = near ? watchRow(row, update) : undefined;
  };
  group.listeners.add(onProximity);
  return () => {
    release?.();
    group.listeners.delete(onProximity);
    if (group.listeners.size === 0) {
      observedFolders.delete(folder);
      folderObserver?.unobserve(folder);
    }
  };
}

// Keep every navigation target in the tree, but only subscribe to live state and
// install drag handlers close to the viewport. A focused row must never be recycled.
export const SortableThreadRow = memo(function SortableThreadRow({
  defer,
  ...props
}: SortableProps & { defer?: boolean }) {
  const [visible, setVisible] = useState(false);
  const [height, setHeight] = useState<number>();
  const focusOnMount = useRef(false);
  const deferred =
    defer &&
    !props.isActive &&
    !props.isRouteThread &&
    !props.isRenaming &&
    typeof IntersectionObserver !== "undefined";
  const observe = (node: HTMLElement | null) => {
    if (!node) return;
    if (focusOnMount.current) {
      focusOnMount.current = false;
      node.querySelector<HTMLElement>("[data-sidebar-row]")?.focus({ preventScroll: true });
    }
    if (!deferred) return;
    // Live rows need their own exit measurement even when a jump skips the entire folder.
    const watch = visible ? watchRow : watchPlaceholder;
    return watch(node, (entry) => {
      if (entry.isIntersecting) {
        setVisible(true);
      } else if (visible && !node.matches(":focus-within, [data-menu], [data-reply-open]")) {
        if (entry.boundingClientRect.height > 0) setHeight(entry.boundingClientRect.height);
        setVisible(false);
      }
    });
  };
  if (!deferred || visible) {
    return <LiveThreadRow {...props} observe={defer ? observe : undefined} />;
  }
  const inFolder = props.variant.startsWith("folder");
  const inDrawer = props.variant === "slim";
  const inGroup = isOutlineVariant(props.variant);
  const threadRef = scopeThreadRef(props.thread.environmentId, props.thread.id);
  const heading = threadRowHeading(props.thread, props.roleIdentity);
  return (
    <li
      ref={observe}
      data-thread-item={props.sortableId}
      data-drawer={inDrawer || undefined}
      data-nested={props.nested || undefined}
      data-in-group={inGroup || undefined}
      className="cq-thread-item relative list-none"
      style={{
        // watchRow already tracks proximity. Keep the fixed-size placeholder isolated without a
        // second visibility check for every offscreen thread.
        contain: "strict",
        height:
          height ??
          (inGroup
            ? props.layout.bottom.length > 0
              ? 52
              : 37
            : inFolder
              ? // A nested row also holds the panel's row gap inside its own box.
                (props.variant === "folder" ? 34 : 49) + (props.nested ? 6 : 0)
              : props.projectDisplayName
                ? 52
                : 37),
      }}
    >
      <button
        type="button"
        className="block size-full truncate px-2 text-left"
        aria-label={props.roleIdentity ? heading.label : undefined}
        data-sidebar-row={props.sortableId}
        data-sidebar-parent={props.navigationParent}
        onClick={(event) => props.onThreadClick(event, threadRef)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) {
            focusOnMount.current = true;
            setVisible(true);
          }
        }}
      >
        {heading.badge ? (
          <span className="flex min-w-0 items-center gap-1.5">
            {heading.badge}
            <span className="min-w-0 truncate" dir={textDirection(heading.title)}>
              {heading.title}
            </span>
          </span>
        ) : (
          heading.title
        )}
      </button>
    </li>
  );
});

function LiveThreadRow(
  props: SortableProps & { observe: ((node: HTMLElement) => (() => void) | undefined) | undefined },
) {
  const { sortableId, sortableDisabled, contextDrag, observe, ...rowProps } = props;
  const canOperateThread = useEnvironmentScope(
    rowProps.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortableId,
    disabled:
      sortableDisabled || !canOperateThread
        ? SIDEBAR_SORTABLE_DRAG_DISABLED
        : SIDEBAR_SORTABLE_DRAG_ENABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // dnd-kit memoizes each field but not the bag, so the memoized row would
  // rerender on every shell update without this.
  const bag = {
    listeners,
    setNodeRef: !observe
      ? setNodeRef
      : (node: HTMLElement | null) => {
          setNodeRef(node);
          if (!node) return;
          const release = observe(node);
          return () => {
            release?.();
            setNodeRef(null);
          };
        },
    // A drag gives every row a zero offset when it finds its first target. Null keeps the rows
    // that stay in place from rendering again.
    transform: contextDrag || (transform?.y === 0 && transform.scaleY === 1) ? null : transform,
    transition:
      contextDrag && isDragging ? "transform var(--motion-base) var(--ease-out)" : transition,
    isDragging: isDragging && !contextDrag,
  };
  // Quiet shells skip opens increments and running streaming-tick count/preview churn.
  const liveThread = useQuietThreadShell(
    scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id),
  );
  // A runtime on the arranged copy but not the run-less live shell is the list's launch overlay.
  const thread =
    liveThread === null
      ? rowProps.thread
      : rowProps.thread.runtime !== null
        ? asLaunchingThread(liveThread)
        : liveThread;
  // Keyed by variant so a card/slim switch remounts the row.
  return (
    <SidebarThreadRow
      key={rowProps.variant}
      {...rowProps}
      thread={thread}
      sortable={bag}
      canOperateThread={canOperateThread}
    />
  );
}
export type SidebarSweepAction = "settle" | "unsettle" | "unsnooze";
const dropVerbBadge: Record<SidebarDropVerb, ReactNode> = {
  pin: (
    <>
      <PinIcon aria-hidden className="size-3" />
      <T>Pin</T>
    </>
  ),
  unpin: (
    <>
      <PinOffIcon aria-hidden className="size-3" />
      <T>Unpin</T>
    </>
  ),
  settle: (
    <>
      <CircleCheckIcon aria-hidden className="size-3" />
      <T>Settle</T>
    </>
  ),
  unsettle: (
    <>
      <Undo2Icon aria-hidden className="size-3" />
      <T>Unsettle</T>
    </>
  ),
  wake: (
    <>
      <AlarmClockOffIcon aria-hidden className="size-3" />
      <T>Wake</T>
    </>
  ),
};

type RowGlyph = { readonly state: PlanState; readonly className?: string };

/** The glyph a status leads with. Its words are beside it or in the row's name, never color alone. */
const STATUS_GLYPHS = {
  working: { state: "inProgress" },
  waiting: { state: "queued" },
  input: { state: "needsReview" },
  action: { state: "needsReview" },
  request: { state: "needsReview" },
  approval: { state: "needsReview" },
  limited: { state: "paused", className: "text-you-text" },
  failed: { state: "failed" },
  done: { state: "done", className: "text-ok" },
} as const satisfies Record<string, RowGlyph>;

type TopStatusKind = keyof typeof STATUS_GLYPHS | "woke" | "connection";

export function TopStatusIcon(props: { icon: TopStatusKind; className?: string | undefined }) {
  const className = cn("size-3.5 shrink-0", props.className);
  switch (props.icon) {
    case "connection":
      return <UnplugIcon aria-hidden className={className} />;
    case "woke":
      return <AlarmClockIcon aria-hidden className={className} />;
    case "working":
      return <AudioLinesIcon aria-hidden className={className} />;
    default: {
      const glyph: RowGlyph = STATUS_GLYPHS[props.icon];
      return <PlanStateGlyph state={glyph.state} className={cn(className, glyph.className)} />;
    }
  }
}

/** A thread's status as rows show it: label, icon and color. Null when there is nothing to show. */
export function resolveThreadStatusPresentation(
  gt: ReturnType<typeof useGT>,
  input: {
    readonly status: ThreadListStatus;
    /** The thread works on an active goal. */
    readonly goal: boolean;
    readonly woke: boolean;
    readonly unread: boolean;
  },
): { readonly label: string; readonly icon: TopStatusKind; readonly className: string } | null {
  switch (input.status) {
    case "preparing":
    case "working":
      return {
        label:
          input.status === "preparing"
            ? gt`Setting up`
            : input.goal
              ? gt({ context: "thread status: working on a goal" })`Goal`
              : gt({ context: "thread status" })`Working`,
        icon: "working",
        className: "text-info-foreground",
      };
    case "waiting":
      return {
        label: gt({ context: "thread status" })`Waiting`,
        icon: "waiting",
        className: "text-muted-foreground",
      };
    case "approval":
      return {
        label: gt({ context: "thread status: needs approval" })`Approval`,
        icon: "approval",
        className: "text-you-text",
      };
    case "input":
      return {
        label: gt({ context: "thread status: needs user input" })`Input`,
        icon: "input",
        className: "text-you-text",
      };
    case "action":
      return {
        label: gt({
          context:
            "thread status: the agent waits until the user does something outside the thread",
        })`Needs you`,
        icon: "action",
        className: "text-you-text",
      };
    case "request":
      return {
        label: gt({ context: "thread status: guest request" })`Request`,
        icon: "request",
        className: "text-you-text",
      };
    case "limited":
      return {
        label: gt({ context: "thread status: usage limited" })`Limited`,
        icon: "limited",
        className: "text-you-text",
      };
    case "failed":
      return {
        label: gt({ context: "thread status" })`Failed`,
        icon: "failed",
        className: "text-error-foreground",
      };
    default:
      if (input.woke) {
        return {
          label: gt({ context: "thread status: woke from snooze" })`Woke`,
          icon: "woke",
          className: "text-warning-foreground",
        };
      }
      return input.unread
        ? {
            label: gt({ context: "thread status" })`Done`,
            icon: "done",
            className: "text-success-foreground",
          }
        : null;
  }
}

/** Resolves a thread row's status and its end-slot label; null `topStatus` leaves the slot to time. */
export function resolveSidebarThreadStatus(
  thread: SidebarThreadSummary,
  lastVisitedAt: string | undefined,
  wokeAt: string | null,
  gt: ReturnType<typeof useGT>,
) {
  const isUnread = hasUnseenCompletion({ ...thread, lastVisitedAt });
  const status = resolveThreadListRowStatus({ ...thread, lastVisitedAt });
  const wokeAtDate = wokeAt === null ? null : parseTimestampDate(wokeAt);
  const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
  const isWoke =
    wokeAtDate !== null &&
    (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
    thread.settledOverride !== "settled";
  const topStatus =
    status === "connecting" || status === "reconnecting" || status === "offline"
      ? {
          label:
            status === "connecting"
              ? gt`Connecting`
              : status === "reconnecting"
                ? gt`Reconnecting`
                : gt`Offline`,
          icon: "connection" as const,
          className: "text-muted-foreground",
        }
      : resolveThreadStatusPresentation(gt, {
          status,
          goal: thread.goal?.status === "active",
          woke: isWoke,
          unread: isUnread,
        });
  return { status, topStatus, isWoke, isUnread };
}

export function ThreadTopStatusLabel(props: {
  topStatus: NonNullable<ReturnType<typeof resolveSidebarThreadStatus>["topStatus"]>;
  status: ThreadListStatus;
  thread: Pick<SidebarThreadSummary, "environmentId" | "latestRun" | "runtime">;
}) {
  const { topStatus, status, thread } = props;
  const durationStart =
    status === "preparing" || status === "working"
      ? resolveWorkingStartedAt(thread)
      : status === "waiting"
        ? (thread.latestRun?.completedAt ?? null)
        : null;
  return (
    <span className={cn("inline-flex items-center gap-1 font-medium", topStatus.className)}>
      <TopStatusIcon icon={topStatus.icon} />
      {/* Not a live region: a collapsed sidebar is inert, so
          BackgroundThreadAnnouncer and the open thread's
          timeline speak status changes instead. */}
      {topStatus.label}
      {durationStart !== null ? (
        <span aria-hidden>
          <WorkingDuration environmentId={thread.environmentId} startedAt={durationStart} />
        </span>
      ) : null}
    </span>
  );
}

type SidebarThreadRowProps = {
  thread: SidebarThreadSummary;
  roleIdentity?: ThreadRoleIdentity | undefined;
  // "folder" is a one-line row inside a project panel, drawn by PostcardRow.css;
  // "folder-multiline" adds the layout's other line items under it.
  // The outline variants sit under a thread group.
  variant:
    | "card"
    | "slim"
    | "folder"
    | "folder-multiline"
    | "folder-pin"
    | "outline"
    | "folder-outline";
  /** Outline rows: the last row ends the group's tint. */
  lastInGroup?: boolean | undefined;
  /** The heading of this row's group is being dragged, and the row moves with it. */
  followsGroupDrag?: boolean | undefined;
  /** While this row is dragged: whether the drop puts it in a group. Null when it is not dragged. */
  dragInGroup?: boolean | null | undefined;
  /** Outline rows: the group's color, drawn behind the row. */
  groupTint?: ProjectIconColor | undefined;
  layout: SidebarRowLayout;
  // Joins a panel row to the parent thread listed above it. One level deep.
  nested?: boolean;
  familyExpanded?: boolean;
  onToggleFamily?: (threadKey: string) => void;
  quickReply?: ReactNode;
  selectionMode: boolean;
  isSelected: boolean;
  navigationParent?: string | undefined;
  /** On the Working tab: a running row says what it is doing and for how long. */
  showsActivity?: boolean | undefined;
  /** Read by the list motion, which fades a row that moves into or out of Working. */
  section?: SidebarSection | undefined;
  variantAction: SidebarSweepAction;
  serverConfigured: boolean;
  isPinned: boolean;
  sortable?: SortableThreadRowBag | undefined;
  dropVerb: SidebarDropVerb | null;
  dragOverPinned: boolean;
  sweepAction: SidebarSweepAction | null;
  snoozedUntil: string | null;
  wokeAt: string | null;
  isActive: boolean;
  // Set on the active row only; scrolls it into view when a reveal is owed.
  revealRef?: ((row: HTMLElement, threadKey: string) => (() => void) | undefined) | undefined;
  // Unlike isActive, never true for the ancestor standing in for an open
  // subagent: drafts and PR clicks care about which composer is on screen.
  isRouteThread: boolean;
  // Read at click time; a prop would re-render every row on entering or leaving a thread route.
  readOpensPullRequestsInRightPanel: () => boolean;
  jumpLabel: string | null;
  currentEnvironmentId: string | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  scratchMachineLabel: string | null;
  project: EnvironmentProject | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
  projectDisplayName: string | null;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  timestampFormat: TimestampFormat;
  onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
  /** Enter and Space, where the list opens a row differently from the badges inside it. */
  onThreadOpen?: ((threadRef: ScopedThreadRef) => void) | undefined;
  onStartRename: (threadRef: ScopedThreadRef, title: string) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: (threadRef: ScopedThreadRef, title: string) => void;
  onCancelRename: () => void;
  isRenaming: boolean;
  renamingTitle: string;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
    custom?: boolean,
  ) => void;
  onSettle: (threadRef: ScopedThreadRef) => void;
  onActionSweepStart: (
    threadRef: ScopedThreadRef,
    action: SidebarSweepAction,
    event: PointerEvent,
  ) => void;
  onUnsettle: (threadRef: ScopedThreadRef) => void;
  onSnooze: (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onUnsnooze: (threadRef: ScopedThreadRef) => void;
  onUnpin: (threadRef: ScopedThreadRef) => void;
  onAcknowledgeWoke: (threadRef: ScopedThreadRef, visitedAt: string) => void;
  onFileDropThreads?: ((threadRef: ScopedThreadRef, files: File[]) => void) | undefined;
  /** A sample row in the layout editor: no live git, pull request or issue lookups, no hover card. */
  preview?: boolean | undefined;
};

const isOutlineVariant = (variant: SidebarThreadRowProps["variant"]) =>
  variant === "outline" || variant === "folder-outline";

// Mounted only while renaming, so each rename starts uncommitted.
function ThreadRenameInput(props: {
  title: string;
  onTitleChange: (title: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const gt = useGT();
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      value={props.title}
      dir="auto"
      aria-label={gt`Thread title`}
      onChange={(event) => props.onTitleChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="-mx-1 min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

const ROW_LINES = ["top", "middle", "bottom"] as const satisfies readonly SidebarRowVisibleLine[];

/** Lines joined into one keep a spacer only where it separates two items. */
function withoutStraySpacers(tokens: ReadonlyArray<SidebarRowToken>) {
  return tokens.filter(
    (token, index) =>
      token.id !== "spacer" ||
      (index > 0 &&
        index < tokens.length - 1 &&
        tokens[index - 1]?.id !== "spacer" &&
        tokens.slice(index + 1).some((next) => next.id !== "spacer")),
  );
}

// A group inside a project panel has the project named above it.
function withoutProjectItems(layout: SidebarRowLayout): SidebarRowLayout {
  const keep = (token: SidebarRowToken) => token.id !== "projectIcon" && token.id !== "projectName";
  return {
    ...layout,
    top: layout.top.filter(keep),
    middle: layout.middle.filter(keep),
    bottom: layout.bottom.filter(keep),
  };
}

// A project panel names its project, and its rows keep the time in their own slot.
const PANEL_ROW_OMITS: ReadonlySet<SidebarRowItemId> = new Set([
  "projectIcon",
  "projectName",
  "time",
]);

const NO_INTENT_PREFETCH = {
  onPointerEnter: undefined,
  onPointerLeave: undefined,
  onPointerDown: undefined,
} as const;

export const SidebarThreadRow = memo(function SidebarThreadRow(
  props: SidebarThreadRowProps & { canOperateThread: boolean },
) {
  const gt = useGT();
  const messages = useMessages();
  const {
    isRenaming,
    onCancelRename,
    onCommitRename,
    onContextMenu,
    onFileDropThreads,
    onRenameTitleChange,
    onSettle,
    onActionSweepStart,
    onSnooze,
    onStartRename,
    onThreadActivate,
    onThreadClick,
    onUnsettle,
    onUnsnooze,
    onUnpin,
    onAcknowledgeWoke,
    readOpensPullRequestsInRightPanel,
    renamingTitle,
    thread,
    variant,
    variantAction,
  } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const { canOperateThread, isSelected } = props;
  const canTriageThread = !useEnvironmentScopeDenied(
    thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const pendingSync = useAtomValue(
    threadEnvironment.pendingSyncAtom(thread.environmentId),
    (threads) => threads.has(thread.id),
  );
  const { leaseLiveStatus: leased, rowRef: leaseRowRef } = useSidebarRowSubscriptionLease(
    props.isActive,
  );
  // A preview row draws from its thread alone: its sample checkouts and links don't exist.
  const leaseLiveStatus = leased && !props.preview;
  const { revealRef } = props;
  const rowRef = (row: HTMLElement | null) => {
    const stopReveal = row === null ? undefined : revealRef?.(row, threadKey);
    const releaseLease = leaseRowRef(row);
    if (!stopReveal) return releaseLease;
    return () => {
      stopReveal();
      releaseLease?.();
    };
  };
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const lastVisitedAt = useUiStateStore((state) =>
    resolveThreadLastVisitedAt(thread.lastVisitedAt, state.threadLastVisitedAtById[threadKey]),
  );
  const openPrLink = useOpenPrLink();
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds, messages);
  const terminalProcessCount = runningTerminalIds.length;
  const hasUnsentDraft = useThreadHasUnsentDraft(props.isRouteThread ? null : threadRef);
  const handleDiscardDraftClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    discardComposerDraft(threadRef);
  };

  const gitCwd = thread.worktreePath ?? props.project?.workspaceRoot ?? null;
  const linkedPullRequestStatus = useLinkedThreadPullRequestWithSupport(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,
    thread.pullRequests,
    thread.branchPullRequest,
    thread.projectId,
    props.serverConfigured,
  );
  const branchTarget =
    leaseLiveStatus && (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? { environmentId: thread.environmentId, cwd: gitCwd }
      : null;
  const gitStatus = useEnvironmentQuery(
    branchTarget === null
      ? null
      : vcsEnvironment.branch({
          environmentId: branchTarget.environmentId,
          input: { cwd: branchTarget.cwd },
        }),
  );
  useAtomMount(vcsBranchRevalidation(branchTarget));
  const visibleGitStatus = useRetainedValue(
    JSON.stringify([thread.environmentId, gitCwd]),
    gitStatus.data,
  );
  const checkoutThread = withoutRemovedCheckout(thread, visibleGitStatus, props.project);
  const pr = linkedPullRequestStatus?.pr ?? null;
  const supportsMultiplePullRequests = props.serverConfigured;
  const currentLinkedPr = supportsMultiplePullRequests
    ? resolveThreadCurrentPullRequestLink(thread.pullRequests)
    : null;

  const { isUnread, status, isWoke, topStatus } = resolveSidebarThreadStatus(
    thread,
    lastVisitedAt,
    props.wokeAt,
    gt,
  );
  const shouldRecede = shouldRecedeThreadListRow({
    status,
    isUnread,
    isWoke,
    isActive: props.isActive,
    isSelected,
  });
  const isWokeStatus = topStatus?.icon === "woke";
  const rowGlyph: RowGlyph | null =
    topStatus === null || topStatus.icon === "woke" || topStatus.icon === "connection"
      ? null
      : STATUS_GLYPHS[topStatus.icon];
  const inFolder = variant.startsWith("folder");
  const postcardTag =
    inFolder && !isWokeStatus
      ? resolvePostcardRowTag({
          status,
          isUnread,
          hasUnsentDraft,
          latestRun: thread.latestRun,
        })
      : null;
  const needsYou =
    postcardTag === "approval" ||
    postcardTag === "input" ||
    postcardTag === "action" ||
    postcardTag === "request";
  const showsActivity =
    props.showsActivity === true &&
    (postcardTag === "working" || postcardTag === "preparing" || postcardTag === "waiting");
  const factId = useId();
  const [replyOpen, setReplyOpen] = useState(false);
  const showReply = needsYou && replyOpen && !props.selectionMode && !!props.quickReply;
  const postcardLabel = needsYou
    ? gt`Needs you`
    : postcardTag === "draft"
      ? gt`Draft`
      : postcardTag === "stopped"
        ? gt`Stopped`
        : (topStatus?.label ?? null);

  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: visibleGitStatus?.refName ?? null,
  });
  const prStatus = prStatusIndicator(pr, linkedPullRequestStatus?.sourceControlProvider, messages);

  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, props.providerEntryByInstanceId.values());
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : formatModelSlugName(thread.modelSelection.model);

  const layout = variant === "folder-outline" ? withoutProjectItems(props.layout) : props.layout;
  const inGroup = isOutlineVariant(variant);
  const isCard = variant === "card" || inGroup;
  const shows = (id: SidebarRowItemId) => !layout.hidden.some((token) => token.id === id);
  // Slim, pinned and one-line rows keep a fixed shape and take from the layout only what it hides.
  const isArranged = isCard || variant === "folder-multiline";
  const isRemote = thread.environmentId !== props.currentEnvironmentId;
  // A scratch chat has no branch, so the machine it runs on takes the branch's place.
  const scratchMachineLabel = checkoutThread.branch ? null : props.scratchMachineLabel;
  const namesScratchMachine =
    scratchMachineLabel !== null && (variant === "folder-pin" || (isArranged && shows("branch")));
  const projectIconFallbacks = props.projectIconFallbacks ?? [];

  const heading = threadRowHeading(thread, props.roleIdentity, messages);
  const detailsTooltip = (
    <SidebarThreadTooltip
      thread={checkoutThread}
      title={heading.label}
      project={props.project}
      projectIconFallbacks={projectIconFallbacks}
      projectDisplayName={props.projectDisplayName}
      environmentLabel={props.environmentLabel}
      environmentMachine={props.environmentMachine}
      providerEntry={providerEntry}
      providerEntryByInstanceId={props.providerEntryByInstanceId}
      showInstanceBadge={showInstanceBadge}
      modelInstanceId={modelInstanceId}
      modelLabel={modelLabel}
      branchMismatch={branchMismatch}
      terminalStatus={terminalStatus}
      terminalProcessCount={terminalProcessCount}
    />
  );

  const threadPrefetch = useThreadIntentPrefetch(threadRef);
  // A preview's sample thread does not exist on the server, so hovering it fetches nothing.
  const intentPrefetch = props.preview || props.selectionMode ? NO_INTENT_PREFETCH : threadPrefetch;
  const handleClick = (event: ReactMouseEvent) => {
    onThreadClick(event, threadRef);
  };
  const wokeAt = isWoke ? props.wokeAt : null;
  const handleDismissWoke = wokeAt === null ? null : () => onAcknowledgeWoke(threadRef, wokeAt);
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onContextMenu(threadRef, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (
      event.key === "F2" &&
      !isRenaming &&
      readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
    ) {
      event.preventDefault();
      onStartRename(threadRef, thread.title);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (props.selectionMode) {
      event.currentTarget.click();
      return;
    }
    (props.onThreadOpen ?? onThreadActivate)(threadRef);
  };
  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
      isRenaming ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if ((event.target as HTMLElement).closest("button, a, input")) return;
    event.preventDefault();
    onStartRename(threadRef, thread.title);
  };
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileDropHandlers = onFileDropThreads
    ? makeWorkspaceFileDropHandlers({
        setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
        addFiles: (files) => {
          onFileDropThreads(threadRef, files);
        },
        addFolders: () => {},
      })
    : null;
  const handleSettleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onSettle(threadRef);
  };
  const handleActionPointerDown = (event: ReactPointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    onActionSweepStart(threadRef, variantAction, event.nativeEvent);
  };
  const handleUnsettleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnsettle(threadRef);
  };
  const handleUnsnoozeClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnsnooze(threadRef);
  };
  const handleUnpinClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnpin(threadRef);
  };
  const handleSnoozePreset = (preset: Pick<SnoozePreset, "snoozedUntil">) => {
    onSnooze(threadRef, preset);
  };
  const [snoozeMenuOpenRaw, setSnoozeMenuOpen] = useState(false);
  // If the turn isn't queued even at zero message age, no clock reading
  // could make it queued. Skip the clock reset and its extra render as the
  // thread streams. Otherwise keep the clock in state so the compiler can't freeze it.
  const snoozeGateKey = hasQueuedTurnStart(thread, { now: thread.latestUserMessageAt ?? "" })
    ? thread
    : null;
  const [snoozeGateClock, setSnoozeGateClock] = useState(() => ({
    key: snoozeGateKey,
    now: new Date().toISOString(),
  }));
  if (snoozeGateClock.key !== snoozeGateKey) {
    // oxlint-disable-next-line react/purity -- Reseeds the snooze gate clock only in the render-phase adjustment that runs when the thread changes.
    setSnoozeGateClock({ key: snoozeGateKey, now: new Date().toISOString() });
  }
  const snoozeGateNow = snoozeGateClock.now;
  const snoozeGateExpiryMs = hasQueuedTurnStart(thread, { now: snoozeGateNow })
    ? Date.parse(thread.latestUserMessageAt ?? "") + QUEUED_TURN_START_GRACE_MS
    : Number.NaN;
  // A gate still closed past its expiry is held by runtime status, not time,
  // so no clock tick can open it.
  const snoozeGateOpensAt =
    Number.isFinite(snoozeGateExpiryMs) && snoozeGateExpiryMs > Date.parse(snoozeGateNow)
      ? snoozeGateExpiryMs + 50
      : null;
  const snoozeGateOpened = useDeadlinePassed(snoozeGateOpensAt);
  if (snoozeGateOpened && snoozeGateOpensAt !== null) {
    setSnoozeGateClock({ key: snoozeGateKey, now: new Date(snoozeGateOpensAt).toISOString() });
  }
  const showSnoozeButton =
    canTriageThread && props.serverConfigured && canSnooze(thread, { now: snoozeGateNow });
  // Closing here, not just masking, keeps the menu from reopening when the button returns.
  if (snoozeMenuOpenRaw && !showSnoozeButton) setSnoozeMenuOpen(false);
  const snoozeMenuOpen = snoozeMenuOpenRaw && showSnoozeButton;
  const jumpHintLabel = snoozeMenuOpen ? null : props.jumpLabel;
  const handlePrClick = (event: ReactMouseEvent<HTMLElement>, targetUrl?: string) => {
    const url = targetUrl ?? pr?.url ?? currentLinkedPr?.url;
    if (!url) return;
    const showInRightPanel = targetUrl !== undefined || readOpensPullRequestsInRightPanel();
    const openedInRightPanel = openPrLink(event, url, showInRightPanel ? threadRef : undefined);
    if (openedInRightPanel && showInRightPanel && !props.isRouteThread) {
      onThreadActivate(threadRef);
    }
  };

  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    variantAction === "unsettle" &&
      !props.isActive &&
      "[&:not(:hover):not(:focus-within)_*:not(.live-activity-focus_*)]:text-secondary-label",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
      : isSelected || props.sweepAction !== null
        ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
        : hasUnsentDraft && !inFolder
          ? cn(draftSurfaceClassName, "text-sidebar-foreground")
          : shouldRecede
            ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
    shouldRecede &&
      !inFolder &&
      (status === "preparing" || status === "working") &&
      "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
    isFileDragOver && "ring-1 ring-inset ring-primary/70",
    isFileDragOver && !props.isActive && !isSelected && "bg-sidebar-row-hover",
    props.sortable?.isDragging &&
      "bg-sidebar bg-linear-to-b from-sidebar-row-active to-sidebar-row-active text-sidebar-foreground opacity-100 shadow-lg",
  );
  const sortable = props.sortable;
  const sortableRootProps = sortable
    ? {
        ref: sortable.setNodeRef,
        style: {
          transform: props.followsGroupDrag
            ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
            : CSS.Translate.toString(sortable.transform),
          transition: props.followsGroupDrag ? "none" : sortable.transition,
          // A zero-height boundary also makes dnd-kit scale the source to
          // zero. Only projected peers use scaleY as a visibility sentinel.
          visibility:
            !sortable.isDragging && !props.followsGroupDrag && sortable.transform?.scaleY === 0
              ? ("hidden" as const)
              : undefined,
        },
        ...sortable.listeners,
      }
    : null;
  const destinationVerb = sortable?.isDragging
    ? props.dropVerb
    : props.sweepAction === "unsnooze"
      ? "wake"
      : props.sweepAction;
  const dragDestination =
    destinationVerb !== null ? (
      <span
        role="status"
        className="pointer-events-none ml-auto inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 text-2xs font-medium text-primary"
      >
        {dropVerbBadge[destinationVerb]}
      </span>
    ) : null;

  const projectLabel =
    variant === "folder-pin"
      ? [
          props.projectDisplayName ?? props.project?.title,
          props.scratchMachineLabel ?? (isRemote ? props.environmentLabel : null),
        ]
          .filter(Boolean)
          .join(" · ")
      : props.projectDisplayName;
  const accessibility = resolveSidebarRowAccessibility({
    title: heading.label,
    // The tag is one short word, so the name adds what is needed and any draft behind it.
    statusLabel: inFolder
      ? [
          postcardTag === "draft" ? null : postcardLabel,
          needsYou ? topStatus?.label : null,
          hasUnsentDraft ? gt`Unsent draft` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : (topStatus?.label ?? null),
    projectDisplayName: projectLabel,
    isActive: props.isActive,
  });

  const titleLine =
    ROW_LINES.find((line) => layout[line].some((token) => token.id === "title")) ?? "top";
  // A spacer on the title's line takes the free space, so the title keeps its natural width.
  const titleStretches = !isCard || !layout[titleLine].some((token) => token.id === "spacer");
  // Cards can let a long title wrap onto a second line; every other row stays one line.
  const titleWraps =
    variant === "card" &&
    layout[titleLine].some((token) => token.id === "title" && token.form === "wrap");
  const title = isRenaming ? (
    <ThreadRenameInput
      title={renamingTitle}
      onTitleChange={onRenameTitleChange}
      onCommit={() => onCommitRename(threadRef, renamingTitle)}
      onCancel={onCancelRename}
    />
  ) : (
    <span
      ref={isRegeneratingTitle ? observeVisibleAnimation : undefined}
      className={cn(
        "cq-thread-title text-start text-sm transition-opacity motion-reduce:transition-none",
        sidebarRowItemFlexClassName({ id: "title", form: null, key: "title" }, titleStretches),
        heading.badge && "min-w-6",
        // Same height reserves the second line for every card.
        titleWraps && layout.keepLines.length > 0 && "min-h-[2lh]",
        shouldRecede ? "font-normal" : "font-medium",
        isRegeneratingTitle
          ? "relative truncate text-muted-foreground"
          : variant !== "slim"
            ? cn(
                titleWraps ? "line-clamp-2 break-words whitespace-normal" : "truncate",
                shouldRecede
                  ? "text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                  : status === "failed" && !isUnread && !isWoke
                    ? "text-sidebar-foreground/95"
                    : "text-sidebar-foreground",
              )
            : cn(
                "truncate group-focus-within/sidebar-row:text-foreground group-hover/sidebar-row:text-foreground",
                shouldRecede
                  ? "text-secondary-label"
                  : props.isActive ||
                      isWoke ||
                      status === "input" ||
                      status === "action" ||
                      status === "request"
                    ? "text-foreground"
                    : isUnread
                      ? "text-muted-foreground"
                      : "text-secondary-label/70",
              ),
      )}
      dir={textDirection(heading.title)}
    >
      {heading.title}
      {isRegeneratingTitle ? (
        <ActivityShimmerOverlay className="truncate">{heading.title}</ActivityShimmerOverlay>
      ) : null}
    </span>
  );

  const prBadgeShape = useSharedThreadPullRequestBadge(
    thread.environmentId,
    thread.projectId,
    supportsMultiplePullRequests ? thread.pullRequests : undefined,
  );
  const openLinkedItems = () => {
    useRightPanelStore.getState().open(threadRef, "pull-requests");
    if (!props.isRouteThread) onThreadActivate(threadRef);
  };
  const prBadge =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr ? (
      <ThreadPullRequestBadgeControl
        render={<InlineButton />}
        badge={prBadgeShape}
        environmentId={thread.environmentId}
        projectId={thread.projectId}
        pullRequests={thread.pullRequests}
        number={pr?.number ?? currentLinkedPr?.number}
        url={pr?.url ?? currentLinkedPr?.url}
        status={prStatus}
        onOpenList={openLinkedItems}
        onOpenPullRequest={handlePrClick}
        side="right"
      />
    ) : null;
  // The line folds on rows with no issues, so the badge must stay null outside the component.
  const issueBadge =
    (thread.issues?.length ?? 0) > 0 ? (
      <ThreadLinkedIssueBadgeControl
        render={
          <InlineButton
            // Starts from the old capped width (icon and 4rem of key) and grows only into room the
            // line's text (grow-[100]) leaves over, so a long key never squeezes a label.
            className="min-w-0 max-w-max shrink basis-[4.875rem] grow"
          />
        }
        environmentId={thread.environmentId}
        threadRef={threadRef}
        issues={thread.issues ?? []}
        liveStatus={leaseLiveStatus}
        onOpenList={openLinkedItems}
        side="right"
        onActivate={() => {
          if (!props.isRouteThread) onThreadActivate(threadRef);
        }}
      />
    ) : null;
  const terminalStatusIcon = (
    <ThreadTerminalStatusButton
      threadRef={threadRef}
      terminalIds={runningTerminalIds}
      onThreadActivate={onThreadActivate}
    />
  );
  const draftIndicator = hasUnsentDraft ? (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={gt`Unsent draft`}
          data-testid={`sidebar-draft-indicator-${thread.id}`}
          className="inline-flex shrink-0 items-center"
        />
      }
      label={gt`Unsent draft`}
    >
      <SquarePenIcon aria-hidden className={draftPenClassName} />
    </SharedTooltipTrigger>
  ) : null;
  const showPin =
    props.isPinned && (!sortable?.isDragging || (props.dragOverPinned && props.dropVerb === null));
  const pinIndicator = showPin ? (
    props.serverConfigured && canOperateThread && !sortable?.isDragging ? (
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt`Unpin thread`}
            onClick={handleUnpinClick}
            className="group/unpin inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={gt`Unpin thread`}
      >
        <PinIcon
          aria-hidden
          className="size-3 shrink-0 group-hover/unpin:hidden group-focus-visible/unpin:hidden"
        />
        <PinOffIcon
          aria-hidden
          className="hidden size-3 shrink-0 group-hover/unpin:block group-focus-visible/unpin:block"
        />
      </SharedTooltipTrigger>
    ) : (
      <PinIcon
        aria-label={gt`Pinned`}
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
    )
  ) : null;

  const inDrawer = variant === "slim";
  const selecting = props.selectionMode;
  const marker = (() => {
    if (selecting) {
      return (
        <span className="cq-thread-box" aria-hidden="true">
          {isSelected && <CheckIcon size={13} />}
        </span>
      );
    }
    if (inFolder && props.onToggleFamily) {
      return (
        <button
          type="button"
          data-thread-fold=""
          data-sidebar-action-for={threadKey}
          aria-label={gt`Related threads for ${{ title: heading.label }}`}
          aria-expanded={props.familyExpanded}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            props.onToggleFamily?.(threadKey);
          }}
        >
          <ChevronRightIcon aria-hidden />
        </button>
      );
    }
    if (variant === "folder-pin" && props.project && shows("projectIcon"))
      return (
        <ProjectSymbol project={props.project} fallbackProjects={projectIconFallbacks} size={18} />
      );
    if (inFolder) return pinIndicator;
    if (inDrawer && props.project && shows("projectIcon"))
      return (
        <ProjectSymbol project={props.project} fallbackProjects={projectIconFallbacks} size={19} />
      );
    if (rowGlyph?.state === "needsReview") {
      return <FlagTriangleRightIcon className="cq-thread-flag" aria-hidden size={17} />;
    }
    if (rowGlyph?.state === "inProgress") {
      return <AudioLinesIcon className="text-info-foreground" aria-hidden size={17} />;
    }
    if (rowGlyph) {
      return <PlanStateGlyph state={rowGlyph.state} className={rowGlyph.className ?? ""} />;
    }
    if (isWokeStatus) return <AlarmClockIcon size={15} aria-hidden />;
    if (topStatus?.icon === "connection") return <UnplugIcon size={15} aria-hidden />;
    if (pinIndicator) return pinIndicator;
    if (draftIndicator) return draftIndicator;
    return <MessageSquareIcon aria-hidden size={15} />;
  })();
  const machineIcon = (
    <EnvironmentMachineIcon
      aria-hidden
      kind={props.environmentMachine}
      className="size-3.5 shrink-0"
    />
  );
  const namedMachineIcon =
    props.environmentLabel === null ? (
      <span className="inline-flex shrink-0 items-center">{machineIcon}</span>
    ) : (
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={props.environmentLabel}
            className="inline-flex shrink-0 items-center"
          />
        }
        label={props.environmentLabel}
      >
        {machineIcon}
      </SharedTooltipTrigger>
    );
  // The icon alone only marks threads that run somewhere else.
  const remoteMachineIcon = isRemote && !namesScratchMachine ? namedMachineIcon : null;
  // Components are created here rather than in itemNode, where the compiler cannot cache them:
  // a fresh element would re-render each one whenever the row does.
  const projectSymbol = props.project ? (
    <ProjectSymbol project={props.project} fallbackProjects={projectIconFallbacks} size={14} />
  ) : null;
  const worktreeIndicator = <ThreadWorktreeIndicator thread={checkoutThread} />;
  // A worktree's own icon names its branch too, so icon only keeps it for worktree threads.
  const branchIcon = checkoutThread.worktreePath?.trim() ? (
    worktreeIndicator
  ) : checkoutThread.branch ? (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={checkoutThread.branch}
          className="inline-flex shrink-0 items-center"
        />
      }
      label={<bdi dir="ltr">{checkoutThread.branch}</bdi>}
    >
      <GitBranchIcon aria-hidden className="size-3 shrink-0" />
    </SharedTooltipTrigger>
  ) : null;
  const branchName = checkoutThread.branch ? (
    <MiddleTruncate value={checkoutThread.branch} showTitle={false} />
  ) : null;
  const providerStack = (
    <SidebarProviderStack
      thread={thread}
      providerEntryByInstanceId={props.providerEntryByInstanceId}
    />
  );
  const runningSubagents = thread.runningSubagentCount ?? 0;
  const subagentsLabel = gt`${plural(
    { count: runningSubagents },
    {
      one: part`${n} subagent running`,
      other: part`${n} subagents running`,
    },
  )}`;
  const subagentsBadge =
    runningSubagents > 0 ? (
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={subagentsLabel}
            className="inline-flex shrink-0 items-center gap-1"
          />
        }
        label={subagentsLabel}
      >
        <BotIcon aria-hidden className="size-3.5 shrink-0" />
        {runningSubagents}
      </SharedTooltipTrigger>
    ) : null;
  const timestamp = (
    <RelativeTimeLabel
      timestamp={
        variantAction === "unsettle"
          ? resolveSettledThreadTimestamp(thread)
          : resolveThreadActivityTimestamp(thread)
      }
    />
  );
  // The status takes the time's place, wherever the layout puts the time.
  const rowStatus = (() => {
    if (pendingSync) return <PendingSyncLabel />;
    if (variantAction === "unsnooze" && props.snoozedUntil !== null) {
      return (
        <span className="cq-thread-wake">
          <RowWakeLabel snoozedUntil={props.snoozedUntil} timestampFormat={props.timestampFormat} />
        </span>
      );
    }
    if (isWokeStatus) {
      return (
        <SharedTooltipTrigger
          holdPositionOnExit
          render={
            <button
              type="button"
              aria-label={gt`Dismiss Woke notification`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                handleDismissWoke?.();
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={gt`Dismiss Woke notification`}
        >
          <AlarmClockIcon aria-hidden className="size-3" />
          <span role="status">
            <T context="thread status: woke from snooze">Woke</T>
          </span>
        </SharedTooltipTrigger>
      );
    }
    if (postcardTag && postcardLabel) {
      const tag = (
        <PostcardRowStatus
          tag={postcardTag}
          label={
            showsActivity ? (
              <WorkingActivityLabel
                thread={thread}
                active={props.isRouteThread}
                nearViewport={leaseLiveStatus}
              />
            ) : (
              postcardLabel
            )
          }
        >
          {showsActivity && (
            <span>
              <WorkingDuration
                environmentId={thread.environmentId}
                startedAt={resolveWorkingStartedAt(thread)}
              />
            </span>
          )}
        </PostcardRowStatus>
      );
      return needsYou && props.quickReply && !selecting ? (
        <button
          type="button"
          data-request-toggle=""
          data-sidebar-action-for={threadKey}
          aria-expanded={showReply}
          aria-label={gt`Needs you · ${{ title: heading.label }}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setReplyOpen(!showReply);
          }}
        >
          {tag}
        </button>
      ) : (
        tag
      );
    }
    if (topStatus && topStatus.icon !== "done") {
      return (
        <span className={cn("cq-thread-status", topStatus.className)} data-status={topStatus.icon}>
          {topStatus.label}
          {isCard && (status === "working" || status === "preparing" || status === "waiting") && (
            <span aria-hidden>
              <WorkingDuration
                environmentId={thread.environmentId}
                startedAt={
                  status === "waiting"
                    ? (thread.latestRun?.completedAt ?? null)
                    : resolveWorkingStartedAt(thread)
                }
              />
            </span>
          )}
        </span>
      );
    }
    return null;
  })();
  const itemNode = (token: SidebarRowToken): ReactNode => {
    const flexClassName = sidebarRowItemFlexClassName(token, titleStretches);
    switch (token.id) {
      case "title":
        return heading.badge && !isRenaming ? (
          <>
            {heading.badge}
            {title}
          </>
        ) : (
          title
        );
      case "projectIcon":
        return projectSymbol;
      case "projectName":
        return projectLabel ? (
          <span className={cn("truncate", flexClassName)} dir={textDirection(projectLabel)}>
            {projectLabel}
          </span>
        ) : null;
      case "environment":
        if (token.form === "compact") return remoteMachineIcon;
        return props.environmentLabel === null || namesScratchMachine ? null : (
          <span className={cn("flex items-center gap-1.5", flexClassName)}>
            {machineIcon}
            <span className="min-w-0 truncate" dir={textDirection(props.environmentLabel)}>
              {props.environmentLabel}
            </span>
          </span>
        );
      case "branch":
        if (token.form === "compact") return namesScratchMachine ? namedMachineIcon : branchIcon;
        if (namesScratchMachine) {
          return (
            <span className={cn("flex items-center gap-1.5", flexClassName)}>
              {machineIcon}
              <span className="min-w-0 truncate">{scratchMachineLabel}</span>
            </span>
          );
        }
        return branchName ? (
          <span className={cn("flex items-center gap-1.5", flexClassName)}>
            {worktreeIndicator}
            <span className="flex min-w-0">{branchName}</span>
          </span>
        ) : null;
      case "terminals":
        return runningTerminalIds.length > 0 ? terminalStatusIcon : null;
      case "subagents":
        return subagentsBadge;
      case "pullRequest":
        return prBadge;
      case "issues":
        return issueBadge;
      case "agents":
        return providerStack;
      case "spacer":
        return <span className={flexClassName} />;
      case "time":
        return (
          <span className="min-w-0 shrink-[0.01] truncate text-xs font-normal tabular-nums">
            {rowStatus ?? timestamp}
          </span>
        );
    }
  };
  // Each item is built once per render, though line folding asks for it before the line draws it.
  const builtNodes = new Map<string, ReactNode>();
  const nodeFor = (token: SidebarRowToken) => {
    if (!builtNodes.has(token.key)) builtNodes.set(token.key, itemNode(token));
    return builtNodes.get(token.key) ?? null;
  };
  const hasContent = (token: SidebarRowToken) => nodeFor(token) !== null;
  const keepsLines = layout.keepLines.length > 0;
  // A time that ends the title's line sits in the row's end slot, where hover swaps it for the
  // row's controls. A hidden time leaves the slot to the status, so a status never goes missing.
  const timeInEndSlot = !isCard || !shows("time") || layout[titleLine].at(-1)?.id === "time";
  const rowLines = (() => {
    const titleToken = layout[titleLine].find((token) => token.id === "title")!;
    if (isCard) {
      const lines = resolveSidebarRowLines({
        lines: layout,
        titleLine,
        keepLines: layout.keepLines,
        hasContent,
      });
      const tokensFor = (line: SidebarRowVisibleLine) =>
        (lines[line] ?? []).filter((token) => token.id !== "time" || !timeInEndSlot);
      const lineShows = (line: SidebarRowVisibleLine) =>
        lines[line] !== null &&
        (line !== "top" ||
          tokensFor(line).some(
            (token) => token.id !== "spacer" && (keepsLines || hasContent(token)),
          ));
      const others = ROW_LINES.filter((line) => line !== titleLine && lineShows(line));
      return {
        above: others.filter((line) => ROW_LINES.indexOf(line) < ROW_LINES.indexOf(titleLine)),
        title: tokensFor(titleLine),
        below: others.filter((line) => ROW_LINES.indexOf(line) > ROW_LINES.indexOf(titleLine)),
        tokensFor,
      };
    }
    if (variant !== "folder-multiline") {
      return { above: [], title: [titleToken], below: [], tokensFor: () => [] };
    }
    // Panel rows draw the title's line and join every other line into one under it. With no text
    // for that line, its badges move up instead, so a thread without a branch stays one line.
    const panelTokens = (line: SidebarRowVisibleLine) =>
      layout[line].filter((token) => !PANEL_ROW_OMITS.has(token.id));
    const joined = withoutStraySpacers(
      ROW_LINES.filter((line) => line !== titleLine).flatMap(panelTokens),
    );
    const folds =
      joined.length === 0 ||
      (!keepsLines && !joined.some((token) => token.form === "wide" && hasContent(token)));
    return {
      above: [],
      title: folds
        ? [...panelTokens(titleLine), ...joined.filter((token) => token.id !== "spacer")]
        : panelTokens(titleLine),
      below: folds ? [] : (["bottom"] as const),
      tokensFor: () => joined,
    };
  })();
  const renderTokens = (tokens: ReadonlyArray<SidebarRowToken>) =>
    tokens.filter(hasContent).map((token) => <Fragment key={token.key}>{nodeFor(token)}</Fragment>);
  const renderLine = (line: SidebarRowVisibleLine) => (
    <div
      key={line}
      className={cn(
        "cq-thread-subtitle flex min-w-0 items-center gap-1.5 overflow-x-clip",
        LINE_BADGE_ROOM_CLASS_NAME,
        // A kept line holds its height with nothing on it.
        keepsLines && "min-h-4",
      )}
    >
      {renderTokens(rowLines.tokensFor(line))}
    </div>
  );
  // Rows with a fixed shape name their project under the title, except in the panel that names it.
  const subtitle = inDrawer || variant === "folder-pin" ? projectLabel : null;
  const fixedBadges = isArranged ? null : (
    <>
      {shows("terminals") ? terminalStatusIcon : null}
      {shows("issues") ? issueBadge : null}
      {shows("environment") ? remoteMachineIcon : null}
    </>
  );
  // Row marks stay beside the title; anything the layout puts after it follows them.
  const titleEnd = rowLines.title.findIndex((token) => token.id === "title") + 1;
  const lineCount = 1 + rowLines.above.length + rowLines.below.length + (subtitle ? 1 : 0);
  const fact = jumpHintLabel ? (
    <JumpHintBadge label={jumpHintLabel} />
  ) : dragDestination || isRenaming ? (
    dragDestination
  ) : timeInEndSlot ? (
    (rowStatus ?? (shows("time") ? timestamp : null))
  ) : null;
  const quickAction =
    variantAction === "unsnooze"
      ? {
          label: gt`Wake thread now`,
          onClick: handleUnsnoozeClick,
          icon: AlarmClockOffIcon,
        }
      : variantAction === "unsettle"
        ? {
            label: gt`Unsettle thread`,
            onClick: handleUnsettleClick,
            icon: Undo2Icon,
          }
        : {
            label: gt`Settle thread`,
            onClick: handleSettleClick,
            icon: CheckIcon,
          };
  // A thread dragged on its own can land in another group, so it drops its tint.
  const tint = inGroup && props.dragInGroup == null ? props.groupTint : undefined;
  const showActions =
    !selecting && !isRenaming && !sortable?.isDragging && !props.sweepAction && !jumpHintLabel;
  return (
    <li
      data-thread-item={threadKey}
      data-sidebar-section={props.section}
      data-drawer={inDrawer || undefined}
      data-selected={isSelected || undefined}
      data-current={(props.isActive && !inFolder) || undefined}
      data-nested={props.nested || undefined}
      data-in-group={(props.dragInGroup ?? inGroup) || undefined}
      data-reply-open={showReply || undefined}
      data-unread={isUnread || undefined}
      data-double={lineCount > 1 || undefined}
      data-menu={snoozeMenuOpen || undefined}
      {...sortableRootProps}
      {...(fileDropHandlers ?? {})}
      className={cn(
        "cq-thread-item relative list-none [content-visibility:auto]",
        (sortable?.isDragging || props.followsGroupDrag) && "z-20",
        props.followsGroupDrag && "bg-sidebar",
        tint && "isolate",
      )}
      style={{
        ...sortableRootProps?.style,
        // conversation-rows.css reserves up to two lines before a row paints.
        ...(lineCount > 2 ? { containIntrinsicBlockSize: `auto ${lineCount * 19 + 13}px` } : {}),
      }}
    >
      {tint ? (
        // The row's own pseudo-elements draw the group's connector.
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 -z-10 before:absolute before:inset-0",
            props.lastInGroup && "before:rounded-b-md",
            projectIconTintClassName(tint),
          )}
        />
      ) : null}
      <ThreadHoverCardTrigger
        card={detailsTooltip}
        disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging || props.preview}
        render={
          <div
            ref={rowRef}
            role="button"
            tabIndex={0}
            data-sidebar-row={threadKey}
            data-sidebar-parent={props.navigationParent}
            aria-label={accessibility.label}
            aria-describedby={showsActivity ? factId : undefined}
            aria-current={accessibility.current}
            aria-pressed={selecting ? isSelected : undefined}
            data-testid={
              inGroup
                ? "sidebar-row-outline"
                : inFolder
                  ? "sidebar-row-folder"
                  : inDrawer
                    ? "sidebar-row-slim"
                    : "sidebar-row-card"
            }
            aria-busy={isRegeneratingTitle || undefined}
            className={cn(rowSurfaceClassName, "cq-thread-row flex min-w-0 items-center")}
            onClick={handleClick}
            onPointerEnter={intentPrefetch.onPointerEnter}
            onPointerLeave={intentPrefetch.onPointerLeave}
            onPointerDown={intentPrefetch.onPointerDown}
            onDoubleClick={handleDoubleClick}
            onKeyDown={handleKeyDown}
            onContextMenu={handleContextMenu}
          />
        }
      >
        {marker && <span className="cq-thread-marker">{marker}</span>}
        <div className="cq-thread-copy flex min-w-0 flex-1 flex-col">
          {rowLines.above.map(renderLine)}
          <div className={cn("flex min-w-0 gap-1.5", titleWraps ? "items-start" : "items-center")}>
            {renderTokens(rowLines.title.slice(0, titleEnd))}
            {isRegeneratingTitle ? (
              <span role="status" className="sr-only">
                <T>Regenerating title</T>
              </span>
            ) : null}
            {!selecting && postcardTag !== "draft" && marker !== draftIndicator && draftIndicator}
            {!selecting && marker !== pinIndicator && pinIndicator}
            <SidebarThreadHostPressureIcon
              environmentId={thread.environmentId}
              threadId={thread.id}
            />
            {renderTokens(rowLines.title.slice(titleEnd))}
            {!subtitle && fixedBadges}
          </div>
          {rowLines.below.map(renderLine)}
          {subtitle && (
            <div
              className="cq-thread-subtitle flex min-w-0 items-center gap-1.5"
              data-attention={inFolder || undefined}
            >
              <span className="min-w-0 truncate">{subtitle}</span>
              {!inFolder && worktreeIndicator}
              {fixedBadges}
            </div>
          )}
        </div>
        {fact && (
          <span
            id={factId}
            className="cq-thread-end"
            data-important={
              isWokeStatus ||
              pendingSync ||
              !!jumpHintLabel ||
              !!dragDestination ||
              (topStatus && topStatus.icon !== "done") ||
              undefined
            }
          >
            {fact}
          </span>
        )}
      </ThreadHoverCardTrigger>
      {showActions && (
        <div className="cq-thread-tools" onPointerDown={(event) => event.stopPropagation()}>
          {isCard && hasUnsentDraft && (
            <SharedTooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Discard draft`}
                  data-sidebar-action-for={threadKey}
                  onClick={handleDiscardDraftClick}
                />
              }
              label={gt`Discard draft`}
            >
              <XIcon aria-hidden size={14} />
            </SharedTooltipTrigger>
          )}
          {isCard && variantAction === "settle" && showSnoozeButton && (
            <SnoozeMenuButton
              open={snoozeMenuOpen}
              onOpenChange={setSnoozeMenuOpen}
              onSnooze={handleSnoozePreset}
              timestampFormat={props.timestampFormat}
              environmentId={thread.environmentId}
            />
          )}
          {props.serverConfigured && (
            <SharedTooltipTrigger
              side="right"
              render={
                <button
                  type="button"
                  data-sidebar-action-for={threadKey}
                  aria-label={quickAction.label}
                  onClick={quickAction.onClick}
                  onPointerDown={handleActionPointerDown}
                />
              }
              label={quickAction.label}
            >
              <quickAction.icon aria-hidden size={15} />
            </SharedTooltipTrigger>
          )}
          <button
            type="button"
            className="cq-thread-more"
            data-sidebar-action-for={threadKey}
            aria-label={gt`Actions for ${{ title: heading.label }}`}
            aria-haspopup="dialog"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu(
                threadRef,
                { x: rect.right, y: rect.top },
                contextMenuSourceOf(event),
                true,
              );
            }}
          >
            <EllipsisIcon aria-hidden size={17} />
          </button>
        </div>
      )}
      {showReply && props.quickReply}
    </li>
  );
});

// Attached only while the highlighted result should scroll, so React calls it each time the
// highlight lands on a different row: a new query, late rows replacing the first result, or arrow
// keys moving past the scrolled edge.
const scrollHighlightedResultIntoView = (node: HTMLLIElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

export const SidebarSearchResultRow = memo(function SidebarSearchResultRow(props: {
  isSettled: boolean;
  thread: SidebarThreadSummary;
  roleIdentity?: ThreadRoleIdentity | undefined;
  project: EnvironmentProject | null;
  projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
  projectDisplayName: string | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  isHighlighted: boolean;
  isKeyboardHighlighted?: boolean;
  scrollIntoView: boolean;
  isRouteActive: boolean;
  resultId: string;
  resultIndex: number;
  searchMatch: EnvironmentThreadSearchMatch | null;
  searchQuery: string;
  /** The query `searchMatch` was found for, which lags `searchQuery` while a search runs. */
  searchMatchQuery?: string;
  onHighlight: (resultIndex: number) => void;
  onSelect: (thread: SidebarThreadSummary) => void;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
}) {
  const messages = useMessages();
  const thread =
    useQuietThreadShell(scopeThreadRef(props.thread.environmentId, props.thread.id)) ??
    props.thread;
  const heading = threadRowHeading(thread, props.roleIdentity, messages);
  const accessibility = resolveSidebarRowAccessibility({
    title: heading.label,
    statusLabel: null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isRouteActive,
  });
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  // Results only drag out as chat context; the row keeps its own listbox attributes.
  const { listeners: dragListeners, setNodeRef: setDragNodeRef } = useDraggable({
    id: scopedThreadKey(threadRef),
  });
  const { leaseLiveStatus, rowRef: leaseRowRef } = useSidebarRowSubscriptionLease(
    props.isHighlighted || props.isRouteActive,
  );
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const rowRef = (row: HTMLElement | null) => {
    setDragNodeRef(row);
    return leaseRowRef(row);
  };
  const gitCwd = thread.worktreePath ?? props.project?.workspaceRoot ?? null;
  const branchTarget =
    leaseLiveStatus && (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? { environmentId: thread.environmentId, cwd: gitCwd }
      : null;
  const gitStatus = useEnvironmentQuery(
    branchTarget === null
      ? null
      : vcsEnvironment.branch({
          environmentId: branchTarget.environmentId,
          input: { cwd: branchTarget.cwd },
        }),
  );
  useAtomMount(vcsBranchRevalidation(branchTarget));
  const visibleGitStatus = useRetainedValue(
    JSON.stringify([thread.environmentId, gitCwd]),
    gitStatus.data,
  );
  const checkoutThread = withoutRemovedCheckout(thread, visibleGitStatus, props.project);
  const projectIconFallbacks = props.projectIconFallbacks ?? [];
  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: visibleGitStatus?.refName ?? null,
  });
  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, props.providerEntryByInstanceId.values());
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds, messages);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const onFileDropThreads = props.onFileDropThreads;
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
    addFiles: (files) => {
      onFileDropThreads(threadRef, files);
    },
    addFolders: () => {},
  });
  return (
    <li
      ref={props.scrollIntoView ? scrollHighlightedResultIntoView : undefined}
      role="presentation"
      className="list-none"
      {...fileDropHandlers}
    >
      <ThreadHoverCardTrigger
        card={
          <SidebarThreadTooltip
            thread={checkoutThread}
            title={heading.label}
            project={props.project}
            projectIconFallbacks={projectIconFallbacks}
            projectDisplayName={props.projectDisplayName}
            environmentLabel={props.environmentLabel}
            environmentMachine={props.environmentMachine}
            providerEntry={providerEntry}
            providerEntryByInstanceId={props.providerEntryByInstanceId}
            showInstanceBadge={showInstanceBadge}
            modelInstanceId={modelInstanceId}
            modelLabel={modelLabel}
            branchMismatch={branchMismatch}
            terminalStatus={terminalStatus}
            terminalProcessCount={runningTerminalIds.length}
          />
        }
        render={
          <button
            ref={rowRef}
            id={props.resultId}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={props.isHighlighted}
            aria-current={accessibility.current}
            aria-describedby={`${props.resultId}-pr`}
            aria-label={accessibility.label}
            {...dragListeners}
            onMouseMove={() => props.onHighlight(props.resultIndex)}
            // Focus stays in the search box, as for Enter. A focused result would lose focus as
            // the results close, and its recovery scrolls the list away from the opened thread.
            // dnd-kit ignores a prevented press, so the drag listener runs first.
            onPointerDown={(event) => {
              dragListeners?.onPointerDown?.(event);
              event.preventDefault();
            }}
            onClick={() => props.onSelect(props.thread)}
            onContextMenu={(event) => {
              event.preventDefault();
              props.onContextMenu(
                threadRef,
                { x: event.clientX, y: event.clientY },
                contextMenuSourceOf(event),
              );
            }}
            className={cn(
              "cq-thread-result group/sidebar-row flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
              props.isHighlighted || props.isRouteActive
                ? "bg-sidebar-row-active text-sidebar-foreground"
                : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              // Show the focus ring only for keyboard navigation; keep the forced-colors outline for active selection.
              props.isKeyboardHighlighted && "ring-2 ring-inset ring-ring",
              props.isHighlighted &&
                "forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2",
              isFileDragOver && "ring-1 ring-inset ring-primary/70",
              isFileDragOver && !props.isRouteActive && "bg-sidebar-row-hover",
            )}
          />
        }
      >
        {props.project ? (
          <ProjectSymbol
            project={props.project}
            fallbackProjects={projectIconFallbacks}
            size={19}
          />
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2.5">
            {heading.badge}
            <span
              ref={isRegeneratingTitle ? observeVisibleAnimation : undefined}
              className={cn(
                "min-w-0 flex-1 truncate",
                props.isSettled ? "font-normal" : "font-medium",
                isRegeneratingTitle
                  ? "relative text-muted-foreground"
                  : props.isSettled && !props.isHighlighted && !props.isRouteActive
                    ? "text-secondary-label/70 group-hover/sidebar-row:text-foreground"
                    : "text-foreground",
              )}
              dir={textDirection(heading.title)}
            >
              {heading.title}
              {isRegeneratingTitle ? (
                <ActivityShimmerOverlay className="truncate">
                  {heading.title}
                </ActivityShimmerOverlay>
              ) : null}
            </span>
            <span id={`${props.resultId}-pr`} className="contents">
              <ThreadSearchPullRequestNumber
                thread={thread}
                query={props.searchQuery}
                enabled={leaseLiveStatus}
                settled={props.isSettled}
              />
            </span>
            <span className="min-w-8 shrink-0 text-right text-xs text-muted-foreground/55 tabular-nums">
              <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
            </span>
          </span>
          {props.searchMatch ? (
            <ThreadSearchMatchExcerpt
              match={{
                source: props.searchMatch.source,
                snippet: props.searchMatch.snippet,
                query: props.searchMatchQuery ?? props.searchQuery,
              }}
            />
          ) : props.projectDisplayName ? (
            <span className="cq-thread-subtitle truncate">{props.projectDisplayName}</span>
          ) : null}
        </span>
      </ThreadHoverCardTrigger>
    </li>
  );
});
