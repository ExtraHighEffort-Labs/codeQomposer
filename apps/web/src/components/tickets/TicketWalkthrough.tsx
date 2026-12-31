import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  type TicketId,
  type TicketWalkthrough as Walkthrough,
  type TicketWalkthroughSnapshot,
  type TicketWalkthroughTask,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileCodeIcon,
  RefreshCwIcon,
  RouteIcon,
} from "lucide-react";
import { type MouseEvent, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { useRightPanelStore } from "~/rightPanelStore";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useDesignViewRequest } from "../design/designStudio";
import { Button } from "../ui/button";
import { openTickets } from "./openTickets";
import { TicketPatch } from "./TicketWalkthroughPatch";
import { ReceiptCheck } from "./TicketReceipt";
import { type BoardProps, isVerified, readyForReview } from "./TicketsPanel.logic";
import { TicketThreadLink } from "./TicketThreadLink";
import {
  hunkLine,
  showWalkthrough,
  stepTargets,
  stepTasks,
  updateWalkthroughView,
  walkthroughsAtom,
  walkthroughBoardKey,
  walkthroughFileKey,
  walkthroughStaleness,
  walkthroughView,
  walkthroughViewKey,
} from "@t3tools/client-runtime/state/ticket-walkthrough";
import { ticketEnvironment } from "~/state/tickets";
import { appAtomRegistry } from "~/rpc/atomRegistry";

interface WalkthroughProps extends BoardProps {
  /** Absent for the whole Swarm. */
  readonly ticketId?: TicketId | undefined;
}

function useWalkthroughRequest({ threadRef, board, ticketId }: WalkthroughProps) {
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(ticketEnvironment.walkthrough.permissionAtom(environmentId));
  const run = useAtomCommand(ticketEnvironment.walkthrough, { reportFailure: false });
  const resolve = useMessages();
  const key = walkthroughViewKey(walkthroughBoardKey(threadRef, board.runId), ticketId);

  async function load(refresh: boolean) {
    const version = board.spec?.version;
    if (!allowed || !version) return;
    if (walkthroughView(appAtomRegistry.get(walkthroughsAtom).views, key).loading) return;
    updateWalkthroughView(appAtomRegistry, key, (view) => ({
      ...view,
      loading: true,
      error: undefined,
    }));
    const result = await run({
      environmentId,
      input: {
        threadId,
        ...(ticketId ? { ticketId } : {}),
        expectedVersion: version,
        ...(refresh ? { refresh: true } : {}),
      },
    });
    updateWalkthroughView(appAtomRegistry, key, (view) =>
      result._tag === "Success"
        ? { ...view, loading: false, walkthrough: result.value }
        : { ...view, loading: false, error: formatEnvironmentQueryError(result.cause, resolve) },
    );
  }

  return { allowed, key, load };
}

export function TicketWalkthroughButton(props: WalkthroughProps) {
  const gt = useGT();
  const { allowed, load } = useWalkthroughRequest(props);
  if (!allowed) return null;
  return (
    <Button
      size="compact"
      variant="outline"
      data-walkthrough-button=""
      onClick={() => {
        showWalkthrough(
          appAtomRegistry,
          walkthroughBoardKey(props.threadRef, props.board.runId),
          props.ticketId ? { ticketId: props.ticketId } : {},
        );
        void load(false);
      }}
    >
      <RouteIcon aria-hidden="true" />
      {gt`Walk through changes`}
    </Button>
  );
}

