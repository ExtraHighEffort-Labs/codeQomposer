import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ModelComparisonApplied, ThreadId } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CombineIcon,
  FileDiffIcon,
  GitBranchIcon,
  MessageSquareTextIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  RESIZABLE_WIDTH_PROPERTY,
  paneSeparatorProps,
  useResizableWidth,
} from "~/hooks/useResizableWidth";
import { useViewportSize } from "~/hooks/useViewportSize";
import { useProject, useServerConfigs } from "../../state/entities";
import { FeedbackConnector } from "../preview/FeedbackConnector";
import { PaneWidthReset, RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { useWorkspaceNavigation } from "../sidebar/useWorkspaceNavigation";
import { Button } from "../ui/button";
import { PortalContainerContext } from "../ui/portal-container";
import { ModelCombinationDraft } from "./ModelCombinationDraft";
import { ModelComparisonFollowUp } from "./ModelComparisonFollowUp";
import { DEFAULT_PREVIEW_LAYOUT, ModelComparisonPreview } from "./ModelComparisonPreview";
import { ModelComparisonReplies } from "./ModelComparisonReplies";
import { ModelComparisonReviewPane } from "./ModelComparisonReviewPane";
import { useComparisonThreads } from "./useComparisonThreads";
import { useProjectModelChoices } from "./useProjectModelChoices";
import { agentNames } from "./planAgents";
import { useRunDetails } from "../runs/useRunGroups";
import { closeComparison, useComparisons } from "./modelComparisonStore";
import { returnLiveTabSizes } from "./modelComparisonTabs";
import {
  agentBesideModel,
  comparisonRows,
  comparisonKey,
  resultName,
  supportsModelComparison,
  type Comparison,
} from "./modelComparison.logic";
import type { ComparisonPin, ComparisonRow } from "./modelComparisonTypes";

function present(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  // The first control is Close, so a stray Enter would end the comparison.
  dialog.focus({ preventScroll: true });
  // Blurring or removing the focused control drops focus to the app under the dialog, where no key works.
  const keepFocus = () => {
    if (document.activeElement === document.body) dialog.focus({ preventScroll: true });
  };
  const onFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget === null) keepFocus();
  };
  const removals = new MutationObserver(keepFocus);
  removals.observe(dialog, { childList: true, subtree: true });
  dialog.addEventListener("focusout", onFocusOut);
  return () => {
    removals.disconnect();
    dialog.removeEventListener("focusout", onFocusOut);
    dialog.close();
  };
}

const typingTarget = [
  "textarea",
  "select",
  "input:not([type=range], [type=checkbox])",
  "[contenteditable]",
  "[role=menu]",
].join();

function revealDecision(section: HTMLElement | null) {
  section?.scrollIntoView({ block: "nearest" });
}

export default function ModelComparison({ groupKey }: { groupKey: string }) {
  const gt = useGT();
  const [groups, update] = useComparisons();
  const row = comparisonRows(groups, useComparisonThreads(groups)).find(
    (item) => item.key === groupKey,
  );
  return row ? (
    <ComparisonBody
      key={groupKey}
      group={row.group}
      title={row.title}
      pick={(id) =>
        update((all) =>
          all.map((group) =>
            comparisonKey(group) === groupKey ? { ...group, picked: id } : group,
          ),
        )
      }
    />
  ) : (
    <dialog
      ref={present}
      className="cq-cmp"
      tabIndex={-1}
      aria-label={gt`Compare results`}
      onCancel={closeComparison}
    >
      <div data-cmp-waiting="">
        <p role="status">
          {gt`Waiting for the conversations. You can reopen this comparison from Conversations.`}
        </p>
        <Button onClick={closeComparison}>{gt`Close`}</Button>
      </div>
    </dialog>
  );
}

function useComparisonRows(group: Comparison) {
  const choices = useProjectModelChoices(group.environmentId, group.projectId);
  const details = useRunDetails(
    group.environmentId,
    group.projectId,
    group.runs.map((run) => run.threadId),
    group.runs,
    choices.entries,
  );
  return group.runs.map((run, index): ComparisonRow => {
    const current = details[index]?.at(-1)?.row;
    if (current)
      return agentBesideModel(current.agent, current.model) === null
        ? { ...current, label: current.model }
        : current;
    const entry = choices.entries.find((e) => e.instanceId === run.instanceId);
    const { model, agent } = agentNames(choices, run);
    const name = entry?.displayName ?? agent;
    const beside = agentBesideModel(name, model);
    return {
      run,
      ref: scopeThreadRef(group.environmentId, run.threadId),
      shell: null,
      version: null,
      result: null,
      model,
      agent: name,
      entry,
      label: beside === null ? model : model + " · " + beside,
    };
  });
}

