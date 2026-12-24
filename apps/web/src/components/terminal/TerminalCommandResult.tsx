import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId, OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import {
  normalizeTerminalOutput,
  TERMINAL_PALETTES,
  terminalOutputPlainText,
  terminalOutputSpans,
} from "@t3tools/shared/terminalOutput";
import type { TerminalLinkMatch } from "@t3tools/terminal-ghostty/links";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EllipsisIcon,
  FileCode2Icon,
  GitCompareArrowsIcon,
  MessageSquarePlusIcon,
  MinusIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  type Ref,
  type ReactNode,
  use,
  useId,
  useImperativeHandle,
  useState,
} from "react";

import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useTurnItemDetail } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useCommandOutputStreaming } from "../chat/CommandOutputPanel";
import { resolveExternalWebLinkHref } from "../chat/externalLinkContextMenu";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  commandChatText,
  commandElapsedMs,
  type CommandExecutionItem,
  commandResultState,
  failedTestCount,
  failureKey,
  fixCommandPrompt,
  type LinkedSegment,
  linkedSegments,
  outputLinks,
  outputExcerpt,
  outputLines,
  outputLineTone,
  shownTestSummary,
  SUMMARY_FAILURES,
  SUMMARY_PASSED_ROWS,
  type TestFailure,
  type TestRunSummary,
  testRunSummary,
} from "./TerminalCommandResult.logic";
import "./terminalCommandResult.css";
import { useTerminalServers } from "./TerminalProjectTools";
import { discoveredServerForLink, localServerLink } from "./terminalTargets.logic";

type OpenFile = (path: string, line?: number, column?: number) => void;
const ServerContext = createContext<ReturnType<typeof useTerminalServers> | null>(null);

export interface TerminalCommandResultProps {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly outputRef?: Ref<() => string>;
  readonly onRerun?: ((command: string) => void) | undefined;
  readonly onAddToChat?: ((text: string) => void) | undefined;
  readonly onFix?: ((text: string) => void) | undefined;
  readonly onOpenFile?: OpenFile | undefined;
  readonly onReviewChanges?: (() => void) | undefined;
  readonly onPreviewOpen?: (() => void) | undefined;
}

/**
 * One command's result in the terminal: its header, output, a test summary when the output
 * proves one, and the actions a result offers. Output is read only while this is mounted.
 */
export function TerminalCommandResult(props: TerminalCommandResultProps) {
  const item = props.projectedItem.item;
  return item.type === "command_execution" ? <CommandResult {...props} item={item} /> : null;
}

/**
 * Streams while the command runs where the environment can, else fetches withheld output.
 * Both end with the mount; finished output is a single read either way.
 */
function useResultOutput(
  projectedItem: OrchestrationV2ProjectedTurnItem,
  wireItem: CommandExecutionItem,
  environmentId: EnvironmentId,
) {
  const gt = useGT();
  const streams = useCommandOutputStreaming(environmentId);
  const input = { threadId: projectedItem.sourceThreadId, itemId: projectedItem.sourceItemId };
  const stream = useEnvironmentQuery<CommandOutputView, unknown>(
    streams ? orchestrationEnvironment.v2.commandOutput({ environmentId, input }) : null,
  );
  const fetches = !streams && turnItemNeedsDetailFetch(wireItem);
  const detail = useTurnItemDetail(
    fetches ? { environmentId, ...input, revision: turnItemDetailRevision(wireItem) } : null,
  );
  const fetched = detail.data?.item;
  const item = fetched?.type === "command_execution" ? fetched : wireItem;
  if (streams) {
    return {
      item,
      text: stream.data?.output.text ?? "",
      truncated: stream.data?.output.truncated ?? false,
      loading: stream.data === null && stream.error === null,
      error: stream.error,
    };
  }
  const raw = turnItemOutputText(item);
  const normalized = raw === null ? null : normalizeTerminalOutput(raw);
  const waiting = fetches && item === wireItem;
  return {
    item,
    text: normalized?.text ?? "",
    truncated: normalized?.truncated ?? false,
    loading: waiting && detail.isPending,
    error: !waiting
      ? null
      : detail.data?.item === null
        ? gt`Output is no longer available.`
        : detail.error,
  };
}

