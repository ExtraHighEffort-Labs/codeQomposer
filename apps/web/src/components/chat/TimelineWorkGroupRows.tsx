import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { ActivityFact, ActivityLabel } from "./ActivityLabel";
import { liveWorkEntryRowLabel, waitingQuestion } from "./activityLabel.logic";
import { PlanStateGlyph } from "./PlanStateGlyph";
import { TurnHead } from "./TimelineTurnHead";
import { WorkLogButton, WorkLogChevron, WorkLogList, WorkLogRow } from "./WorkLog";
import {
  type WorkEntryIconName,
  toolGroupSummaryIconName,
  workEntryIconName,
} from "@t3tools/client-runtime/work-log/entry-icon";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { type ToolActivityIcon } from "@t3tools/contracts";
import {
  liveThoughtLine,
  resolveViewedImageAsset,
  workEntriesViewedImagePaths,
} from "@t3tools/client-runtime/work-log/presentation";
import { resolveWorkGroupScrollAnchor } from "@t3tools/client-runtime/work-log/scroll-anchor";
import { useAssetUrls } from "~/assets/assetUrls";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { memo, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { escapeAsterisksOutsideMath } from "~/markdown/wordsHast";
import { assetMediaActionsSource } from "./ChatMarkdownMedia";
import { ChevronRightIcon, Minimize2Icon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import {
  liveWorkEntryLabel,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { cn } from "~/lib/utils";
import { textDirection, type TextDirection } from "~/textDirection";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type WorkGroupViewedImage,
  type TimelineWorkEntry,
  type TimelineRow,
} from "./timelineRowContext";
import { ProviderStartingIcon } from "./ProviderStartingIcon";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import {
  sliceThoughtPreviewSource,
  thoughtPreviewDirection,
  thoughtPreviewMarkdown,
} from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow, WORK_GROUP_ROOM_VAR } from "./TimelineWorkGroupRows.logic";
import { LiveLogStart, LiveStamp, LiveTimelineHeader, type LiveTimelineView } from "./LiveTimeline";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { StopToolCallButton, useStoppableToolCall } from "./StopToolCallButton";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
}: {
  anchorKey: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  isExpandedToolGroup: boolean;
  displayLabel?: string | undefined;
}) {
  const { workspaceRoot, routeThreadKey } = use(TimelineRowCtx);
  const gt = useGT();
  const nonEmptyEntries = groupedEntries.filter(
    (entry) => entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(entry),
  );

  if (nonEmptyEntries.length === 0) return null;
  if (isExpandedToolGroup && nonEmptyEntries.every((entry) => entry.itemType === "reasoning")) {
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    return (
      <ExpandedWorkGroupEntries
        key={`${routeThreadKey}:${anchorKey}`}
        anchorKey={anchorKey}
        entries={nonEmptyEntries}
        groupedEntries={groupedEntries}
        workspaceRoot={workspaceRoot}
      />
    );
  }

  return (
    <section aria-label={gt`Activity`}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          groupAnchorKey={anchorKey}
        />
      ))}
    </section>
  );
});

function WorkingTimer({ createdAt }: { createdAt: string }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(
        () => formatWorkingTimerNow(createdAt, activeThreadEnvironmentId, m),
        true,
      )}
      className="tabular-nums"
    />
  );
}

const groupedWorkEntryHeight = 28;
const workGroupOverflowAllowance = 2 * groupedWorkEntryHeight;
const workGroupOverflowAllowanceVar = "--work-group-overflow-allowance";

// The thumbnail strip below the group is its own virtualized row, so the gallery an expanded
// entry opens is built from the same entries rather than from the strip's mounted images.
function useWorkGroupViewedImages(
  groupedEntries: ReadonlyArray<TimelineWorkEntry>,
): ReadonlyArray<WorkGroupViewedImage> {
  const { threadRef, workspaceRoot, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const gt = useGT();
  const fallbackName = gt({ context: "fallback name of an image without alt text" })`image`;
  const viewed = threadRef
    ? workEntriesViewedImagePaths(groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const environmentId = threadRef?.environmentId ?? activeThreadEnvironmentId;
  const urls = useAssetUrls(
    environmentId,
    viewed.map(({ asset }) => asset.resource),
  );
  return viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot,
        }),
      },
    };
  });
}

