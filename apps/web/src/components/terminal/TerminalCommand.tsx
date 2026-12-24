import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  type OrchestrationV2ProjectedTurnItem,
  type ProjectScript,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { resolveTerminalLinkTarget } from "@t3tools/terminal-ghostty/links";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ChevronDown, CircleAlert, SquareTerminal, XIcon } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import { readEnvironmentScope } from "~/state/session";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { workEntryDisplayIndicatesToolFailure } from "~/session-logic";
import { TimelineRowCtx, type TimelineWorkEntry } from "../chat/timelineRowContext";
import { ConversationLayoutContext } from "../chat/conversationLayoutContext";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  busyPort,
  commandChatText,
  commandResultState,
  dismissCommandCard,
  fixCommandPrompt,
  outputExcerpt,
  outputLineTone,
  restoreCommandCard,
  testRunSummary,
} from "./TerminalCommandResult.logic";

type Report = OrchestrationV2ProjectedTurnItem;
type Actions = {
  thread: ScopedThreadRef;
  report: Report | null;
  related: readonly Report[];
  show: (item: Report | null, related?: readonly Report[]) => void;
  cwd: string | null;
  onRevealChat?: (() => void) | undefined;
  runScript: (
    script: ProjectScript,
    options?: {
      cwd: string;
      preferNewTerminal: boolean;
      rememberAsLastInvoked?: boolean;
      shellHistory?: "preserve";
    },
  ) => void;
  runCommand: (command: string) => void;
  addText: (text: string) => boolean;
  openFile: (path: string, line?: number) => void;
  review?: (() => void) | undefined;
};
const TerminalActionsContext = createContext<Actions | null>(null);
const ReceiptContext = createContext<Pick<
  Actions,
  "thread" | "show" | "report" | "addText"
> | null>(null);

export function TerminalActions({
  thread,
  open,
  cwd,
  children,
  runCommand,
  runScript,
  onRevealChat,
  addText,
  review,
}: {
  thread: ScopedThreadRef | null;
  open: boolean;
  cwd: string | null;
  children: ReactNode;
} & Pick<Actions, "runCommand" | "runScript" | "addText" | "review" | "onRevealChat">) {
  const [selected, setSelected] = useState<{
    key: string;
    item: Report;
    related: readonly Report[];
  } | null>(null);
  const key = thread && scopedThreadKey(thread);
  const report = open && selected?.key === key ? selected.item : null;
  if (selected && !report) setSelected(null);
  const show = useStableCallback((item: Report | null, related: readonly Report[] = []) => {
    if (!thread || !key || (item && item.sourceThreadId !== thread.threadId)) return;
    setSelected(item ? { key, item, related } : null);
    if (item) useTerminalUiStateStore.getState().showCommandOutput(thread);
  });
  const openFile = useStableCallback((path: string, line?: number) => {
    if (!thread || !cwd || !readEnvironmentScope(thread.environmentId, AuthFilesystemReadScope))
      return;
    const file = workspaceRelativeFilePath(resolveTerminalLinkTarget(path, cwd), cwd);
    if (file && file !== ".") useRightPanelStore.getState().openFile(thread, file, line);
  });
  return (
    <ReceiptContext value={thread ? { thread, show, report, addText } : null}>
      <TerminalActionsContext
        value={
          thread
            ? {
                thread,
                report,
                related: selected?.related ?? [],
                show,
                runCommand,
                runScript,
                cwd,
                onRevealChat,
                addText,
                openFile,
                review,
              }
            : null
        }
      >
        {children}
      </TerminalActionsContext>
    </ReceiptContext>
  );
}

export function useTerminalActions(ref: ScopedThreadRef) {
  const actions = use(TerminalActionsContext);
  return actions && scopedThreadKey(actions.thread) === scopedThreadKey(ref) ? actions : null;
}