function CommandResult(
  props: TerminalCommandResultProps & { readonly item: CommandExecutionItem },
) {
  const { onRerun, onAddToChat, onFix, onOpenFile, onReviewChanges } = props;
  const gt = useGT();
  const m = useMessages();
  const appearance = useRenderedAppearance();
  const servers = useTerminalServers(
    {
      environmentId: props.environmentId,
      threadId: props.projectedItem.sourceThreadId,
    },
    props.onPreviewOpen,
  );
  const bodyId = useId();
  const [expanded, setExpanded] = useState(true);
  const [fullOutput, setFullOutput] = useState(false);
  // Read while collapsed too, so the header's failed-test count holds still.
  const output = useResultOutput(props.projectedItem, props.item, props.environmentId);
  useImperativeHandle(props.outputRef, () => () => terminalOutputPlainText(output.text), [
    output.text,
  ]);
  const state = commandResultState(output.item);
  const command = commandDisplayText(output.item.input);
  const lines = outputLines(output.text);
  const settled = state !== "running";
  const parsed = settled
    ? testRunSummary(lines.map((line) => terminalOutputPlainText(line)))
    : null;
  const summary = shownTestSummary(state, lines.length, parsed);
  const showSummary = summary !== null && !fullOutput;
  const failedCount = state === "failed" ? failedTestCount(parsed) : null;
  const elapsedMs = settled ? commandElapsedMs(output.item) : null;
  const exitCode = output.item.exitCode;

  const pill =
    state === "running"
      ? gt`Running`
      : state === "stopped"
        ? gt`Stopped`
        : state === "failed"
          ? failedCount !== null
            ? gt`${{ count: failedCount }} failed`
            : exitCode !== undefined
              ? gt`Exit code ${{ code: exitCode }}`
              : gt`Failed`
          : null;

  const agentExcerpt = () => outputExcerpt(terminalOutputPlainText(output.text), output.truncated);
  const copy = (value: string, target: string) => {
    void writeTextToClipboard(value, namedClipboardTarget(target)).then(
      (copied) => {
        if (copied) toastManager.add({ type: "success", title: gt`Copied` });
      },
      (error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not copy to the clipboard.`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        });
      },
    );
  };
  const addToChat = onAddToChat
    ? () => onAddToChat(commandChatText(command, agentExcerpt()))
    : undefined;

  return (
    <div data-command-result="result" data-state={state}>
      <div data-command-result="row">
        <button
          type="button"
          data-command-result="cmd"
          aria-expanded={expanded}
          aria-controls={bodyId}
          disabled={!settled}
          onClick={() => setExpanded(!expanded)}
        >
          <span data-command-result="status" aria-hidden="true">
            {state === "running" ? (
              <i />
            ) : state === "stopped" ? (
              <MinusIcon />
            ) : state === "failed" ? (
              <XIcon />
            ) : (
              <CheckIcon />
            )}
          </span>
          {pill === null ? <span className="sr-only">{gt`Completed`}</span> : null}
          <code>{command}</code>
          {pill === null ? null : <span data-command-result="pill">{pill}</span>}
          <span data-command-result="spacer" />
          {elapsedMs === null ? null : (
            <span data-command-result="elapsed">{formatDuration(elapsedMs, m)}</span>
          )}
          <ChevronDownIcon data-command-result="chevron" aria-hidden="true" />
        </button>
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-sm"
                      className="flex-none"
                      aria-label={gt`Command actions`}
                    />
                  }
                />
              }
            >
              <EllipsisIcon aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup>{gt`Command actions`}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            {onRerun && settled ? (
              <MenuItem onClick={() => onRerun(command)}>{gt`Rerun`}</MenuItem>
            ) : null}
            <MenuItem onClick={() => copy(command, "command")}>{gt`Copy command`}</MenuItem>
            <MenuItem
              disabled={output.text.length === 0}
              onClick={() => copy(terminalOutputPlainText(output.text), "command output")}
            >
              {gt`Copy raw output`}
            </MenuItem>
            {addToChat ? <MenuItem onClick={addToChat}>{gt`Add to chat`}</MenuItem> : null}
          </MenuPopup>
        </Menu>
      </div>
      {expanded ? (
        <div id={bodyId} data-command-result="body">
          {output.error ? (
            <p data-command-result="note" data-tone="bad">
              <T>
                Couldn&apos;t load output: <Var>{output.error}</Var>
              </T>
            </p>
          ) : lines.length > 0 ? null : output.loading ? (
            <p data-command-result="note">
              <T>Loading output…</T>
            </p>
          ) : settled ? (
            <p data-command-result="note">
              <T>No output.</T>
            </p>
          ) : (
            <p data-command-result="note">{gt`Starting…`}</p>
          )}
          {showSummary ? (
            <TestSummary summary={summary} cwd={props.cwd} onOpenFile={onOpenFile} />
          ) : lines.length > 0 ? (
            // A scrolling region needs the keyboard.
            <div data-command-result="out" tabIndex={0}>
              {output.truncated ? (
                <div data-command-result="line" data-tone="note">
                  <T>Earlier output not shown</T>
                </div>
              ) : null}
              <ServerContext value={servers}>
                {lines.map((line, index) => (
                  <OutputLine
                    // oxlint-disable-next-line react/no-array-index-key -- stateless lines; appended ones keep their memo
                    key={index}
                    line={line}
                    appearance={appearance}
                    onOpenFile={onOpenFile}
                  />
                ))}
              </ServerContext>
            </div>
          ) : null}
          {settled && ((state === "failed" && onFix) || onRerun || addToChat) ? (
            <div data-command-result="actions">
              {state === "failed" && onFix ? (
                <Button
                  type="button"
                  size="lg"
                  onClick={() => onFix(fixCommandPrompt(command, exitCode, agentExcerpt()))}
                >
                  <BotIcon aria-hidden="true" />
                  {gt`Fix with agent`}
                </Button>
              ) : null}
              {onRerun ? (
                <Button type="button" size="lg" variant="outline" onClick={() => onRerun(command)}>
                  <RotateCwIcon aria-hidden="true" />
                  {gt`Rerun`}
                </Button>
              ) : null}
              {addToChat ? (
                <Button type="button" variant="ghost-muted" onClick={addToChat}>
                  <MessageSquarePlusIcon aria-hidden="true" />
                  {gt`Add to chat`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {state === "passed" && onReviewChanges ? (
            <div data-command-result="actions">
              <Button type="button" size="lg" variant="outline" onClick={onReviewChanges}>
                <GitCompareArrowsIcon aria-hidden="true" />
                {gt`Review changes`}
                <ArrowRightIcon aria-hidden="true" />
              </Button>
            </div>
          ) : null}
          {summary === null ? null : (
            <button
              type="button"
              data-command-result="toggle"
              aria-expanded={fullOutput}
              onClick={() => setFullOutput(!fullOutput)}
            >
              {fullOutput ? (
                <ChevronUpIcon aria-hidden="true" />
              ) : (
                <ChevronDownIcon aria-hidden="true" />
              )}
              {fullOutput
                ? gt`Show summary`
                : gt`${plural(
                    { count: lines.length },
                    {
                      one: part`Full output · ${{ count: lines.length }} line`,
                      other: part`Full output · ${{ count: lines.length }} lines`,
                    },
                  )}`}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

const OutputLine = memo(function OutputLine(props: {
  readonly line: string;
  readonly appearance: keyof typeof TERMINAL_PALETTES;
  readonly onOpenFile: OpenFile | undefined;
}) {
  const plain = terminalOutputPlainText(props.line);
  const segments = linkedSegments(
    terminalOutputSpans(props.line, TERMINAL_PALETTES[props.appearance]),
    outputLinks(plain),
  );
  return (
    <div data-command-result="line" data-tone={outputLineTone(plain) ?? undefined}>
      {segments.map((segment) => (
        <Segment key={segment.start} segment={segment} onOpenFile={props.onOpenFile} />
      ))}
    </div>
  );
});

function Segment(props: {
  readonly segment: LinkedSegment;
  readonly onOpenFile: OpenFile | undefined;
}) {
  const { link, pieces } = props.segment;
  const content = pieces.map((piece) =>
    piece.style === null ? (
      <Fragment key={piece.start}>{piece.text}</Fragment>
    ) : (
      <span key={piece.start} style={piece.style}>
        {piece.text}
      </span>
    ),
  );
  if (link === null) return content;
  if (link.kind === "url") {
    const href = resolveExternalWebLinkHref(link.text);
    if (!href) return content;
    const url = new URL(href);
    if (localServerLink(url)) {
      return <ServerLink url={url}>{content}</ServerLink>;
    }
    return (
      <a data-command-result="link" href={href} target="_blank" rel="noreferrer">
        {content}
      </a>
    );
  }
  const onOpenFile = props.onOpenFile;
  return onOpenFile ? (
    <button type="button" data-command-result="link" onClick={() => openPathLink(link, onOpenFile)}>
      {content}
    </button>
  ) : (
    content
  );
}

function ServerLink({ url, children }: { url: URL; children: ReactNode }) {
  const gt = useGT();
  const context = use(ServerContext);
  if (!context?.canPreview) return children;
  const server = discoveredServerForLink(url, context.servers);
  if (!server) return children;
  return (
    <button
      type="button"
      data-command-result="link"
      aria-label={gt`Open ${{ address: server.url }} in Preview`}
      onClick={() => void context.openInPreview(server)}
    >
      {children}
    </button>
  );
}

function openPathLink(link: TerminalLinkMatch, onOpenFile: OpenFile) {
  const position = splitFilePathPosition(link.text);
  onOpenFile(position.path, position.line, position.column);
}

function TestSummary(props: {
  readonly summary: TestRunSummary;
  readonly cwd: string;
  readonly onOpenFile: OpenFile | undefined;
}) {
  const gt = useGT();
  const { summary } = props;
  const passed = summary.passed.slice(0, SUMMARY_PASSED_ROWS);
  const morePassed = Math.max(0, (summary.passedCount ?? summary.passed.length) - passed.length);
  const failures = summary.failures.slice(0, SUMMARY_FAILURES);
  const moreFailed = Math.max(
    0,
    (summary.failedCount ?? summary.failures.length) - failures.length,
  );
  return (
    <div data-command-result="summary">
      {passed.length > 0 || morePassed > 0 ? (
        <div data-command-result="passing">
          {passed.map((name) => (
            <div key={name} data-command-result="line" data-tone="good">
              {"✓ "}
              {name}
            </div>
          ))}
          {morePassed > 0 ? (
            <div data-command-result="line" data-tone="good">
              {"✓ "}
              {passed.length > 0
                ? gt`${{ count: morePassed }} more passed`
                : gt`${{ count: morePassed }} passed`}
            </div>
          ) : null}
        </div>
      ) : null}
      {failures.map((failure) => (
        <FailureCard
          key={failureKey(failure)}
          failure={failure}
          cwd={props.cwd}
          onOpenFile={props.onOpenFile}
        />
      ))}
      {moreFailed > 0 ? (
        <div data-command-result="line" data-tone="bad">
          {gt`${{ count: moreFailed }} more failed`}
        </div>
      ) : null}
    </div>
  );
}

function FailureCard(props: {
  readonly failure: TestFailure;
  readonly cwd: string;
  readonly onOpenFile: OpenFile | undefined;
}) {
  const gt = useGT();
  const { failure, onOpenFile } = props;
  const location = failure.location;
  const sourcePath =
    location === null
      ? null
      : `${workspaceRelativeFilePath(location.path, props.cwd) ?? location.path}:${location.line}`;
  return (
    <div data-command-result="error">
      <div data-command-result="case">
        <XIcon aria-hidden="true" />
        <strong>{failure.name}</strong>
      </div>
      {failure.expected !== null && failure.received !== null ? (
        <div data-command-result="values">
          <span>
            {gt`Expected`} <strong>{failure.expected}</strong>
          </span>
          <span>
            {gt`Received`} <strong>{failure.received}</strong>
          </span>
        </div>
      ) : failure.message !== null ? (
        <div data-command-result="message">{failure.message}</div>
      ) : null}
      {location === null ? null : onOpenFile ? (
        <button
          type="button"
          data-command-result="source"
          onClick={() => onOpenFile(location.path, location.line, location.column)}
        >
          <FileCode2Icon aria-hidden="true" />
          <span>{sourcePath}</span>
          <ArrowUpRightIcon aria-hidden="true" />
        </button>
      ) : (
        <span data-command-result="source">
          <FileCode2Icon aria-hidden="true" />
          <span>{sourcePath}</span>
        </span>
      )}
    </div>
  );
}