function ExpandedWorkGroupEntries({
  anchorKey,
  entries,
  groupedEntries,
  workspaceRoot,
}: {
  anchorKey: string;
  entries: TimelineWorkEntry[];
  groupedEntries: ReadonlyArray<TimelineWorkEntry>;
  workspaceRoot: string | undefined;
}) {
  const { workGroupViewState: viewState, onToggleWorkEntry, onWorkGroupOpen } = use(TimelineRowCtx);
  const gt = useGT();
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  // Capture the pre-change edge once per incoming array, before new layout
  // metrics arrive. Edge/viewport changes never turn a status update into a follow.
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const viewedImages = useWorkGroupViewedImages(groupedEntries);
  const groupView = {
    state: viewState,
    viewedImages,
    onToggleEntry: () => onToggleWorkEntry(anchorKey),
  };
  const updateScrollFades = useStableCallback(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    // The room shrinks as the composer grows. A list resting at its end stays there, or it would
    // stop following new work.
    if (
      !fades.bottom &&
      element.clientHeight < fades.viewportHeight &&
      element.style.getPropertyValue(WORK_GROUP_ROOM_VAR) !== ""
    ) {
      element.scrollTop = element.scrollHeight;
    }
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  });

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      // Bootstrap can report the restored target before the DOM has applied it.
      // Reconcile once at load, before releasing the measured anchor row.
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the list and its content to set the height limit and scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    let hasAllowance = false;
    const setAllowance = (allowed: boolean) => {
      hasAllowance = allowed;
      element.style.setProperty(
        workGroupOverflowAllowanceVar,
        `${allowed ? workGroupOverflowAllowance : 0}px`,
      );
    };
    const overflow = () => element.scrollHeight - element.clientHeight;
    const updateLayout = () => {
      // Fractional zoom can round scrollHeight 1px above clientHeight on content that fits.
      if (!hasAllowance && overflow() <= workGroupOverflowAllowance - 1) setAllowance(true);
      // Content can measure taller with the allowance than without it, so it is checked once
      // applied; otherwise each resize it causes would undo it and the list would never settle.
      if (hasAllowance && overflow() > 1) setAllowance(false);
      updateScrollFades();
    };
    // Once, before the first paint. Resizing the list from its own observer would loop.
    onWorkGroupOpen();
    updateLayout();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, updateLayout);
  }, [onWorkGroupOpen, updateScrollFades]);

  const renderEntry = ({ item }: { item: TimelineWorkEntry }) => (
    <div className="min-h-7">
      <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
    </div>
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? groupedWorkEntryHeight) - groupedWorkEntryHeight,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewCtx value={groupView}>
      <WorkLogList>
        <LegendList
          ref={listRef}
          data={entries}
          extraData={workspaceRoot}
          keyExtractor={workEntryKey}
          renderItem={renderEntry}
          estimatedItemSize={groupedWorkEntryHeight}
          drawDistance={240}
          recycleItems
          {...(initialScrollIndex ? { initialScrollIndex } : {})}
          maintainScrollAtEnd={
            appendState.follow ? { animated: false, on: { dataChange: true } } : false
          }
          maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
          // Measure the restored row even when an intra-row offset puts its
          // estimated bounds outside the list's small bootstrap render window.
          {...(restoringPosition && initialScrollIndex
            ? { alwaysRender: { indices: [initialScrollIndex.index] } }
            : {})}
          maintainVisibleContentPosition
          onLoad={handleLoad}
          onScroll={handleScroll}
          onLayout={updateScrollFades}
          onItemSizeChanged={updateExpandedContentHeight}
          tabIndex={0}
          role="region"
          aria-label={gt`Tool calls`}
          data-tool-group-scroll
          style={{
            maxHeight: `max(min(18rem, 50dvh) + ${expandedContentHeight}px + var(${workGroupOverflowAllowanceVar}, 0px), var(${WORK_GROUP_ROOM_VAR}, 0px))`,
          }}
          className={cn(
            "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            getVirtualizedScrollFadeClassName(fades),
          )}
        />
      </WorkLogList>
    </WorkGroupViewCtx>
  );
}

const workEntryKey = (entry: TimelineWorkEntry) => entry.id;

