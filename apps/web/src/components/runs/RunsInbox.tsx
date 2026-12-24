import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Atom } from "effect/reactivity";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  ArrowLeftIcon,
  BadgeCheckIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  Clock3Icon,
  CornerDownRightIcon,
  FileCode2Icon,
  FileDiffIcon,
  FolderIcon,
  GaugeIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  HistoryIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  LockIcon,
  MonitorIcon,
  PauseIcon,
  SearchIcon,
  ShieldCheckIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { environmentThreadDetails } from "../../state/threads";
import { useSidebarRowSubscriptionLease } from "../Sidebar.logic";
import { workingActivity } from "../sidebar/PostcardWorking.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark, RunArt } from "./RunArt";
import {
  attemptRunId,
  basenameOf,
  checkCounts,
  type ElsewhereEntry,
  type FilteredGroup,
  firstOtherRun,
  formatShortClock,
  inboxRows,
  isFocusedStage,
  latestStepTitle,
  modelLabelForChoice,
  progressTicks,
  type ProgressTicks,
  stepTicks,
  type RunSortMode,
  shortCommit,
  summarizeAccount,
} from "./RunsInbox.logic";
import type { RunAttempt, RunFilter, RunGroup, RunItem, RunsView, RunStatus } from "./types";
import "./RunsInbox.css";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function StatusBadge({
  status,
  picked,
  labelOverride,
}: {
  readonly status: RunStatus | "wait";
  readonly picked?: boolean;
  readonly labelOverride?: string;
}) {
  const gt = useGT();
  const kind = picked ? "picked" : status;
  const label =
    labelOverride ??
    (kind === "picked"
      ? gt`Picked`
      : kind === "needs"
        ? gt`Needs you`
        : kind === "working"
          ? gt`Working`
          : kind === "ready"
            ? gt`Ready`
            : kind === "stopped"
              ? gt`Stopped`
              : gt`Awaiting confirmation`);
  const Icon =
    kind === "picked"
      ? BadgeCheckIcon
      : kind === "needs"
        ? CircleAlertIcon
        : kind === "working"
          ? LoaderCircleIcon
          : kind === "ready"
            ? CircleCheckIcon
            : kind === "stopped"
              ? SquareIcon
              : CircleDashedIcon;
  return (
    <span data-ri-st={kind}>
      <Icon size={13} strokeWidth={2} aria-hidden />
      {label}
    </span>
  );
}

function Ticks({
  attempt,
  status,
}: {
  readonly attempt: RunAttempt | null;
  readonly status: RunStatus;
}) {
  return <StepMeter info={progressTicks(attempt, status)} />;
}

function StepMeter({ info }: { info: ProgressTicks | null }) {
  const gt = useGT();
  if (!info) return null;
  const label = gt`${{ done: info.done }} of ${{ total: info.total }} steps complete`;
  return (
    <span data-ri-ticks={info.tone} role="img" aria-label={label}>
      {Array.from({ length: info.cappedTotal }, (_, index) => (
        <s
          key={index}
          data-on={index < info.filled || undefined}
          data-cur={index === info.currentIndex || undefined}
        />
      ))}
    </span>
  );
}

const noActivity = Atom.make(null);

export function LiveProgress({ run, compact = false }: { run: RunItem; compact?: boolean }) {
  const m = useMessages();
  const { rowRef, leaseLiveStatus } = useSidebarRowSubscriptionLease(false);
  const ref = scopeThreadRef(run.shell.environmentId, run.shell.id);
  const detail = useAtomValue(
    leaseLiveStatus ? environmentThreadDetails.quietThreadAtom(ref) : noActivity,
  );
  const projection =
    detail?.projection.thread.projectId === run.shell.projectId ? detail.projection : null;
  const { label, completed, total } = workingActivity(run.shell, projection, m);
  const meter = <StepMeter info={stepTicks(completed, total, "teal", true)} />;
  if (compact) {
    return (
      <>
        <span ref={rowRef} data-ri-mlbl="">
          {label}
        </span>
        {meter}
      </>
    );
  }
  return (
    <>
      {meter}
      <span ref={rowRef} data-ri-prog="">
        <span data-ri-prog-text="">{label}</span>
      </span>
    </>
  );
}

function RunProgressSummary({
  run,
  group,
  hasOtherPicked,
}: {
  readonly run: RunItem;
  readonly group: RunGroup;
  readonly hasOtherPicked: boolean;
}) {
  const gt = useGT();
  const attempt = run.current;
  const result = attempt?.row.result ?? null;
  const fileCount = result?.filesReported ? result.files.length + result.moreFiles : null;
  const checks = result ? checkCounts(result.checks) : null;
  const resumedAt =
    run.picked && run.attempts.length > 1 ? formatShortClock(attempt?.row.result?.startedAt) : null;

  if (run.status === "working") {
    if (!attempt) return <LiveProgress run={run} />;
    const step = latestStepTitle(run);
    return (
      <>
        <Ticks attempt={attempt} status={run.status} />
        <span data-ri-prog="">
          <span data-ri-prog-text="">{step ?? gt`Working…`}</span>
        </span>
      </>
    );
  }

  if (run.status === "needs" && attempt?.lastFile) {
    return (
      <>
        <Ticks attempt={attempt} status={run.status} />
        <span data-ri-prog="">
          <span data-ri-prog-text="">
            {gt`Paused after`} <code data-ri-code="">{basenameOf(attempt.lastFile)}</code>
          </span>
        </span>
      </>
    );
  }

  if (run.status === "needs" && attempt?.reason) {
    return (
      <>
        <Ticks attempt={attempt} status={run.status} />
        <span data-ri-prog="">
          <span data-ri-prog-text="">{attempt.reason}</span>
        </span>
      </>
    );
  }

  if (fileCount !== null || (checks && checks.total > 0)) {
    return (
      <span data-ri-prog="">
        {fileCount !== null ? (
          <>
            <FileDiffIcon size={12} strokeWidth={1.9} aria-hidden />
            <span>{gt`${plural(
              { count: fileCount },
              {
                one: part`${n} file`,
                other: part`${n} files`,
              },
            )}`}</span>
          </>
        ) : null}
        {fileCount !== null && checks && checks.total > 0 ? (
          <span data-ri-dot="" aria-hidden />
        ) : null}
        {checks && checks.total > 0 ? (
          <>
            <ListChecksIcon size={12} strokeWidth={1.9} aria-hidden />
            <span>{gt`${{ passed: checks.passed }}/${{ total: checks.total }} checks`}</span>
          </>
        ) : null}
        {resumedAt ? (
          <>
            <span data-ri-dot="" aria-hidden />
            <span>{gt`Resumed ${{ time: resumedAt }}`}</span>
          </>
        ) : hasOtherPicked && group.comparison ? (
          <>
            <span data-ri-dot="" aria-hidden />
            <span>{gt`Kept for comparison`}</span>
          </>
        ) : null}
      </span>
    );
  }

  if (run.status === "stopped") {
    return (
      <>
        <Ticks attempt={attempt} status={run.status} />
        <span data-ri-prog="">
          <span data-ri-prog-text="">{attempt?.reason ?? gt`Stopped`}</span>
        </span>
      </>
    );
  }

  return (
    <span data-ri-prog="">
      <span data-ri-prog-text="">
        {hasOtherPicked && group.comparison ? gt`Kept for comparison` : run.shell.title}
      </span>
    </span>
  );
}