export function TerminalCommandReceipt({
  entries,
  includeSuccess = false,
  cardOnly = false,
}: {
  entries: readonly TimelineWorkEntry[];
  includeSuccess?: boolean;
  /** For an open group, whose entries already carry the plain receipt. */
  cardOnly?: boolean;
}) {
  const gt = useGT();
  const actions = use(ReceiptContext);
  const conversation = use(ConversationLayoutContext);
  const ctx = use(TimelineRowCtx);
  if (
    !actions ||
    !ctx.threadRef ||
    ctx.turnItemSource ||
    scopedThreadKey(actions.thread) !== scopedThreadKey(ctx.threadRef)
  )
    return null;
  const entry = entries.findLast((v) => v.projectedItem?.item.type === "command_execution");
  const result = entry?.projectedItem;
  if (
    !result ||
    result.item.type !== "command_execution" ||
    result.sourceItemId === actions.report?.sourceItemId ||
    result.sourceThreadId !== actions.thread.threadId ||
    !entry
  )
    return null;
  const failed =
    workEntryDisplayIndicatesToolFailure(entry) && commandResultState(result.item) === "failed";
  if (!failed && !includeSuccess) return null;
  const output = failed ? (result.item.output ?? "") : "";
  const tail = terminalOutputPlainText(output.slice(-4096));
  const lines = tail.split("\n");
  const failedTests = failed && tail ? testRunSummary(lines)?.failedCount : null;
  const command = commandDisplayText(result.item.input);
  if (!command) return null;
  const actionable = failed && conversation && ctx.canOperateThread;
  const card = `${scopedThreadKey(actions.thread)}:${result.sourceItemId}`;
  const plain = !actionable || includeSuccess;
  if (plain && cardOnly) return null;
  const receipt = (
    <button
      type="button"
      className="cq-term-receipt"
      onClick={() =>
        actions.show(
          result,
          entries.flatMap(({ projectedItem: item }) =>
            item?.item.type === "command_execution" && item.sourceThreadId === result.sourceThreadId
              ? [item]
              : [],
          ),
        )
      }
    >
      {plain ? <SquareTerminal aria-hidden /> : null}
      <code dir="auto">{command}</code>
      {failed && (plain || failedTests || result.item.exitCode) ? (
        <span>
          {failedTests
            ? gt`${{ count: failedTests }} failed`
            : result.item.exitCode
              ? gt`Exit code ${{ code: result.item.exitCode }}`
              : gt`Failed`}
        </span>
      ) : null}
      <b>{gt`Show output`}</b>
      <ChevronDown aria-hidden />
    </button>
  );
  if (plain)
    return (
      <>
        {receipt}
        {actionable ? <RestoreFailedCommand card={card} /> : null}
      </>
    );
  const port = busyPort(tail);
  const nextPort = port && port < 65535 ? port + 1 : null;
  const error = lines.find((line) => outputLineTone(line) === "bad")?.trim();
  const exitCode = result.item.exitCode ?? undefined;
  const addRequest = (request: string) =>
    actions.addText(request + "\n\n" + commandChatText(command, ""));
  return (
    <FailedCommandCard
      card={card}
      receipt={receipt}
      detail={
        port ? (
          <p>{gt`Port ${{ port }} is already in use`}</p>
        ) : error ? (
          <code dir="auto">{error}</code>
        ) : null
      }
    >
      {nextPort && port ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            addRequest(
              gt`Try port ${{ nextPort }} instead of ${{ port }}. Leave the existing process running.`,
            )
          }
        >
          {gt`Use port ${{ port: nextPort }}`}
        </Button>
      ) : null}
      {port ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            addRequest(
              gt`Retry on port ${{ port }} if it’s available. Leave any existing process running.`,
            )
          }
        >
          {gt`Retry ${{ port }}`}
        </Button>
      ) : (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            actions.addText(
              fixCommandPrompt(command, exitCode, outputExcerpt(tail, output.length > 4096)),
            )
          }
        >
          {gt`Ask for a fix`}
        </Button>
      )}
    </FailedCommandCard>
  );
}