type WorkAgents = Extract<TimelineRow, { kind: "turn-fold" }>["agents"];

export function ActiveAgentCount({ agents }: { agents: WorkAgents }) {
  const gt = useGT();
  const count = agents?.running ?? 0;
  if (count === 0) return null;
  return (
    <>
      {" "}
      ·{" "}
      {gt`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`}
    </>
  );
}

export function WorkDisclosure({
  expanded,
  loading,
  onToggle,
  agents,
  label,
}: {
  expanded: boolean;
  loading?: boolean;
  onToggle: () => void;
  agents: WorkAgents;
  label: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      data-scroll-anchor-ignore
      onClick={onToggle}
      aria-busy={loading}
      className="mh-worked"
    >
      <ChevronRightIcon aria-hidden />
      <span>
        {label}
        {!expanded && <ActiveAgentCount agents={agents} />}
      </span>
    </button>
  );
}

export function WorkingTimelineRow({
  row,
  head,
  live,
}: {
  row: Extract<TimelineRow, { kind: "working" }>;
  head: ReactNode;
  live: LiveTimelineView | null;
}) {
  const { onToggleWorkGroup } = use(TimelineRowCtx);
  const { isCompacting, isPreparingWorktree, backgroundWorktreeSetup } =
    use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  // The live header has no disclosure, so collapsed work keeps this row to open it again.
  if (live && !compacting && !isPreparingWorktree && row.agents?.expanded !== false) {
    return (
      <>
        <LiveTimelineHeader view={live} head={head} />
        {backgroundWorktreeSetup && (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        )}
      </>
    );
  }
  const label = isPreparingWorktree ? (
    <T>Setting up worktree…</T>
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} />
  ) : row.createdAt ? (
    <T>
      Working for <WorkingTimer createdAt={row.createdAt} />
    </T>
  ) : (
    <T>Working...</T>
  );
  const agents = row.agents;
  return (
    <TurnHead>
      {head}
      {agents ? (
        <WorkDisclosure
          label={label}
          expanded={agents.expanded}
          agents={agents}
          onToggle={() => onToggleWorkGroup(agents.groupId, row.id)}
        />
      ) : (
        <span className="mh-working select-none">
          <PlanStateGlyph state="inProgress" className="size-3.5 shrink-0 text-run" />
          <span>{label}</span>
        </span>
      )}
      {backgroundWorktreeSetup ? (
        <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
      ) : null}
    </TurnHead>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt`Setup script`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt`Background setup is still running: ${{ scriptName }}. Show setup progress.`}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

// Keep the last few real calls visible. Opening the group hands off to the full virtualized list.
function LiveToolTrail({
  row,
  children,
}: {
  row: Extract<TimelineRow, { kind: "thinking" | "work-live" }>;
  children: ReactNode;
}) {
  const start = use(LiveLogStart);
  if (start === undefined || row.expanded || !row.groupedEntries?.length) return children;
  const recent: TimelineWorkEntry[] = [];
  for (let i = row.groupedEntries.length - 1; i >= 0 && recent.length < 4; i--) {
    const entry = row.groupedEntries[i]!;
    if (entry.itemType === "reasoning" || (row.kind === "work-live" && entry.id === row.entry.id))
      continue;
    recent.unshift(entry);
  }
  if (!recent.length) return children;
  return (
    <div className="cq-run-trail">
      <span className="cq-run-stream" aria-hidden ref={observeVisibleAnimation}>
        <i />
      </span>
      <WorkGroupSection anchorKey={row.id} groupedEntries={recent} isExpandedToolGroup={false} />
      {children}
    </div>
  );
}

