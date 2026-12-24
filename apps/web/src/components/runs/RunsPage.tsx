import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RunId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, plural, part, n } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  HourglassIcon,
  NetworkIcon,
  PanelLeftIcon,
  PinIcon,
} from "lucide-react";
import { Activity, useState, type KeyboardEvent } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useAllEnvironmentShellsBootstrapped, useServerConfigs } from "../../state/entities";
import { modelComparisonEnvironment } from "../../state/modelComparison";
import { ModelComparisonReviewPane } from "../chat/ModelComparisonReviewPane";
import { ModelPreviewLaunch } from "../chat/ModelPreviewLaunch";
import { comparisonKey, supportsModelComparison } from "../chat/modelComparison.logic";
import { showComparison, useComparisons, useOpenComparison } from "../chat/modelComparisonStore";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { useWorkspaceNavigation } from "../sidebar/useWorkspaceNavigation";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { RunsAccounts } from "./RunsAccounts";
import { RunsInbox } from "./RunsInbox";
import { RunsLive } from "./RunsLive";
import { RunsOverview } from "./RunsOverview";
import { RunsRecovery } from "./RunsRecovery";
import { RunsResult } from "./RunsResult";
import { retryChoiceAvailable } from "./runsAccounts.logic";
import type { RetryChoice, RunGroup, RunItem, RunsStage, RunsView } from "./types";
import { useFocusedGroup, useRunGroups } from "./useRunGroups";
import { useRunResume } from "./useRunResume";
import "./RunsPage.css";

type Focus = {
  readonly group: string;
  readonly item: string;
  readonly stage: RunsStage;
  readonly historical?: RunId;
  readonly expected?: RunId;
  readonly checkout?: Pick<RunItem["shell"], "branch" | "worktreePath">;
  readonly choice?: RetryChoice;
};
const StoredPick = Schema.NullOr(Schema.String);

export function RunsPage() {
  const gt = useGT();
  const [comparisons, update] = useComparisons();
  const [restored, remember] = useLocalStorage("t3code:runs:last-picked:v1", null, StoredPick);
  const groups = useRunGroups(comparisons);
  const [focus, setFocus] = useState<Focus | null>(null);
  const group = focus && groups.find((group) => group.key === focus.group);
  const first = group?.runs.find((item) => item.key === focus?.item);

  function pick(group: RunGroup, item: RunItem | null) {
    const id = item?.shell.id ?? null;
    update((all) =>
      all.map((candidate) =>
        comparisonKey(candidate) === group.key &&
        (id === null || candidate.runs.some((run) => run.threadId === id))
          ? { ...candidate, picked: id }
          : candidate,
      ),
    );
    if (item) remember(group.key);
    else if (restored === group.key) remember(null);
  }

  return (
    <section data-runs="" aria-label={gt`Live runs`}>
      <Activity mode={first ? "hidden" : "visible"}>
        {groups.length ? (
          <RunsLive
            groups={groups}
            restored={restored}
            onOpen={(group, run, retry) => {
              const expected = run.shell.latestRun?.runId;
              setFocus({
                group: group.key,
                item: run.key,
                ...(retry && expected
                  ? {
                      stage: "account",
                      expected,
                      checkout: { branch: run.shell.branch, worktreePath: run.shell.worktreePath },
                    }
                  : { stage: run.picked ? "result" : "follow" }),
              });
            }}
          />
        ) : (
          <EmptyRuns />
        )}
      </Activity>
      {group && first && focus && (
        <RunsWorkspace
          groups={groups}
          group={group}
          first={first}
          pick={pick}
          focus={focus}
          navigate={setFocus}
        />
      )}
    </section>
  );
}

function EmptyRuns() {
  const gt = useGT();
  const go = useWorkspaceNavigation();
  const ready = useAllEnvironmentShellsBootstrapped();
  return (
    <div data-runs-empty="">
      <NetworkIcon size={26} aria-hidden />
      <p role="status">
        {ready
          ? gt`Start a conversation or compare models to see their work here.`
          : gt`Loading runs…`}
      </p>
      <Button onClick={() => go("new")}>{gt`New conversation`}</Button>
    </div>
  );
}