/** The replies, as wide as the person drags them while leaving the preview room. */
function RepliesColumn({ children }: { children: ReactNode }) {
  const gt = useGT();
  const id = useId();
  const { width: viewport } = useViewportSize();
  const bounds = {
    minWidth: 320,
    maxWidth: Math.max(320, viewport - 440),
    edge: "right" as const,
  };
  const { width, setWidth, resetWidth, handlers } = useResizableWidth({
    ...bounds,
    storageKey: "t3code:comparison-replies-width",
    defaultWidth: Math.round(Math.min(496, Math.max(368, viewport * 0.32))),
  });
  return (
    <div
      data-cmp-side=""
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${width}px` } as React.CSSProperties}
    >
      <section id={id} data-cmp-chat="" aria-label={gt`Model replies`}>
        {children}
      </section>
      <RightPanelResizeHandle
        handlers={handlers}
        label={gt`Resize replies`}
        aria-controls={id}
        {...paneSeparatorProps({ ...bounds, width, setWidth, resetWidth })}
      />
      <PaneWidthReset edge="right" label={gt`Reset replies width`} onReset={resetWidth} />
    </div>
  );
}

function ComparisonBody({
  group,
  title,
  pick,
}: {
  group: Comparison;
  title: string;
  pick: (id: ThreadId | null) => void;
}) {
  const gt = useGT();
  const go = useWorkspaceNavigation();
  const project = useProject(scopeProjectRef(group.environmentId, group.projectId));
  const comparisonAvailable = supportsModelComparison(
    useServerConfigs().get(group.environmentId)?.environment.capabilities,
  );
  const rows = useComparisonRows(group);
  const [activeId, setActive] = useState(group.picked);
  const [reviewId, setReview] = useState<ThreadId | null>(null);
  const [applied, setApplied] = useState<ModelComparisonApplied | null>(null);
  const [combine, setCombine] = useState<"closed" | "open" | "hidden">("closed");
  const [pins, setPins] = useState<readonly ComparisonPin[]>([]);
  const [selectedPin, setSelectedPin] = useState<string | null>(null);
  const [layout, setLayout] = useState(DEFAULT_PREVIEW_LAYOUT);
  const [popups, setPopups] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pages resized for comparing are the chat's own tabs, so closing gives their size back
  useEffect(() => returnLiveTabSizes, []);
  const selected = rows.find((row) => row.run.threadId === group.picked);
  const current = rows.find((row) => row.run.threadId === activeId) ?? rows[0];
  if (!current) return null;
  const active = current.run.threadId;
  const reviewing = comparisonAvailable && selected && reviewId === selected.run.threadId;
  const combining = combine === "open";
  const prompt = rows.find((row) => row.result?.prompt)?.result?.prompt ?? "";
  const pin = pins.find((item) => item.id === selectedPin && item.threadId === active);
  const onActive = (id: ThreadId) => {
    setActive(id);
    setReview(null);
  };
  function onPick(id: ThreadId | null) {
    pick(id);
    setReview(null);
    if (id) setActive(id);
  }
  function onOpen(id: ThreadId, destination: "chat" | "changes" | "preview") {
    closeComparison();
    go(destination, scopeThreadRef(group.environmentId, id));
  }
  function onCombine() {
    setReview(null);
    setCombine("open");
  }
  function onSelectPin(id: string) {
    const item = pins.find((p) => p.id === id);
    if (item) setActive(item.threadId);
    setSelectedPin(id);
  }
  function leave() {
    if (reviewing) setReview(null);
    else if (combining) setCombine("hidden");
    else closeComparison();
  }
  const common = {
    rows,
    active,
    picked: selected?.run.threadId ?? null,
    onActive,
    onPick,
    onOpen,
    pins,
  };
  return (
    <dialog
      ref={present}
      className="cq-cmp"
      tabIndex={-1}
      aria-label={gt`Compare results`}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        leave();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          (event.target instanceof HTMLElement && event.target.closest(typingTarget))
        )
          return;
        const next = rows[Number(event.key) - 1];
        if (next && !reviewing) {
          event.preventDefault();
          onActive(next.run.threadId);
        }
      }}
    >
      <PortalContainerContext value={popups ?? undefined}>
        <div
          data-cmp-workspace=""
          data-combining={combining}
          data-reviewing={reviewing || undefined}
        >
          <RepliesColumn>
            <header data-cmp-title="">
              <h2>
                <span>{project?.title}</span>
                <ChevronRightIcon aria-hidden />
                <strong>{title || gt`Compare results`}</strong>
              </h2>
              <span>
                {selected
                  ? gt`Picked ${{ name: resultName(selected, rows) }}`
                  : gt`Comparing ${{ count: rows.length }}`}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Close comparison`}
                onClick={closeComparison}
              >
                <XIcon />
              </Button>
            </header>
            <div data-cmp-replies="">
              <ModelComparisonReplies
                {...common}
                prompt={prompt}
                branch={group.branch}
                commit={group.baseCommit ?? null}
                compact={combining || !!reviewing}
              />
              {applied && (
                <p role="status" data-cmp-status="">
                  <CheckIcon aria-hidden />
                  {gt`Applied ${plural(
                    { count: applied.files.length },
                    {
                      one: part`${n} file`,
                      other: part`${n} files`,
                    },
                  )} to ${{ branch: applied.branch }}. Changes are unstaged.`}
                </p>
              )}
              {selected && !combining && (
                <section data-cmp-decision="" ref={revealDecision} key={selected.run.threadId}>
                  <header>
                    <strong>{gt`You picked ${{ name: resultName(selected, rows) }}’s result.`}</strong>
                    <Button size="xs" variant="ghost" onClick={() => onPick(null)}>
                      <Undo2Icon />
                      {gt`Undo`}
                    </Button>
                  </header>
                  {reviewing ? (
                    <p>
                      {gt`Review the destination and changes before applying. Your pick hasn’t changed any files.`}
                    </p>
                  ) : (
                    <>
                      <button type="button" onClick={() => onOpen(selected.run.threadId, "chat")}>
                        <MessageSquareTextIcon aria-hidden />
                        <span>
                          {gt`Continue with this result`}
                          <small>{gt`Open its chat and worktree`}</small>
                        </span>
                        <ChevronRightIcon aria-hidden />
                      </button>
                      {comparisonAvailable && (
                        <button type="button" onClick={() => setReview(selected.run.threadId)}>
                          <FileDiffIcon aria-hidden />
                          <span>
                            {gt`Use this result`}
                            <small>{gt`Review files and confirm where to apply them`}</small>
                          </span>
                          <ChevronRightIcon aria-hidden />
                        </button>
                      )}
                    </>
                  )}
                </section>
              )}
            </div>
            <div hidden={combining || !!reviewing}>
              <ModelComparisonFollowUp
                group={group}
                rows={rows}
                allowAll={comparisonAvailable && rows.length > 1}
                picked={common.picked}
                onOpen={onOpen}
                onOpened={closeComparison}
              />
            </div>
            {combine !== "closed" && (
              <div data-cmp-combine="" hidden={!combining}>
                <ModelCombinationDraft
                  group={group}
                  rows={rows}
                  prompt={prompt}
                  pins={pins}
                  selectedPin={pin?.id ?? null}
                  onChangePins={setPins}
                  onSelectPin={onSelectPin}
                  onClose={() => setCombine("hidden")}
                  onOpened={closeComparison}
                />
              </div>
            )}
            {!combining && (
              <footer data-cmp-footer="">
                <span>
                  <GitBranchIcon aria-hidden />
                  <bdi>{group.branch}</bdi>
                  {group.baseCommit && <code>{group.baseCommit.slice(0, 7)}</code>}
                </span>
                <Button variant="outline" size="sm" onClick={onCombine}>
                  <CombineIcon />
                  {combine === "hidden" ? gt`Resume draft` : gt`Combine parts`}
                </Button>
              </footer>
            )}
          </RepliesColumn>
          <div data-cmp-surface="" className={reviewing ? "dark" : undefined}>
            {reviewing ? (
              <ModelComparisonReviewPane
                key={selected.run.threadId}
                group={group}
                row={selected}
                prompt={prompt}
                onClose={() => setReview(null)}
                onApplied={(result) => {
                  setApplied(result);
                  setReview(null);
                }}
              />
            ) : (
              <ModelComparisonPreview
                {...common}
                layout={layout}
                onLayout={setLayout}
                combining={combining}
                selectedPin={pin?.id ?? null}
                onCombine={onCombine}
                onPin={(item) => {
                  setPins((all) => [...all, item]);
                  setSelectedPin(item.id);
                }}
                onSelectPin={onSelectPin}
              />
            )}
          </div>
          {combining && pin && <FeedbackConnector pin={pin.id} model />}
        </div>
        <div ref={setPopups} />
      </PortalContainerContext>
    </dialog>
  );
}