export function ThinkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "thinking" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const {
    isCompacting,
    isPreparingWorktree,
    liveAnswerPreview,
    providerStartingLabel,
    providerStarting,
  } = use(TimelineRowActivityCtx);
  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
  // A failed group keeps this disclosure while an approval waits, but nothing is thinking then.
  const live = ctx.pendingApprovals.size === 0;
  const label =
    (providerStartingLabel === null ? null : m(providerStartingLabel)) ??
    row.label ??
    liveAnswerPreview ??
    gt`Thinking`;
  const activity = (
    <LiveActivityRow
      label={
        providerStartingLabel === null && row.label === undefined && liveAnswerPreview !== null ? (
          liveAnswerPreview
        ) : (
          <ActivityLabel text={label} />
        )
      }
      dir={textDirection(label)}
      iconName={row.label === undefined ? "brain" : "bot"}
      iconNode={
        providerStarting === null ? undefined : (
          <ProviderStartingIcon
            environmentId={ctx.activeThreadEnvironmentId ?? null}
            instanceId={providerStarting.instanceId}
            driver={providerStarting.driver}
          />
        )
      }
      active={live}
      trailing={row.groupId === undefined ? null : <WorkLogChevron open={row.expanded === true} />}
    />
  );
  const { groupId } = row;
  if (groupId === undefined) return activity;
  return (
    <LiveToolTrail row={row}>
      <button
        type="button"
        className="mh-live"
        aria-expanded={row.expanded === true}
        onClick={() => ctx.onToggleWorkGroup(groupId, row.id)}
      >
        {activity}
      </button>
    </LiveToolTrail>
  );
}