const DISMISSED_CARDS_KEY = "t3code:dismissed-command-cards:v1";
const DismissedCards = Schema.Array(Schema.String);
const NO_DISMISSED_CARDS: readonly string[] = [];

/** A full or blocked store still closes the card until the page reloads. */
const writeDismissedCards = (update: (cards: readonly string[]) => readonly string[]) =>
  writeLocalStorageValue(DISMISSED_CARDS_KEY, update, NO_DISMISSED_CARDS, DismissedCards, {
    keepRejected: true,
  });

function useDismissedCard(card: string) {
  const [dismissed] = useLocalStorage(DISMISSED_CARDS_KEY, NO_DISMISSED_CARDS, DismissedCards);
  return {
    dismissed: dismissed.includes(card),
    dismiss: () => writeDismissedCards((cards) => dismissCommandCard(cards, card)),
    restore: () => writeDismissedCards((cards) => restoreCommandCard(cards, card)),
  };
}

function FailedCommandCard({
  card,
  receipt,
  detail,
  children,
}: {
  card: string;
  receipt: ReactNode;
  detail: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const { dismissed, dismiss, restore } = useDismissedCard(card);
  if (dismissed) return null;
  return (
    <div data-command-recovery={card}>
      <div>
        <CircleAlert aria-hidden />
        <strong>{gt`Command failed`}</strong>
        {receipt}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Close failed command`}
          onClick={(event) => {
            const { ownerDocument } = event.currentTarget;
            const previous = focusBeforeCard(event.currentTarget);
            dismiss();
            const toastId = toastManager.add({
              type: "success",
              title: gt`Failed command closed`,
              description: gt`Open this reply's activity to find it again.`,
              actionProps: {
                children: gt`Undo`,
                onClick: () => {
                  toastManager.close(toastId);
                  flushSync(restore);
                  if (!focusCard(ownerDocument, card)) previous?.focus({ preventScroll: true });
                },
              },
            });
          }}
        >
          <XIcon />
        </Button>
      </div>
      <div>
        {detail}
        <div>{children}</div>
      </div>
    </div>
  );
}

function RestoreFailedCommand({ card }: { card: string }) {
  const gt = useGT();
  const { dismissed, restore } = useDismissedCard(card);
  return dismissed ? (
    <Button
      size="xs"
      variant="outline"
      onClick={({ currentTarget: { ownerDocument, parentElement } }) => {
        flushSync(restore);
        if (focusCard(ownerDocument, card)) {
          toastManager.add({ type: "success", title: gt`Failed command is back in the chat` });
          return;
        }
        parentElement?.querySelector<HTMLElement>(".cq-term-receipt")?.focus();
        toastManager.add({
          type: "info",
          title: gt`A later command took this card's place`,
          description: gt`Its output is still here.`,
        });
      }}
    >
      {gt`Show card in chat`}
    </Button>
  ) : null;
}

/** False when a later command took the card's place. */
function focusCard(document: Document, card: string) {
  const shown = document.querySelector<HTMLElement>(
    `[data-command-recovery="${CSS.escape(card)}"]`,
  );
  if (!shown) return false;
  shown.querySelector("button")?.focus({ preventScroll: true });
  // The composer floats over the end of the list, so in view is not always visible.
  const { x, width, top, bottom } = shown.getBoundingClientRect();
  const uncovered = [top + 1, bottom - 1].every((y) =>
    shown.contains(document.elementFromPoint(x + width / 2, y)),
  );
  if (!uncovered) shown.scrollIntoView({ block: "start" });
  return true;
}

/** The closing card takes the focused button with it, so focus moves to the control before it. */
function focusBeforeCard(button: HTMLElement) {
  const card = button.closest("[data-command-recovery]");
  const controls = button
    .closest("[data-timeline-root]")
    ?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]");
  if (!card || !controls) return;
  const previous = [...controls].findLast(
    (control) => control.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  previous?.focus({ preventScroll: true });
  return previous;
}