function RunsWorkspace({
  groups,
  group: summary,
  first,
  focus,
  navigate,
  pick,
}: {
  groups: readonly RunGroup[];
  group: RunGroup;
  first: RunItem;
  focus: Focus;
  navigate: (next: Focus | null) => void;
  pick: (group: RunGroup, item: RunItem | null) => void;
}) {
  const gt = useGT();
  const go = useWorkspaceNavigation();
  const { environmentId, projectId } = first.shell;
  const { entries } = useProjectModelChoices(environmentId, projectId);
  const group = useFocusedGroup(summary, environmentId, projectId, entries);
  const item = group.runs.find((run) => run.key === first.key) ?? first;
  const current = item.current;
  const attempt = focus.historical
    ? (item.attempts.find((a) => a.row.result?.runId === focus.historical) ?? null)
    : current;
  const selectedRun = attempt?.row.result?.runId;
  const retry = useRunResume(item, entries);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [showDetail, setShowDetail] = useState(true);
  const [expanded, setExpanded] = useState(true);
  const narrow = useMediaQuery("(max-width: 899px)");
  const comparing = useOpenComparison() !== null;
  const busy = pending !== null;
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const reviewPermission = useAtomValue(
    modelComparisonEnvironment.review.permissionAtom(environmentId),
  );
  const canReview = Boolean(
    item.picked &&
    group.comparison?.baseCommit &&
    reviewPermission &&
    supportsModelComparison(capabilities) &&
    attempt === current &&
    attempt?.row.result?.status === "completed",
  );
  const changing = focus.stage === "account" || focus.stage === "retry";
  const stale =
    changing &&
    (!focus.expected ||
      (current !== null && focus.expected !== current.row.result?.runId) ||
      focus.checkout?.branch !== item.shell.branch ||
      focus.checkout?.worktreePath !== item.shell.worktreePath);
  const canRetry = !stale && attempt === current && Boolean(current?.canResume && retry.allowed);
  const choice = changing ? (focus.choice ?? null) : null;
  const stage =
    (focus.stage === "review" && (!canReview || focus.expected !== selectedRun)) ||
    (focus.stage === "account" && !choice && !canRetry) ||
    (focus.stage === "result" && !item.picked)
      ? "follow"
      : focus.stage;

  function visit(next: Focus) {
    if (busy) return;
    setFailure(null);
    setShowDetail(true);
    navigate(next);
  }
  function here(next: RunsStage): Focus {
    return { group: group.key, item: item.key, stage: next };
  }
  function follow(run: RunItem, id?: RunId) {
    const destination = groups.find((candidate) =>
      candidate.runs.some((member) => member.key === run.key),
    );
    if (!destination) return;
    const historical = id && id !== run.current?.row.result?.runId ? id : null;
    visit({
      group: destination.key,
      item: run.key,
      stage: run.picked && !historical ? "result" : "follow",
      ...(historical ? { historical } : {}),
    });
  }
  function back() {
    if (stage === "retry") visit({ ...focus, stage: "account" });
    else if (stage === "account" || stage === "review") follow(item);
    else if (!busy) navigate(null);
  }
  function validChoice(next: RetryChoice | null): next is RetryChoice {
    return next !== null && canRetry && retryChoiceAvailable(item, entries, next);
  }
  function invalidChoice() {
    setFailure({
      key: item.key,
      message: gt`This run or account has changed. Choose an available account again.`,
    });
  }
  async function resume() {
    if (busy || stage !== "retry") return;
    if (!focus.expected || !validChoice(choice)) return invalidChoice();
    setPending(item.key);
    setFailure(null);
    try {
      await retry.resume(choice, focus.expected);
      navigate(here("follow"));
    } catch (error) {
      setFailure({
        key: item.key,
        message: error instanceof Error ? error.message : gt`Could not resume this run.`,
      });
    }
    setPending(null);
  }

  const view: RunsView = {
    groups: groups.map((other) => (other.key === group.key ? group : other)),
    group,
    item,
    attempt,
    stage,
    entries,
    choice,
    busy,
    canRetry,
    canReview,
    error:
      stale && !busy
        ? gt`The run changed. Open the latest attempt to continue.`
        : focus.stage === "account" && current && !canRetry && !choice
          ? gt`This run cannot be retried right now.`
          : failure?.key === item.key
            ? failure.message
            : null,
    onAll: () => {
      if (!busy) navigate(null);
    },
    onFollow: follow,
    onAccounts: (run) => {
      const expected = run.current?.row.result?.runId;
      if (
        !expected ||
        !run.current?.canResume ||
        !group.runs.some((candidate) => candidate.key === run.key)
      )
        return follow(run);
      visit({
        group: group.key,
        item: run.key,
        stage: "account",
        expected,
        checkout: { branch: run.shell.branch, worktreePath: run.shell.worktreePath },
      });
    },
    onChoice: (next) => {
      if (stage !== "account" || !validChoice(next)) return invalidChoice();
      visit({ ...focus, choice: next });
    },
    onConfirm: () => {
      if (stage !== "account" || !validChoice(choice)) return invalidChoice();
      visit({ ...focus, stage: "retry" });
    },
    onResume: () => void resume(),
    onPick: (next) => {
      if (
        busy ||
        !group.comparison ||
        (next &&
          (next.key !== item.key ||
            current !== attempt ||
            current?.row.result?.status !== "completed"))
      )
        return;
      pick(group, next);
      visit(here(next ? "result" : "follow"));
    },
    onReview: () => {
      if (canReview && selectedRun) visit({ ...here("review"), expected: selectedRun });
    },
    onCompare: () => {
      if (group.comparison && !busy) showComparison(group.key);
    },
    onOpen: (run, destination) => {
      if (!busy) go(destination, scopeThreadRef(run.shell.environmentId, run.shell.id));
    },
  };
  function handleEscape(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      busy ||
      comparing ||
      (event.target instanceof Element &&
        event.target.closest('input,textarea,dialog,[role="menu"],[contenteditable]'))
    )
      return;
    back();
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      data-runs-layout={narrow ? (showDetail ? "detail" : "list") : expanded ? "detail" : "split"}
      onKeyDown={handleEscape}
    >
      <div data-runs-left="">
        {!(narrow ? showDetail : expanded) && <RunsInbox view={view} />}
        {narrow && (
          <button type="button" data-runs-mobile-open="" onClick={() => setShowDetail(true)}>
            {group.title}
            <ChevronRightIcon size={16} aria-hidden />
          </button>
        )}
      </div>
      <div data-runs-right="">
        <RunHeader
          view={view}
          narrow={narrow}
          expanded={expanded}
          onBack={back}
          onOverview={() => visit(here("overview"))}
          onToggle={() => (narrow ? setShowDetail(false) : setExpanded(!expanded))}
        />
        {group.comparison &&
          !comparing &&
          group.runs.map((run) =>
            run.current && !run.current.row.version && run.status === "ready" ? (
              <div data-runs-launch="" key={run.key}>
                <ModelPreviewLaunch
                  row={run.current.row}
                  onOpen={() => view.onOpen(run, "preview")}
                />
              </div>
            ) : null,
          )}
        <div data-runs-body="">
          {stage === "overview" ? (
            <RunsOverview view={view} />
          ) : stage === "account" ? (
            <RunsAccounts key={item.key} view={view} />
          ) : stage === "retry" ? (
            <RunsRecovery view={view} />
          ) : stage === "review" && group.comparison && attempt ? (
            <ModelComparisonReviewPane
              group={group.comparison}
              row={attempt.row}
              prompt={group.prompt}
              onClose={back}
              onApplied={(result) => {
                toastManager.add({
                  type: "success",
                  title: gt`Applied ${plural(
                    { count: result.files.length },
                    {
                      one: part`${n} file`,
                      other: part`${n} files`,
                    },
                  )} to ${{ branch: result.branch }}`,
                });
                back();
              }}
            />
          ) : (
            <RunsResult view={view} />
          )}
        </div>
      </div>
    </div>
  );
}