function GroupBanner({ group, focused }: { readonly group: RunGroup; readonly focused: boolean }) {
  const gt = useGT();
  const baseBranch = group.comparison?.branch ?? group.runs[0]?.shell.branch ?? null;
  const commit = shortCommit(group.comparison?.baseCommit);
  return (
    <div data-ri-banner={focused ? "focused" : "overview"}>
      <RunArt group={group} kind="banner" />
      <span data-ri-bshade="" aria-hidden />
      <div data-ri-bcopy="">
        <div data-ri-bname="">{group.project}</div>
        {!focused && group.prompt ? (
          <div data-ri-bask="">{gt`“${{ prompt: group.prompt }}”`}</div>
        ) : null}
        <div data-ri-bmeta="">
          <span data-ri-bmeta-item="">
            <MonitorIcon size={12} strokeWidth={1.9} aria-hidden />
            {group.machine}
          </span>
          {baseBranch ? (
            <>
              <span data-ri-dot="" aria-hidden />
              <span data-ri-bmeta-item="">
                <GitCommitHorizontalIcon size={12} strokeWidth={1.9} aria-hidden />
                {commit ? `${baseBranch} · ${commit}` : baseBranch}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function RunRow({
  group,
  run,
  selected,
  hasOtherPicked,
  view,
}: {
  readonly group: RunGroup;
  readonly run: RunItem;
  readonly selected: boolean;
  readonly hasOtherPicked: boolean;
  readonly view: RunsView;
}) {
  const gt = useGT();
  const tone = run.picked ? "picked" : run.status === "needs" ? "needs" : undefined;
  const attempt = run.current;
  const resetTime = formatShortClock(run.resetAt ?? attempt?.resetAt);
  const firstAttempt = run.attempts.length > 1 ? run.attempts[0] : null;
  const showWhy = run.status === "needs" && (run.limited || Boolean(attempt?.reason));
  const canOpenAccounts = view.canRetry && attempt?.canResume === true;

  return (
    <li data-ri-run="" data-ri-sel={selected || undefined} data-ri-tone={tone}>
      <button
        type="button"
        data-ri-run-main=""
        aria-current={selected ? "true" : undefined}
        onClick={() => view.onFollow(run)}
      >
        <span data-ri-mk="">
          <ProviderMark entry={run.entry} size={14} />
        </span>
        <span data-ri-rb="">
          <span data-ri-rt="">
            <b>{run.agent}</b>
            <span data-ri-model="">{run.model}</span>
            <span data-ri-grow="" />
            <StatusBadge status={run.status} picked={run.picked} />
          </span>
          <span data-ri-rl="">
            {run.shell.branch ? (
              <span data-ri-br="">
                <GitBranchIcon size={12} strokeWidth={1.9} aria-hidden />
                {run.shell.branch}
              </span>
            ) : null}
            <RunProgressSummary run={run} group={group} hasOtherPicked={hasOtherPicked} />
          </span>
          {run.picked && firstAttempt ? (
            <span data-ri-hist="">
              <HistoryIcon size={12} strokeWidth={1.9} aria-hidden />
              {gt`First attempt saved on ${{ agent: firstAttempt.row.agent }}`}
            </span>
          ) : null}
        </span>
      </button>
      {showWhy ? (
        <div data-ri-why-wrap="">
          <button
            type="button"
            data-ri-why=""
            onClick={() => (canOpenAccounts ? view.onAccounts(run) : view.onFollow(run))}
          >
            <GaugeIcon size={14} strokeWidth={1.9} aria-hidden />
            <span data-ri-why-body="">
              {run.limited ? (
                <>
                  <b>
                    {resetTime
                      ? gt`${{ agent: run.agent }} resets at ${{ time: resetTime }}.`
                      : gt`${{ agent: run.agent }} reached its plan limit.`}
                  </b>{" "}
                  {attempt?.checkpointAt ? gt`Your edits are saved.` : null}
                  {attempt?.pending.length
                    ? ` ${gt`${plural(
                        { count: attempt.pending.length },
                        {
                          one: part`${n} step is pending.`,
                          other: part`${n} steps are pending.`,
                        },
                      )}`}`
                    : null}
                </>
              ) : (
                attempt?.reason
              )}
            </span>
            <ChevronRightIcon size={15} strokeWidth={2} aria-hidden />
          </button>
        </div>
      ) : null}
    </li>
  );
}

function OverviewGroupCard({
  group,
  runs,
  featured,
  view,
}: {
  readonly group: RunGroup;
  readonly runs: readonly RunItem[];
  readonly featured: boolean;
  readonly view: RunsView;
}) {
  const gt = useGT();
  const hasAnyPicked = group.runs.some((run) => run.picked);
  const allReady = group.runs.length > 1 && group.runs.every((run) => run.status === "ready");
  const subtitle = hasAnyPicked
    ? allReady
      ? group.comparison
        ? gt`All ready · nothing applied to ${{ branch: group.comparison.branch }}`
        : gt`Picked`
      : gt`${plural(
          { count: group.runs.filter((run) => run.picked).length },
          {
            one: part`${n} run picked`,
            other: part`${n} runs picked`,
          },
        )}`
    : group.comparison && group.runs.length > 1
      ? gt`${{ count: group.runs.length }} runs · compared side by side`
      : gt`${plural(
          { count: group.runs.length },
          {
            one: part`${n} run`,
            other: part`${n} runs`,
          },
        )}`;

  return (
    <section data-ri-featured={featured ? "" : undefined} data-ri-proj={featured ? undefined : ""}>
      {featured ? (
        <>
          <GroupBanner group={group} focused={false} />
          <div data-ri-nph="">
            <h2 data-ri-pn="">{group.title}</h2>
            <span data-ri-pt="">{subtitle}</span>
          </div>
        </>
      ) : (
        <div data-ri-ph2="">
          <span data-ri-thumb="">
            <RunArt group={group} kind="tile" />
          </span>
          <h2 data-ri-pn="">{group.project}</h2>
          <span data-ri-pt="">{group.title}</span>
        </div>
      )}
      <ul data-ri-runs="">
        {runs.map((run) => (
          <RunRow
            key={run.key}
            group={group}
            run={run}
            selected={view.item.key === run.key}
            hasOtherPicked={hasAnyPicked && !run.picked}
            view={view}
          />
        ))}
      </ul>
    </section>
  );
}

type InboxEntry = FilteredGroup | ElsewhereEntry;

function entryKey(entry: InboxEntry) {
  return "run" in entry ? entry.run.key : entry.group.key;
}

function rowOffsets(
  items: readonly InboxEntry[],
  sizes: ReadonlyMap<string, number>,
  live: boolean,
) {
  const offsets = [0];
  for (const item of items) {
    // Reserve the compact row or the card header and its run rows until measured.
    const estimate = live ? 76 : "run" in item ? 41 : 104 + 58 * (item.runs.length - 1);
    offsets.push(offsets[offsets.length - 1]! + (sizes.get(entryKey(item)) ?? estimate));
  }
  return offsets;
}

function RunWindow({
  items,
  view,
  compact = false,
}: {
  items: readonly InboxEntry[];
  view: RunsView;
  compact?: boolean;
}) {
  return (
    <RunWindowList
      items={items}
      selectedGroup={view.group.key}
      mode={compact ? "compact" : "group"}
      renderRow={(item) =>
        "run" in item ? (
          <button type="button" data-ri-mini-btn="" onClick={() => view.onFollow(item.run)}>
            <span data-ri-thumb="sm">
              <RunArt group={item.group} kind="tile" />
            </span>
            <b>{item.group.project}</b>
            <ProviderMark entry={item.run.entry} size={12} />
            <LiveProgress run={item.run} compact />
            <StatusBadge status="working" />
          </button>
        ) : (
          <OverviewGroupCard
            group={item.group}
            runs={item.runs}
            featured={item.group.key === view.group.key}
            view={view}
          />
        )
      }
    />
  );
}

export function RunWindowList<T extends InboxEntry>({
  items,
  selectedGroup,
  mode,
  renderRow,
}: {
  items: readonly T[];
  selectedGroup?: string;
  mode: "compact" | "group" | "live";
  renderRow: (item: T) => ReactNode;
}) {
  const compact = mode === "compact";
  const asList = mode !== "group";
  const container = useRef<HTMLElement | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [range, setRange] = useState({ start: 0, end: 12 });
  const [sizes, setSizes] = useState<ReadonlyMap<string, number>>(() => new Map());
  const offsets = rowOffsets(items, sizes, mode === "live");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track the shared scroller and variable card heights, including the detail pane above this list.
  useLayoutEffect(() => {
    const list = container.current;
    const root = list?.closest<HTMLElement>("[data-ri-list]");
    if (!list || !root || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const top = root.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const bottom = top + root.clientHeight;
      const start = Math.max(
        0,
        offsets.findLastIndex((offset) => offset <= top - 360),
      );
      const end = offsets.findIndex((offset) => offset >= bottom + 360);
      const nextEnd = end < 0 ? items.length : end;
      setRange((prev) =>
        prev.start === start && prev.end === nextEnd ? prev : { start, end: nextEnd },
      );
    };
    const stop = observeResize([root, ...root.children, ...list.children], (entries) => {
      let next: Map<string, number> | undefined;
      for (const { target, borderBoxSize } of entries) {
        if (target.parentElement !== list) continue;
        const key = target.getAttribute("data-ri-key");
        const height = borderBoxSize[0]?.blockSize;
        if (!key || !height || sizes.get(key) === height) continue;
        if (!next) next = new Map(sizes);
        next.set(key, height);
      }
      if (next && next.size > items.length) {
        const keys = new Set(items.map(entryKey));
        for (const key of next.keys()) if (!keys.has(key)) next.delete(key);
      }
      if (next) setSizes(next);
      update();
    });
    root.addEventListener("scroll", update, { passive: true });
    return () => {
      stop();
      root.removeEventListener("scroll", update);
    };
  });

  // Keep both tab entry points and the neighbors of focus in native DOM order.
  const focused = focus === null ? -1 : items.findIndex((item) => entryKey(item) === focus);
  const List = asList ? "ul" : "div";
  const Row = asList ? "li" : "div";
  const rows = [];
  let cursor = 0;
  for (const [index, item] of items.entries()) {
    if (
      typeof ResizeObserver !== "undefined" &&
      index !== 0 &&
      index !== items.length - 1 &&
      item.group.key !== selectedGroup &&
      Math.abs(index - focused) > 1 &&
      (index < range.start || index >= range.end)
    ) {
      continue;
    }
    if (cursor < index) {
      rows.push(
        <Row
          key={`space-${cursor}`}
          aria-hidden="true"
          style={{ height: offsets[index]! - offsets[cursor]! }}
        />,
      );
    }
    const key = entryKey(item);
    rows.push(
      <Row
        key={key}
        data-ri-key={key}
        data-ri-mini={compact ? "" : undefined}
        aria-posinset={asList ? index + 1 : undefined}
        aria-setsize={asList ? items.length : undefined}
        onFocus={() => setFocus(key)}
      >
        {renderRow(item)}
      </Row>,
    );
    cursor = index + 1;
  }
  return (
    <List
      data-ri-minis={compact ? "" : undefined}
      ref={(node: HTMLElement | null) => {
        container.current = node;
      }}
    >
      {rows}
    </List>
  );
}

function StepNodeIcon({
  kind,
}: {
  readonly kind: "done" | "working" | "ready" | "save" | "stop" | "wait";
}) {
  if (kind === "done") return <CheckIcon size={10} strokeWidth={2.6} aria-hidden />;
  if (kind === "working") return <LoaderCircleIcon size={10} strokeWidth={2.4} aria-hidden />;
  if (kind === "ready") return <CircleCheckIcon size={10} strokeWidth={2.4} aria-hidden />;
  if (kind === "save") return <BookmarkIcon size={10} strokeWidth={2.4} aria-hidden />;
  if (kind === "stop") return <PauseIcon size={10} strokeWidth={2.4} aria-hidden />;
  return <CircleIcon size={10} strokeWidth={2.4} aria-hidden />;
}

function RetryAttemptCard({ view }: { readonly view: RunsView }) {
  const gt = useGT();
  const sourceAttempt = view.attempt ?? view.item.current;
  const savedNumber = Math.max(1, view.item.attempts.length);
  const nextNumber = savedNumber + 1;
  const choice = view.choice;
  const checkpointTime = formatShortClock(sourceAttempt?.checkpointAt);
  const other = firstOtherRun(view.group, view.item.key);
  const extraOthers = Math.max(0, view.group.runs.length - 2);
  const pendingCounts = new Map<string, number>();
  const pendingRows = (sourceAttempt?.pending ?? []).map((item) => {
    const count = (pendingCounts.get(item) ?? 0) + 1;
    pendingCounts.set(item, count);
    return { key: count === 1 ? item : `${item}#${count}`, label: item };
  });

  return (
    <>
      <div data-ri-dh="retry">
        <ProviderMark entry={view.item.entry} size={14} />
        <b>{view.item.agent}</b>
        {view.item.shell.branch ? <span data-ri-model="">{view.item.shell.branch}</span> : null}
        <span data-ri-grow="" />
        <StatusBadge status="wait" />
      </div>

      <div data-ri-att="saved">
        <div data-ri-ah="">
          <span data-ri-an="">{savedNumber}</span>
          <b>{sourceAttempt?.row.agent ?? view.item.agent}</b>
          <span data-ri-model="">{sourceAttempt?.row.model ?? view.item.model}</span>
          <span data-ri-grow="" />
          <span data-ri-akeep="">
            <LockIcon size={11} strokeWidth={2} aria-hidden />
            {sourceAttempt?.checkpointAt ? gt`Original saved` : gt`Previous attempt`}
          </span>
        </div>
        <div data-ri-arow="">
          <Ticks attempt={sourceAttempt} status={sourceAttempt?.status ?? view.item.status} />
          <span data-ri-prog="">
            <span data-ri-prog-text="">
              {sourceAttempt?.limited ? (
                sourceAttempt.lastFile ? (
                  <>
                    {gt`Stopped at plan limit after`}{" "}
                    <code data-ri-code="">{basenameOf(sourceAttempt.lastFile)}</code>
                  </>
                ) : (
                  gt`Stopped at plan limit`
                )
              ) : (
                (sourceAttempt?.reason ?? gt`Saved before retrying`)
              )}
            </span>
          </span>
        </div>
      </div>

      <div data-ri-thread="">
        <CornerDownRightIcon size={13} strokeWidth={2} aria-hidden />
        <span>
          {sourceAttempt?.checkpointAt ? gt`resumes from saved work` : gt`continues this thread`}
        </span>
      </div>

      <div data-ri-att="next">
        <div data-ri-ah="">
          <span data-ri-an="">{nextNumber}</span>
          <b>{choice ? choice.entry.displayName : gt`Choose an account`}</b>
          {choice ? (
            <span data-ri-model="">
              {modelLabelForChoice(choice.entry, choice.selection.model)}
              {choice.entry.snapshot.auth.label ? ` · ${choice.entry.snapshot.auth.label}` : ""}
            </span>
          ) : null}
          <span data-ri-grow="" />
          <span data-ri-anew="">{gt`Not started`}</span>
        </div>
        <ol data-ri-pend="">
          {sourceAttempt?.checkpointAt ? (
            <li>
              <BookmarkIcon size={12} strokeWidth={2} aria-hidden />
              <span>
                {sourceAttempt.lastFile ? (
                  <>
                    {gt`Start after`}{" "}
                    <code data-ri-code="">{basenameOf(sourceAttempt.lastFile)}</code>
                  </>
                ) : (
                  gt`Continue with the current files`
                )}
              </span>
              <em>{checkpointTime ? gt`${{ time: checkpointTime }} checkpoint` : gt`saved`}</em>
            </li>
          ) : null}
          {pendingRows.length ? (
            pendingRows.map((row) => (
              <li key={row.key}>
                <CircleIcon size={11} strokeWidth={2} aria-hidden />
                <span>{row.label}</span>
                <em>{gt`pending`}</em>
              </li>
            ))
          ) : !sourceAttempt?.checkpointAt ? (
            <li>
              <CircleIcon size={11} strokeWidth={2} aria-hidden />
              <span>{gt`Ready to resume when you confirm`}</span>
              <em>{gt`pending`}</em>
            </li>
          ) : null}
        </ol>
      </div>

      {other ? (
        <button type="button" data-ri-other="" onClick={() => view.onFollow(other)}>
          <span data-ri-mk="xs">
            <ProviderMark entry={other.entry} size={13} />
          </span>
          <span data-ri-other-copy="">
            <b>{other.agent}</b> · {gt`kept for comparison`}
            {extraOthers > 0 ? ` (+${extraOthers})` : ""}
          </span>
          <StatusBadge status={other.status} picked={other.picked} />
        </button>
      ) : null}
    </>
  );
}

function FocusedDetail({
  view,
  visibleRuns,
  onResetFilters,
  onShowAllProjects,
  otherProjectMatches,
}: {
  readonly view: RunsView;
  readonly visibleRuns: readonly RunItem[];
  readonly onResetFilters: () => void;
  readonly onShowAllProjects: () => void;
  readonly otherProjectMatches: number;
}) {
  const gt = useGT();
  const tablistRef = useRef<HTMLDivElement>(null);

  if (view.stage === "retry") {
    return (
      <section data-ri-featured="">
        <GroupBanner group={view.group} focused />
        <RetryAttemptCard view={view} />
      </section>
    );
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(
      tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled') ?? [],
    );
    if (tabs.length < 2) return;
    const currentIndex = tabs.indexOf(event.target as HTMLButtonElement);
    if (currentIndex === -1) return;
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabs.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const next = tabs[nextIndex];
    next?.focus();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const attempt = view.attempt;
  const result = attempt?.row.result ?? null;
  const checks = result ? checkCounts(result.checks) : null;
  const fileCount = result?.filesReported ? result.files.length + result.moreFiles : null;
  const doneSteps = attempt ? attempt.steps.filter((step) => step.status === "done").length : 0;
  const totalSteps = attempt
    ? attempt.steps.length +
      (attempt.steps.some((step) => step.status === "pending") ? 0 : attempt.pending.length)
    : 0;
  const summary =
    fileCount !== null && checks && checks.total > 0
      ? gt`${plural(
          { files: fileCount },
          {
            one: part`${n} file`,
            other: part`${n} files`,
          },
        )} · ${{ passed: checks.passed }}/${{ total: checks.total }} checks`
      : fileCount !== null
        ? gt`${plural(
            { count: fileCount },
            {
              one: part`${n} file`,
              other: part`${n} files`,
            },
          )}`
        : totalSteps > 0
          ? gt`Step ${{ current: Math.min(totalSteps, doneSteps + (doneSteps < totalSteps ? 1 : 0)) }} of ${{ total: totalSteps }}`
          : null;

  const other = firstOtherRun(view.group, view.item.key);
  const extraOthers = Math.max(0, view.group.runs.length - 2);
  const otherResult = other?.current?.row.result ?? null;
  const otherFiles = otherResult?.filesReported
    ? otherResult.files.length + otherResult.moreFiles
    : null;
  const otherChecks = otherResult ? checkCounts(otherResult.checks) : null;
  const showRetryTarget =
    view.stage === "account" && attempt?.canResume === true && view.choice !== null;
  const resetTime = formatShortClock(attempt?.resetAt ?? view.item.resetAt);

  const stepItems: Array<{
    readonly key: string;
    readonly time: string | null;
    readonly kind: "done" | "working" | "ready" | "save" | "stop" | "wait";
    readonly title: string;
    readonly files?: readonly string[];
    readonly moreFiles?: number;
    readonly note?: string | null;
    readonly noteKind?: "ok" | "warn" | "mute";
    readonly retryTarget?: string | null;
  }> = [];

  if (attempt) {
    let fileStepIndex = -1;
    for (let i = attempt.steps.length - 1; i >= 0; i -= 1) {
      if (attempt.steps[i]?.status === "done") {
        fileStepIndex = i;
        break;
      }
    }
    attempt.steps.forEach((step, idx) => {
      const isLastDone = idx === fileStepIndex;
      const isFinalStep = idx === attempt.steps.length - 1;
      const kind: "done" | "working" | "ready" | "save" | "stop" | "wait" =
        step.status === "failed"
          ? "stop"
          : step.status === "working"
            ? "working"
            : step.status === "pending"
              ? "wait"
              : isFinalStep && attempt.status === "ready"
                ? "ready"
                : "done";
      const attachedFiles =
        isLastDone && result && result.files.length > 0
          ? result.files.slice(0, 3).map((file) => file.path)
          : undefined;
      const extraFiles =
        attachedFiles && result
          ? Math.max(0, result.files.length - attachedFiles.length + result.moreFiles)
          : 0;
      const note =
        step.status === "failed"
          ? (attempt.reason ??
            (attempt.limited && resetTime ? gt`Limit resets at ${{ time: resetTime }}.` : null))
          : isFinalStep && attempt.status === "ready" && checks && checks.total > 0
            ? gt`${{ passed: checks.passed }} of ${{ total: checks.total }} checks passed`
            : null;
      stepItems.push({
        key: `step-${idx}-${step.title}`,
        time: formatShortClock(step.at),
        kind,
        title: step.title,
        ...(attachedFiles ? { files: attachedFiles, moreFiles: extraFiles } : {}),
        note,
        noteKind:
          step.status === "failed"
            ? "warn"
            : isFinalStep && attempt.status === "ready"
              ? "ok"
              : "mute",
      });
    });

    if (attempt.checkpointAt) {
      stepItems.push({
        key: "checkpoint",
        time: formatShortClock(attempt.checkpointAt),
        kind: "save",
        title: view.item.shell.branch
          ? gt`Saved work on ${{ branch: view.item.shell.branch }}`
          : gt`Saved checkpoint`,
        note: attempt.lastFile
          ? gt`Checkpoint after ${{ file: basenameOf(attempt.lastFile) }}`
          : null,
        noteKind: "mute",
      });
    }

    if (showRetryTarget && view.choice) {
      const targetModel = modelLabelForChoice(view.choice.entry, view.choice.selection.model);
      stepItems.push({
        key: "retry-target",
        time: null,
        kind: "wait",
        title:
          attempt.pending.length > 0
            ? gt`${plural(
                { count: attempt.pending.length },
                {
                  one: part`Run ${n} pending step`,
                  other: part`Run ${n} pending steps`,
                },
              )}`
            : gt`Resume from saved work`,
        retryTarget: `${view.choice.entry.displayName} · ${targetModel}`,
      });
    } else if (stepItems.length === 0 && attempt.reason) {
      stepItems.push({
        key: "reason",
        time: null,
        kind: attempt.status === "needs" || attempt.limited ? "stop" : "wait",
        title: attempt.reason,
        note: attempt.limited && resetTime ? gt`Limit resets at ${{ time: resetTime }}.` : null,
        noteKind: "warn",
      });
    }
  }

  return (
    <section data-ri-featured="">
      <GroupBanner group={view.group} focused />

      {view.group.runs.length > 1 ? (
        <div
          ref={tablistRef}
          data-ri-switch=""
          role="tablist"
          aria-label={gt`${{ project: view.group.project }} runs`}
          onKeyDown={handleTabKeyDown}
        >
          {view.group.runs.map((run) => {
            const active = run.key === view.item.key;
            const statusText = run.status === "needs" && run.limited ? gt`Paused` : undefined;
            return (
              <button
                key={run.key}
                type="button"
                role="tab"
                data-ri-tab=""
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => view.onFollow(run)}
              >
                <ProviderMark entry={run.entry} size={13} />
                <b>{run.agent}</b>
                <StatusBadge
                  status={run.status}
                  picked={run.picked}
                  {...(statusText ? { labelOverride: statusText } : {})}
                />
              </button>
            );
          })}
        </div>
      ) : null}

      {visibleRuns.length === 0 ? (
        <div data-ri-empty-inline="">
          <p>{gt`No runs in ${{ project: view.group.project }} match this filter.`}</p>
          <div data-ri-empty-actions="">
            <button type="button" data-ri-action="" onClick={onResetFilters}>
              {gt`Show all in ${{ project: view.group.project }}`}
            </button>
            {otherProjectMatches > 0 ? (
              <button type="button" data-ri-action="" onClick={onShowAllProjects}>
                {gt`${plural(
                  { count: otherProjectMatches },
                  {
                    one: part`Show ${n} match elsewhere`,
                    other: part`Show ${n} matches elsewhere`,
                  },
                )}`}
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div data-ri-detail="">
          <div data-ri-dh="">
            <ProviderMark entry={view.item.entry} size={14} />
            <b>{view.item.agent}</b>
            <span data-ri-model="">
              {view.item.shell.branch
                ? `${view.item.model} · ${view.item.shell.branch}`
                : view.item.model}
            </span>
            <span data-ri-grow="" />
            {summary ? <span data-ri-dsum="">{summary}</span> : null}
          </div>

          {view.item.attempts.length > 1 ? (
            <div data-ri-attempts="" role="group" aria-label={gt`Attempts`}>
              {view.item.attempts.map((att, index) => {
                const runId = attemptRunId(att);
                const isCurrent = index === view.item.attempts.length - 1;
                const isViewing =
                  attempt !== null &&
                  (runId !== undefined && attemptRunId(attempt) === runId ? true : att === attempt);
                return (
                  <button
                    key={runId ?? `${att.row.run.threadId}:${att.row.run.messageId}`}
                    type="button"
                    data-ri-attempt-pill=""
                    aria-pressed={isViewing}
                    disabled={!isCurrent && runId === undefined}
                    onClick={() => view.onFollow(view.item, runId)}
                  >
                    {isCurrent
                      ? gt`Attempt ${{ n: index + 1 }} · Current`
                      : gt`Attempt ${{ n: index + 1 }} · ${{ agent: att.row.agent }}`}
                  </button>
                );
              })}
            </div>
          ) : null}

          {!attempt ? (
            <p data-ri-sp="mute" data-ri-loading="">
              {view.busy ? gt`Loading attempt details…` : gt`Attempt details are not loaded yet.`}
            </p>
          ) : stepItems.length > 0 ? (
            <ol data-ri-steps="">
              {stepItems.map((step, index) => (
                <li
                  key={step.key}
                  data-ri-step={step.kind}
                  data-last={index === stepItems.length - 1 || undefined}
                >
                  <time>{step.time ?? ""}</time>
                  <span data-ri-node="">
                    <StepNodeIcon kind={step.kind} />
                  </span>
                  <div data-ri-sb="">
                    <div data-ri-stt="">{step.title}</div>
                    {step.files && step.files.length > 0 ? (
                      <div data-ri-ev="">
                        {step.files.map((path) => (
                          <Tooltip key={path}>
                            <TooltipTrigger
                              render={
                                <span data-ri-file="">
                                  <FileCode2Icon size={12} strokeWidth={1.8} aria-hidden />
                                  {basenameOf(path)}
                                </span>
                              }
                            />
                            <TooltipPopup>{path}</TooltipPopup>
                          </Tooltip>
                        ))}
                        {step.moreFiles && step.moreFiles > 0 ? (
                          <span data-ri-file="">{gt`+${{ count: step.moreFiles }} more`}</span>
                        ) : null}
                      </div>
                    ) : null}
                    {step.retryTarget ? (
                      <p data-ri-sp="mute">
                        {gt`Retry on`} <b data-ri-pick-target="">{step.retryTarget}</b>
                        <span data-ri-chip="">{gt`Selected`}</span>
                      </p>
                    ) : step.note ? (
                      <p data-ri-sp={step.noteKind}>
                        {step.noteKind === "ok" ? (
                          <CircleCheckIcon size={12} strokeWidth={2} aria-hidden />
                        ) : null}
                        {step.note}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          ) : result && result.files.length > 0 ? (
            <div data-ri-ev="">
              {result.files.slice(0, 4).map((file) => (
                <Tooltip key={file.path}>
                  <TooltipTrigger
                    render={
                      <span data-ri-file="">
                        <FileCode2Icon size={12} strokeWidth={1.8} aria-hidden />
                        {basenameOf(file.path)}
                      </span>
                    }
                  />
                  <TooltipPopup>{file.path}</TooltipPopup>
                </Tooltip>
              ))}
            </div>
          ) : (
            <p data-ri-sp="mute">{gt`No steps reported for this run yet.`}</p>
          )}
        </div>
      )}

      {other ? (
        <button type="button" data-ri-other="" onClick={() => view.onFollow(other)}>
          <span data-ri-mk="xs">
            <ProviderMark entry={other.entry} size={13} />
          </span>
          <span data-ri-other-copy="">
            <b>{other.agent}</b>{" "}
            {other.status === "needs" && other.current?.lastFile ? (
              <>
                {gt`paused after`} <code data-ri-code="">{basenameOf(other.current.lastFile)}</code>
              </>
            ) : other.status === "ready" ? (
              gt`ready`
            ) : other.status === "working" ? (
              gt`working`
            ) : (
              gt`stopped`
            )}
            {otherFiles !== null && otherChecks && otherChecks.total > 0
              ? ` · ${gt`${plural(
                  { files: otherFiles },
                  {
                    one: part`${n} file`,
                    other: part`${n} files`,
                  },
                )} · ${{ passed: otherChecks.passed }}/${{ total: otherChecks.total }} checks`}`
              : null}
            {extraOthers > 0 ? ` (+${extraOthers})` : ""}
          </span>
          <span data-ri-link="">
            {other.status === "needs" ? gt`See steps` : gt`Switch`}
            <ChevronRightIcon size={13} strokeWidth={2} aria-hidden />
          </span>
        </button>
      ) : null}
    </section>
  );
}

function AccountsFooter({ view }: { readonly view: RunsView }) {
  const gt = useGT();
  const environmentId = view.item.shell.environmentId;
  const activeChoiceId = view.choice?.entry.instanceId;
  const usedRetryId =
    view.item.picked && view.item.attempts.length > 1 ? view.item.entry?.instanceId : undefined;

  return (
    <footer data-ri-foot="">
      <div data-ri-fh="">
        <h2 data-ri-fl="">{gt`Accounts`}</h2>
        <span data-ri-grow="" />
        <span data-ri-fnote="">
          <ShieldCheckIcon size={12} strokeWidth={1.9} aria-hidden />
          {gt`Only you can switch accounts`}
        </span>
      </div>
      {view.entries.length === 0 ? (
        <p data-ri-acc-empty="">{gt`No accounts available for this project.`}</p>
      ) : (
        <ul data-ri-accs="">
          {view.entries.map((entry: ProviderInstanceEntry) => {
            const summary = summarizeAccount(entry, view.groups, environmentId);
            const isChosenAccount =
              (view.stage === "account" || view.stage === "retry") &&
              activeChoiceId === entry.instanceId;
            const isUsedForRetry =
              (view.stage === "result" || view.stage === "overview") &&
              usedRetryId === entry.instanceId;
            const isHighlighted = isChosenAccount || isUsedForRetry;
            const resetTime = formatShortClock(summary.resetAt);

            let noteTone: "amber" | "teal" | undefined;
            let noteContent: string;
            if (isChosenAccount && view.stage === "account") {
              noteTone = "teal";
              noteContent = gt`Chosen for ${{ agent: view.item.agent }}’s retry`;
            } else if (isChosenAccount && view.stage === "retry") {
              noteTone = "teal";
              noteContent = gt`Selected for this retry`;
            } else if (isUsedForRetry) {
              noteTone = "teal";
              noteContent = gt`Used for the ${{ project: view.group.project }} retry`;
            } else if (summary.availability === "limited") {
              noteTone = "amber";
              noteContent = summary.zeroSpendCap
                ? gt`Spend cap reached`
                : resetTime
                  ? gt`Plan limit until ${{ time: resetTime }}`
                  : gt`Plan limit reached`;
            } else if (summary.availability === "disabled") {
              noteContent = gt`Disabled`;
            } else if (summary.availability === "not_installed") {
              noteContent = gt`Not installed`;
            } else if (summary.availability === "unavailable") {
              noteContent = summary.reason ?? gt`Unavailable`;
            } else if (summary.availability === "signed_out") {
              noteContent = gt`Sign in required`;
            } else if (summary.availability === "error") {
              noteContent = summary.reason ?? gt`Error`;
            } else {
              const parts: string[] = [
                summary.availability === "warning" ? gt`Warning` : gt`Available`,
              ];
              if (summary.peakPercent !== null) {
                parts.push(gt`${{ percent: Math.round(summary.peakPercent) }}% used`);
              }
              if (summary.activeCount > 0) {
                parts.push(
                  gt`${plural(
                    { count: summary.activeCount },
                    {
                      one: part`${n} active run`,
                      other: part`${n} active runs`,
                    },
                  )}`,
                );
              }
              noteContent = parts.join(" · ");
            }

            return (
              <li key={entry.instanceId} data-ri-acc="" data-chosen={isHighlighted || undefined}>
                <ProviderMark entry={entry} size={13} />
                <b>{entry.displayName}</b>
                {summary.planLabel ? <span data-ri-akind="">{summary.planLabel}</span> : null}
                <span data-ri-grow="" />
                <span data-ri-anote={noteTone}>
                  {noteTone === "amber" ? (
                    <Clock3Icon size={12} strokeWidth={2} aria-hidden />
                  ) : isUsedForRetry ? (
                    <CheckIcon size={12} strokeWidth={2.4} aria-hidden />
                  ) : isChosenAccount ? (
                    <CircleDotIcon size={12} strokeWidth={2.2} aria-hidden />
                  ) : null}
                  {noteContent}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </footer>
  );
}

export function useRunSearchShortcut() {
  const searchInputRef = useRef<HTMLInputElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the `/` search focus shortcut
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        isEditableTarget(event.target) ||
        (event.target instanceof Element &&
          event.target.closest('dialog,[role="dialog"],[role="menu"]')) ||
        !searchInputRef.current?.getClientRects().length
      )
        return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return searchInputRef;
}

export function RunsInbox({ view }: { readonly view: RunsView }) {
  const now = useNowMinute();
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RunFilter>("all");
  const [sort, setSort] = useState<RunSortMode>("needs");
  const [showAllInFocus, setShowAllInFocus] = useState(false);
  const searchInputRef = useRunSearchShortcut();
  const searchInputId = useId();
  const focused = isFocusedStage(view.stage);
  const scopedToProject = focused && !showAllInFocus;
  const projectKeys = new Set(view.groups.map((group) => group.projectKey));
  const machines = new Set(view.groups.map((group) => group.machine));
  const machineLabel =
    machines.size === 1
      ? view.group.machine
      : gt`${plural(
          { count: machines.size },
          {
            one: part`${n} machine`,
            other: part`${n} machines`,
          },
        )}`;

  const { counts, visibleFocusedRuns, listedGroups, otherProjectMatches, elsewhere } = inboxRows({
    groups: view.groups,
    query,
    filter,
    sort,
    focus: focused ? view.group : null,
    scopedToProject,
  });
  const showStoppedFilter = counts.stopped > 0 || filter === "stopped";

  const filterDefs: ReadonlyArray<{ readonly id: RunFilter; readonly label: string }> = [
    { id: "all", label: gt`All` },
    { id: "needs", label: gt`Needs you` },
    { id: "working", label: gt`Working` },
    { id: "ready", label: gt`Ready` },
    ...(showStoppedFilter ? [{ id: "stopped" as const, label: gt`Stopped` }] : []),
  ];

  const resetFilters = () => {
    setQuery("");
    setFilter("all");
  };

  return (
    <div data-runs-inbox="" aria-busy={view.busy || undefined}>
      <header data-ri-head="">
        {focused ? (
          <nav data-ri-crumb="" aria-label={gt`Runs`}>
            <button
              type="button"
              data-ri-back=""
              onClick={() => {
                setShowAllInFocus(false);
                view.onAll();
              }}
            >
              <ArrowLeftIcon size={15} strokeWidth={2} aria-hidden />
              {gt`All runs`}
            </button>
            <span data-ri-slash="" aria-hidden>
              /
            </span>
            <h2 data-ri-h1="focused">{view.group.project}</h2>
          </nav>
        ) : (
          <>
            <h2 data-ri-h1="">{gt`Runs`}</h2>
            <span data-ri-hsub="">
              {view.stage === "result" && view.item.picked
                ? gt`Your pick is saved · ${plural(
                    { count: projectKeys.size },
                    {
                      one: part`${n} project`,
                      other: part`${n} projects`,
                    },
                  )}`
                : gt`${plural(
                    { count: projectKeys.size },
                    {
                      one: part`Across ${n} project`,
                      other: part`Across ${n} projects`,
                    },
                  )} · ${{ machine: machineLabel }}`}
            </span>
          </>
        )}
        <span data-ri-grow="" />
        {view.busy ? (
          <span data-ri-busy="" role="status">
            <LoaderCircleIcon size={13} strokeWidth={2} aria-hidden />
            {gt`Working…`}
          </span>
        ) : (
          <time dateTime={now} data-ri-clock="">
            {formatShortClock(now)}
          </time>
        )}
      </header>

      <search data-ri-find="">
        <div data-ri-sbox="">
          <SearchIcon size={14} strokeWidth={1.9} aria-hidden />
          {scopedToProject ? (
            <span data-ri-scope="">
              <FolderIcon size={12} strokeWidth={2} aria-hidden />
              <span data-ri-scope-label="">{view.group.project}</span>
              <button
                type="button"
                data-ri-scope-clear=""
                aria-label={gt`Search all projects instead of ${{ project: view.group.project }}`}
                onClick={() => setShowAllInFocus(true)}
              >
                <XIcon size={11} strokeWidth={2.2} aria-hidden />
              </button>
            </span>
          ) : null}
          <label htmlFor={searchInputId} data-ri-sr="">
            {scopedToProject
              ? gt`Search runs in ${{ project: view.group.project }}`
              : gt`Search runs, branches, files`}
          </label>
          <input
            id={searchInputId}
            ref={searchInputRef}
            data-ri-sinput=""
            type="search"
            value={query}
            placeholder={
              scopedToProject ? gt`Search this project` : gt`Search runs, branches, files`
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                setQuery("");
              }
            }}
          />
          {query ? (
            <button
              type="button"
              data-ri-clear=""
              aria-label={gt`Clear search`}
              onClick={() => setQuery("")}
            >
              <XIcon size={13} strokeWidth={2} aria-hidden />
            </button>
          ) : (
            <kbd data-ri-kbd="" aria-hidden>
              /
            </kbd>
          )}
        </div>

        <div data-ri-filters="">
          <div data-ri-filter-group="" role="group" aria-label={gt`Filter runs by status`}>
            {filterDefs.map(({ id, label }) => {
              const count = counts[id];
              const active = filter === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-ri-filter={id}
                  data-ri-zero={count === 0 || undefined}
                  aria-pressed={active}
                  onClick={() => setFilter(id)}
                >
                  {label}
                  <b>{count}</b>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-ri-sort=""
            aria-label={
              sort === "needs"
                ? gt`Sorted needs you first. Switch to recent first.`
                : gt`Sorted recent first. Switch to needs you first.`
            }
            onClick={() => setSort((prev) => (prev === "needs" ? "recent" : "needs"))}
          >
            <ArrowDownWideNarrowIcon size={13} strokeWidth={1.9} aria-hidden />
            {sort === "needs" ? gt`Needs you first` : gt`Recent first`}
          </button>
        </div>
      </search>

      <div data-ri-list="">
        {view.error ? (
          <div data-ri-error="" role="alert">
            <CircleAlertIcon size={14} strokeWidth={2} aria-hidden />
            <span>{view.error}</span>
          </div>
        ) : null}

        {focused ? (
          <>
            <FocusedDetail
              view={view}
              visibleRuns={visibleFocusedRuns}
              onResetFilters={resetFilters}
              onShowAllProjects={() => setShowAllInFocus(true)}
              otherProjectMatches={otherProjectMatches}
            />
            <RunWindow items={listedGroups} view={view} />
            {elsewhere.length > 0 ? (
              <>
                <h2 data-ri-else="">{gt`Still running elsewhere`}</h2>
                <RunWindow items={elsewhere} view={view} compact />
              </>
            ) : null}
          </>
        ) : listedGroups.length === 0 ? (
          <div data-ri-empty="">
            <p>
              {query || filter !== "all"
                ? gt`No runs match your current search or filter.`
                : gt`No runs yet.`}
            </p>
            {query || filter !== "all" ? (
              <button type="button" data-ri-action="" onClick={resetFilters}>
                {gt`Show all runs`}
              </button>
            ) : null}
          </div>
        ) : (
          <RunWindow items={listedGroups} view={view} />
        )}
      </div>

      <AccountsFooter view={view} />
    </div>
  );
}