function SnapshotLinks({
  snapshots,
  environmentId,
}: {
  readonly snapshots: readonly TicketWalkthroughSnapshot[];
  readonly environmentId: BoardProps["threadRef"]["environmentId"];
}) {
  const gt = useGT();
  const navigate = useNavigate();
  if (!snapshots.length) return null;

  function open(snapshot: TicketWalkthroughSnapshot) {
    const ref = scopeThreadRef(environmentId, snapshot.threadId);
    const panels = useRightPanelStore.getState();
    if (snapshot.kind === "preview") {
      const { previewVersionId: versionId, version } = snapshot;
      panels.openSnapshot(ref, { versionId, version }, true);
    } else {
      const { snapshotId } = snapshot;
      useDesignViewRequest.setState({ request: { threadKey: scopedThreadKey(ref), snapshotId } });
      panels.open(ref, "design");
    }
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }

  return (
    <ul className="flex flex-wrap gap-1.5">
      {snapshots.map((snapshot) => (
        <li
          key={snapshot.kind === "preview" ? snapshot.previewVersionId : snapshot.snapshotId}
          className="min-w-0"
        >
          <Button size="compact" variant="outline" onClick={() => open(snapshot)}>
            <span dir="auto" className="truncate">
              {snapshot.kind === "preview"
                ? gt`Preview v${{ version: snapshot.version }} · ${{ route: snapshot.route }}`
                : snapshot.number
                  ? gt`Design D${{ number: snapshot.number }}`
                  : gt`Design snapshot`}
            </span>
            <ArrowUpRightIcon aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Opens a file from the Lead's checkout, so only the Lead's own panel offers it. */
function OpenFileButton({
  threadRef,
  path,
  line,
}: {
  readonly threadRef: BoardProps["threadRef"];
  readonly path: string;
  readonly line: number | null;
}) {
  const gt = useGT();
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  if (!allowed || line === null) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      aria-label={gt`Open ${{ path }} at line ${{ line }}`}
      onClick={() => useRightPanelStore.getState().openFile(threadRef, path, line)}
    >
      <FileCodeIcon aria-hidden="true" />
      {gt`Open line ${{ line }}`}
    </Button>
  );
}

function FoldChevron() {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      className="mt-0.5 size-3 shrink-0 text-muted-foreground motion-chevron group-open/fold:rotate-90"
    />
  );
}

function TaskEvidence({
  task,
  viewKey,
  expanded,
  threadRef,
  viewerRef,
  board,
}: {
  readonly task: TicketWalkthroughTask;
  readonly viewKey: string;
  readonly expanded: ReadonlySet<string>;
} & Pick<BoardProps, "threadRef" | "viewerRef" | "board">) {
  const gt = useGT();
  const childThreadId = board.tickets.find((ticket) => ticket.id === task.ticketId)?.childThreadId;

  function toggle(file: string, open: boolean) {
    updateWalkthroughView(appAtomRegistry, viewKey, (view) => {
      if (view.expanded.has(file) === open) return view;
      const next = new Set(view.expanded);
      if (open) next.add(file);
      else next.delete(file);
      return { ...view, expanded: next };
    });
  }

  return (
    <section className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border bg-muted/20 p-3 text-xs">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="me-auto min-w-0 text-sm font-semibold wrap-anywhere" dir="auto">
          {task.ticketId} · {task.title}
        </h4>
        {task.baseSha && task.headSha && (
          <span className="text-muted-foreground">
            {gt`Commits`}{" "}
            <code dir="ltr" className="font-mono text-foreground">
              {task.baseSha.slice(0, 7)}..{task.headSha.slice(0, 7)}
            </code>
          </span>
        )}
      </header>
      {task.checks.length > 0 && (
        <ul className="grid grid-cols-1 gap-1.5">
          {task.checks.map((check) => (
            <li key={check.itemId} className="min-w-0 rounded-lg border bg-background">
              <ReceiptCheck check={check} />
            </li>
          ))}
        </ul>
      )}
      {task.waiverReason && (
        <p className="rounded-lg border border-warning/30 bg-warning/5 px-2.5 py-2 whitespace-pre-wrap wrap-anywhere">
          <strong className="font-medium text-warning-foreground">{gt`Checks waived by the Lead`}</strong>{" "}
          <bdi>{task.waiverReason}</bdi>
        </p>
      )}
      {!task.checks.length && !task.waiverReason && (
        <p className="text-muted-foreground">{gt`No checks recorded.`}</p>
      )}
      {(task.summary || task.evidence) && (
        <details className="group/fold motion-disclosure">
          <summary className="flex cursor-pointer list-none items-start gap-1.5 font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <FoldChevron />
            {gt`Agent notes, not confirmed by the server`}
          </summary>
          {[task.summary, task.evidence].map(
            (note, index) =>
              note && (
                <p
                  // oxlint-disable-next-line react/no-array-index-key -- A fixed pair of notes that can read the same.
                  key={index}
                  dir="auto"
                  className="mt-1.5 whitespace-pre-wrap wrap-anywhere"
                >
                  {note}
                </p>
              ),
          )}
        </details>
      )}
      <ul className="grid grid-cols-1 gap-1.5">
        {task.files.map((file) => {
          const fileKey = walkthroughFileKey(task.ticketId, file.path);
          const open = expanded.has(fileKey);
          return (
            <li key={file.path} className="min-w-0">
              <details
                data-file={fileKey}
                className="group/fold rounded-lg border bg-background motion-disclosure"
                open={open}
                onToggle={(event) => toggle(fileKey, event.currentTarget.open)}
              >
                <summary
                  dir="ltr"
                  className="flex scroll-mb-14 cursor-pointer list-none items-start gap-1.5 rounded-lg px-2.5 py-2 font-mono wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
                >
                  <FoldChevron />
                  <span className="min-w-0">
                    {file.path} <span className="text-success-foreground">+{file.additions}</span>{" "}
                    <span className="text-destructive-foreground">−{file.deletions}</span>
                  </span>
                </summary>
                {open && (
                  <div className="grid grid-cols-1 gap-2 border-t p-2">
                    {file.note && <p className="text-warning-foreground">{file.note}</p>}
                    {file.hunks.map((hunk) => (
                      <div
                        key={hunk.id}
                        data-hunk={hunk.id}
                        tabIndex={-1}
                        role="group"
                        aria-label={gt`${{ path: file.path }}, changed lines from ${{ line: hunk.newStart }}`}
                        className="grid min-w-0 scroll-mb-14 grid-cols-1 rounded-md border focus:outline-2 focus:outline-ring"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-2 py-1">
                          <span className="text-muted-foreground tabular-nums">
                            {gt`Line ${{ line: hunk.newStart }} · ${{ count: hunk.newLines }} lines`}
                          </span>
                          {!viewerRef && (
                            <OpenFileButton
                              threadRef={threadRef}
                              path={file.path}
                              line={hunkLine(hunk)}
                            />
                          )}
                        </div>
                        {hunk.patch ? (
                          <pre
                            dir="ltr"
                            tabIndex={0}
                            className="max-h-[45dvh] overflow-auto p-2 font-mono"
                          >
                            <TicketPatch patch={hunk.patch} />
                          </pre>
                        ) : (
                          <p className="px-2 py-1.5 text-muted-foreground">
                            {gt`These lines did not fit in the walkthrough.`}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </details>
            </li>
          );
        })}
      </ul>
      <SnapshotLinks snapshots={task.snapshots} environmentId={threadRef.environmentId} />
      {task.gaps.length > 0 && (
        <ul className="list-disc ps-4 text-warning-foreground">
          {task.gaps.map((gap) => (
            <li key={gap}>{gap}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {childThreadId && (
          <TicketThreadLink environmentId={threadRef.environmentId} threadId={childThreadId}>
            {gt`Open thread`}
          </TicketThreadLink>
        )}
        {task.reviewThreadId && (
          <TicketThreadLink environmentId={threadRef.environmentId} threadId={task.reviewThreadId}>
            {gt`Open reviewer thread`}
          </TicketThreadLink>
        )}
      </div>
    </section>
  );
}

function Steps({
  walkthrough,
  viewKey,
  threadRef,
  viewerRef,
  board,
}: {
  readonly walkthrough: Walkthrough;
  readonly viewKey: string;
} & Pick<BoardProps, "threadRef" | "viewerRef" | "board">) {
  const gt = useGT();
  const stepId = useAtomValue(
    walkthroughsAtom,
    (state) => walkthroughView(state.views, viewKey).stepId,
  );
  const expanded = useAtomValue(
    walkthroughsAtom,
    (state) => walkthroughView(state.views, viewKey).expanded,
  );
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const found = walkthrough.steps.findIndex((step) => step.id === stepId);
  const index = Math.max(0, found);
  const step = walkthrough.steps[index];
  if (!step) return <p role="status">{gt`There is nothing to walk through.`}</p>;
  const total = walkthrough.steps.length;
  const kinds = { requirement: gt`Requirement`, criterion: gt`Acceptance criterion` };
  const targets = stepTargets(walkthrough, step);
  const tasks = stepTasks(walkthrough, step);

  function select(next: number) {
    const id = walkthrough.steps[next]?.id;
    if (!id) return;
    flushSync(() =>
      updateWalkthroughView(appAtomRegistry, viewKey, (view) => ({ ...view, stepId: id })),
    );
    heading.current?.focus();
  }

  function jump(target: (typeof targets)[number]) {
    const fileKey = walkthroughFileKey(target.ticketId, target.file.path);
    const file = root.current?.querySelector<HTMLElement>(`[data-file="${CSS.escape(fileKey)}"]`);
    // A fold still growing would leave the lines short of where they scroll to.
    file?.setAttribute("data-mh-at-once", "");
    flushSync(() =>
      updateWalkthroughView(appAtomRegistry, viewKey, (view) => ({
        ...view,
        expanded: new Set(view.expanded).add(fileKey),
      })),
    );
    const element = target.hunk
      ? file?.querySelector<HTMLElement>(`[data-hunk="${CSS.escape(target.hunk.id)}"]`)
      : file?.querySelector<HTMLElement>("summary");
    element?.scrollIntoView({ block: "nearest" });
    element?.focus({ preventScroll: true });
    file?.removeAttribute("data-mh-at-once");
  }

  return (
    <div
      ref={root}
      className="grid min-w-0 grid-cols-1 items-start gap-3 @2xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]"
    >
      <nav aria-label={gt`Walkthrough steps`} className="min-w-0">
        <ol className="grid max-h-40 grid-cols-1 gap-0.5 overflow-y-auto rounded-xl border bg-muted/30 p-1 @2xl:max-h-[70dvh]">
          {walkthrough.steps.map((item, position) => (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                aria-current={position === index ? "step" : undefined}
                onClick={() => select(position)}
                className="flex min-h-8 w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs motion-press hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=step]:bg-background aria-[current=step]:font-medium pointer-coarse:min-h-10"
              >
                <span className="text-muted-foreground tabular-nums">{position + 1}</span>
                <span dir="auto" className="line-clamp-2 min-w-0 wrap-anywhere">
                  <span className="text-muted-foreground">
                    {item.kind === "requirement"
                      ? gt`Spec`
                      : (item.ticketIds[0] ?? kinds.criterion)}{" "}
                    ·{" "}
                  </span>
                  {item.title}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <article className="grid min-w-0 grid-cols-1 gap-3">
        <header key={step.id} className="grid grid-cols-1 gap-1 motion-view [--motion-from-y:0.5]">
          <p className="text-xs text-muted-foreground">
            {kinds[step.kind]} · {gt`Step ${{ current: index + 1 }} of ${{ total }}`}
          </p>
          <h3
            ref={heading}
            tabIndex={-1}
            dir="auto"
            className="text-base font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
          >
            {step.title}
          </h3>
          <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
            {step.why}
          </p>
          {step.kind === "requirement" && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span dir="auto">{step.section}</span>
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => openTickets(viewerRef ?? threadRef, "spec")}
              >
                {step.line ? gt`Open spec · line ${{ line: step.line }}` : gt`Open spec`}
              </Button>
            </div>
          )}
        </header>
        {targets.length > 0 && (
          <ul aria-label={gt`Changes for this step`} className="grid grid-cols-1 gap-1">
            {targets.map((target) => {
              const line = target.hunk ? hunkLine(target.hunk) : null;
              const first = target.hunk ?? target.file.hunks[0];
              return (
                <li
                  key={JSON.stringify([target.ticketId, target.file.path, target.hunk?.id])}
                  className="flex min-w-0 flex-wrap items-center gap-2"
                >
                  <button
                    type="button"
                    dir="ltr"
                    onClick={() => jump(target)}
                    className="min-h-8 min-w-0 flex-1 cursor-pointer rounded-lg border px-2.5 py-1 text-start font-mono text-xs wrap-anywhere motion-press hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10"
                  >
                    {line === null ? target.file.path : `${target.file.path}:${line}`}
                  </button>
                  {!viewerRef && (
                    <OpenFileButton
                      threadRef={threadRef}
                      path={target.file.path}
                      line={first ? hunkLine(first) : null}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!viewerRef && tasks.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {gt`Files open as they are now. Lines may have moved since the verified commit.`}
          </p>
        )}
        {tasks.map((task) => (
          <TaskEvidence
            key={task.ticketId}
            task={task}
            viewKey={viewKey}
            expanded={expanded}
            threadRef={threadRef}
            viewerRef={viewerRef}
            board={board}
          />
        ))}
        <div className="sticky bottom-0 flex justify-between gap-2 bg-background py-2">
          <Button
            size="compact"
            variant="outline"
            disabled={index === 0}
            onClick={() => select(index - 1)}
          >
            <ChevronLeftIcon aria-hidden="true" />
            {gt`Previous`}
          </Button>
          <Button
            size="compact"
            variant="outline"
            disabled={index === total - 1}
            onClick={() => select(index + 1)}
          >
            {gt`Next`}
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>
      </article>
    </div>
  );
}

export function TicketWalkthrough(props: WalkthroughProps) {
  const gt = useGT();
  const { threadRef, board, ticketId } = props;
  const { allowed, key, load } = useWalkthroughRequest(props);
  const { walkthrough, loading, error } = useAtomValue(walkthroughsAtom, (state) =>
    walkthroughView(state.views, key),
  );
  const title = useRef<HTMLHeadingElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus into the view that replaced the button.
  useLayoutEffect(() => title.current?.focus(), []);
  const version = board.spec?.version ?? 0;
  const stale = walkthrough ? walkthroughStaleness(board, walkthrough) : null;
  const ticket = board.tickets.find((entry) => entry.id === ticketId);
  const ready = ticketId ? !!ticket && isVerified(version, ticket) : readyForReview(board);

  function back({ currentTarget }: MouseEvent<HTMLButtonElement>) {
    const panel = currentTarget.closest("section");
    flushSync(() =>
      showWalkthrough(appAtomRegistry, walkthroughBoardKey(threadRef, board.runId), null),
    );
    panel?.querySelector<HTMLElement>("[data-walkthrough-button]")?.focus();
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-5xl min-w-0 flex-1 flex-col gap-3 overflow-y-auto motion-arrive">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="compact" variant="ghost-muted" onClick={back}>
          <ArrowLeftIcon aria-hidden="true" />
          {ticketId ? gt`Back to task` : gt`All tasks`}
        </Button>
        <h2
          ref={title}
          tabIndex={-1}
          className="me-auto text-lg font-semibold focus-visible:outline-2 focus-visible:outline-ring"
        >
          {ticketId ? gt`${{ ticketId }} walkthrough` : gt`Walkthrough`}
        </h2>
        {walkthrough && (
          <span className="text-xs text-muted-foreground">
            {gt`Spec v${{ version: walkthrough.specVersion }}`}
          </span>
        )}
      </div>
      {stale && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2"
        >
          <p className="me-auto min-w-0">
            {stale === "spec"
              ? gt`This describes Spec v${{ old: walkthrough?.specVersion ?? 0 }}. The Swarm is now on Spec v${{ version }}.`
              : gt`The results changed after this walkthrough was made.`}{" "}
            {!ready && gt`You can refresh once the work is verified again.`}
          </p>
          <Button
            size="compact"
            variant="outline"
            disabled={!allowed || !ready || loading}
            onClick={() => void load(true)}
          >
            <RefreshCwIcon aria-hidden="true" />
            {gt`Refresh walkthrough`}
          </Button>
        </div>
      )}
      {loading && <p role="status">{gt`Loading walkthrough…`}</p>}
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert">{error}</p>
          <Button
            size="compact"
            variant="outline"
            disabled={loading}
            onClick={() => void load(false)}
          >
            {gt`Retry`}
          </Button>
        </div>
      )}
      {!walkthrough && !loading && !error && (
        <Button size="compact" variant="outline" onClick={() => void load(false)}>
          {gt`Load walkthrough`}
        </Button>
      )}
      {walkthrough && (
        <>
          <Steps
            walkthrough={walkthrough}
            viewKey={key}
            threadRef={threadRef}
            viewerRef={props.viewerRef}
            board={board}
          />
          <SnapshotLinks
            snapshots={walkthrough.snapshots}
            environmentId={threadRef.environmentId}
          />
          {walkthrough.omissions.length > 0 && (
            <div className="text-xs text-muted-foreground">
              <h3 className="font-medium">{gt`Left out of this walkthrough`}</h3>
              <ul className="list-disc ps-4">
                {walkthrough.omissions.map((omission) => (
                  <li key={omission}>{omission}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