function RunHeader({
  view,
  narrow,
  expanded,
  onBack,
  onOverview,
  onToggle,
}: {
  view: RunsView;
  narrow: boolean;
  expanded: boolean;
  onBack: () => void;
  onOverview: () => void;
  onToggle: () => void;
}) {
  const gt = useGT();
  const { stage, group, item, busy } = view;
  const count = group.runs.filter((run) => run.status === "needs").length;
  const choosing = stage === "account" || stage === "retry";
  const label =
    stage === "account"
      ? gt`Retry with…`
      : stage === "retry"
        ? gt`Review retry`
        : stage === "review"
          ? gt`Review changes`
          : stage === "follow"
            ? item.agent
            : group.title;
  const toggleLabel = expanded || narrow ? gt`Show all runs` : gt`Hide runs list`;
  return (
    <header data-runs-head="" className="drag-region">
      <button
        type="button"
        ref={focusBackButton}
        onClick={onBack}
        aria-label={gt`Back`}
        disabled={busy}
      >
        <ArrowLeftIcon size={16} />
      </button>
      <button type="button" data-runs-root="" onClick={view.onAll} disabled={busy}>
        {gt`Live`}
      </button>
      <ChevronRightIcon size={12} aria-hidden />
      <span data-runs-project="">{group.project}</span>
      <ChevronRightIcon size={12} aria-hidden />
      <strong>{label}</strong>
      {choosing || item.picked || count > 0 ? (
        <span data-runs-badge={choosing || item.picked ? "selected" : "needs"}>
          {choosing ? (
            gt`${{ agent: item.agent }} only`
          ) : item.picked ? (
            <>
              <PinIcon size={12} />
              {gt`Picked · ${{ agent: item.agent }}`}
            </>
          ) : (
            <>
              <HourglassIcon size={12} />
              {gt`${{ count }} needs you`}
            </>
          )}
        </span>
      ) : null}
      <Menu>
        <MenuTrigger aria-label={gt`Run actions`} disabled={busy}>
          <EllipsisIcon size={16} />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onOverview}>{gt`Run overview`}</MenuItem>
          <MenuItem onClick={() => view.onOpen(item, "chat")}>{gt`Open conversation`}</MenuItem>
          <MenuItem onClick={() => view.onOpen(item, "changes")}>{gt`Open changes`}</MenuItem>
          <MenuItem onClick={() => view.onOpen(item, "preview")}>{gt`Open preview`}</MenuItem>
          {group.comparison && <MenuItem onClick={view.onCompare}>{gt`Compare results`}</MenuItem>}
          {view.canRetry && (
            <MenuItem onClick={() => view.onAccounts(item)}>{gt`Choose account`}</MenuItem>
          )}
        </MenuPopup>
      </Menu>
      <button type="button" aria-label={toggleLabel} aria-pressed={expanded} onClick={onToggle}>
        <PanelLeftIcon size={15} />
      </button>
    </header>
  );
}

function focusBackButton(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}