function LiveActivityRow({
  label,
  entry,
  dir,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  active = false,
  waiting = false,
  trailing,
}: {
  label: ReactNode;
  entry?: TimelineWorkEntry;
  /** The direction of a label the agent wrote. */
  dir?: TextDirection | undefined;
  iconName: WorkEntryIconName;
  /** Replaces the named icon and the running mark. */
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  active?: boolean;
  /** It is your answer the row waits for. */
  waiting?: boolean;
  trailing?: ReactNode;
}) {
  const gt = useGT();
  const running = active && !failed;
  const liveLog = use(LiveLogStart) !== undefined;
  return (
    <WorkLogRow
      state={failed ? "failed" : running && !waiting && !iconNode ? "running" : undefined}
      icon={
        iconNode ? (
          <span className="flex size-4 items-center justify-center">{iconNode}</span>
        ) : running && (!liveLog || waiting) ? (
          <PlanStateGlyph state={waiting ? "needsReview" : "inProgress"} className="size-4" />
        ) : (
          <span
            className="flex size-4 items-center justify-center"
            role={failed ? "img" : undefined}
            aria-label={failed ? gt`Tool call failed` : undefined}
          >
            <ToolActivityIconView
              icon={toolIcon}
              fallbackName={iconName}
              className="block size-4 shrink-0 stroke-2"
              muted={toolIcon !== undefined}
            />
          </span>
        )
      }
      label={
        <span className="block truncate" dir={dir}>
          {label}
        </span>
      }
      trailing={
        <>
          {failed && !toolIconAcceptsTint(toolIcon) ? (
            <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
          {liveLog && <LiveStamp entry={entry} active={running && !waiting} />}
          {trailing}
        </>
      }
    />
  );
}

export function LiveWorkEntryTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.entry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const threadTarget = useThreadReadTarget(
    row.entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const stoppable = useStoppableToolCall(row.entry.projectedItem);
  const liveLog = use(LiveLogStart) !== undefined;
  const active = row.active && !(liveLog && row.entry.toolLifecycleStatus === "completed");
  const label = liveWorkEntryLabel(row.entry, ctx.workspaceRoot, active, m, ctx.windowsHost);
  const threadLabel = threadReadLabel(label, row.entry, threadTarget, m);

  const item = row.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;

  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const rowLabel = liveWorkEntryRowLabel(row.entry, label, active, ctx.workspaceRoot, m);
  const question = waitingQuestion(row.entry);
  const thoughtLine =
    row.thought && !row.expanded
      ? liveThoughtLine(row.thought.detail ?? "", sliceThoughtPreviewSource)
      : "";
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;
  const thoughtPreview =
    !thoughtIsStatus && row.entry.itemType === "reasoning"
      ? sliceThoughtPreviewSource(row.entry.detail ?? label)
      : null;

  return (
    <LiveToolTrail row={row}>
      <div className="flex items-end gap-1">
        <button
          type="button"
          className="mh-live"
          aria-label={
            failed
              ? gt`${{ label: `${thoughtLine ? `${thoughtLine} ` : ""}${threadLabel?.text ?? rowLabel.text}` }}, tool call failed`
              : undefined
          }
          aria-expanded={row.expanded}
          onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
        >
          {thoughtLine ? (
            <WorkLogRow
              icon={
                <span className="flex size-4 items-center justify-center">
                  <ToolActivityIconView
                    icon={undefined}
                    fallbackName="brain"
                    className="block size-4 shrink-0 stroke-2"
                    muted={false}
                  />
                </span>
              }
              label={
                <span className="line-clamp-4 w-fit text-start" dir={textDirection(thoughtLine)}>
                  <ChatMarkdown
                    inline
                    text={escapeAsterisksOutsideMath(thoughtLine)}
                    cwd={ctx.markdownCwd}
                    parseRawHtml={false}
                    extensions={thoughtPreviewMarkdown(gt`Thought`)}
                  />
                </span>
              }
              wrapLabel
            />
          ) : null}
          <LiveActivityRow
            label={
              thoughtIsStatus ? (
                active ? (
                  gt`Thinking`
                ) : (
                  gt`Thought`
                )
              ) : thoughtPreview !== null ? (
                <ChatMarkdown
                  inline
                  text={thoughtPreview}
                  cwd={ctx.markdownCwd}
                  parseRawHtml={false}
                  extensions={
                    active
                      ? thoughtPreviewMarkdown(gt`Thinking`)
                      : thoughtPreviewMarkdown(gt`Thought`, "text")
                  }
                />
              ) : threadLabel ? (
                <ThreadReadLabel label={threadLabel} linked={false} />
              ) : (
                <ActivityLabel
                  text={rowLabel.text}
                  target={rowLabel.target}
                  sentence={rowLabel.sentence}
                  detail={question}
                />
              )
            }
            dir={thoughtPreview === null ? undefined : thoughtPreviewDirection(thoughtPreview)}
            iconName={workEntryIconName(row.entry)}
            toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
            failed={failed}
            entry={row.entry}
            active={active}
            waiting={question !== null}
            trailing={
              <>
                {(!liveLog || failed || row.entry.itemType === "file_change") && (
                  <ActivityFact
                    entry={row.entry}
                    running={active && !failed && question === null}
                  />
                )}
                <WorkLogChevron open={row.expanded} />
              </>
            }
          />
        </button>
        {/* Beside the row, not in it: a button cannot hold another one. */}
        {stoppable && !row.expanded ? (
          <div className="flex h-7 shrink-0 items-center">
            <StopToolCallButton environmentId={ctx.activeThreadEnvironmentId} row={stoppable} />
          </div>
        ) : null}
      </div>
    </LiveToolTrail>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  return (
    <WorkGroupHeader
      label={row.summary}
      sentence={row.summaryKind !== "reasoning"}
      iconName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}
      toolIcon={row.toolIcon ?? serverIcon}
      failed={row.hasFailure}
      expanded={row.expanded}
      createdAt={row.createdAt}
      timestampFormat={ctx.timestampFormat}
      onToggle={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    />
  );
}

function WorkGroupHeader(props: {
  label: string;
  sentence: boolean;
  iconName: WorkEntryIconName;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean | undefined;
  expanded: boolean;
  createdAt: string;
  timestampFormat: TimestampFormat;
  onToggle: () => void;
}) {
  const gt = useGT();
  const liveLog = use(LiveLogStart) !== undefined;
  return (
    <WorkLogButton
      aria-label={props.failed ? gt`${{ label: props.label }}, tool call failed` : props.label}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      icon={
        <ToolActivityIconView
          icon={props.toolIcon}
          fallbackName={props.iconName}
          className="size-4 shrink-0 stroke-2"
          muted={props.toolIcon !== undefined}
        />
      }
      label={
        <span className="block truncate">
          <ActivityLabel text={props.label} sentence={props.sentence} />
        </span>
      }
      trailing={
        <>
          {liveLog ? (
            <LiveStamp createdAt={props.createdAt} />
          ) : (
            <TimelineRowTimestamp
              createdAt={props.createdAt}
              timestampFormat={props.timestampFormat}
            />
          )}
          {props.failed ? (
            <span className="mh-act-fact" data-tone="bad">
              <XIcon aria-hidden className="size-3 self-center" />
              {gt`Failed`}
            </span>
          ) : null}
          <WorkLogChevron open={props.expanded} />
        </>
      }
    />
  );
}
