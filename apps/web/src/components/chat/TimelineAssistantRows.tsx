import { ReadAloudButton, toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, type RunId, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import {
  agentDelegateWorktrees,
  agentWorkingDirectories,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useState } from "react";
import { type ChatMessage, type TurnDiffSummary } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { KnowledgeSources, useKnowledgeReplies } from "../knowledge/KnowledgeReplies";
import { ConversationPreviewContext } from "./conversationLayoutContext";
import {
  GitForkIcon,
  ReplyIcon,
  MonitorIcon,
  ArrowUpRightIcon,
  LayoutGridIcon,
} from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { checkpointFileTotals } from "@t3tools/client-runtime/state/thread-checkpoints";
import { ChangedFilesCard, type ChangedFilesGroup } from "./ChangedFilesTree";
import {
  changedFileTotals,
  turnChanges,
  turnHasChanges,
} from "@t3tools/client-runtime/state/thread-repositories";
import { useFileContextMenuHandler } from "../../fileContextMenu";
import {
  readResponseSubagents,
  useAssistantMessageText,
  useProject,
  useQuietThreadShell,
} from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readEnvironmentThreadsWithFamily, readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { vcsEnvironment } from "../../state/vcs";

const NO_VCS_STATUS = Atom.make(AsyncResult.initial());

export function AssistantTimelineRow({
  row,
  latest,
}: {
  latest: boolean;
  row: Extract<TimelineRow, { kind: "message" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const noteLinks = useKnowledgeReplies();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const readAloudId = `${ctx.routeThreadKey}:${row.message.id}`;
  const emptyResponse = !row.message.streaming && text.trim().length === 0;
  const messageText = emptyResponse && !row.suppressEmptyResponse ? gt`(empty response)` : text;
  const meta = row.showAssistantMeta ? (
    <>
      <KnowledgeSources runId={row.message.runId} />
      <AssistantMessageMeta
        className="-mx-1.5 mt-1.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        latest={latest}
      />
    </>
  ) : null;

  return (
    <>
      <div className="relative min-w-0">
        <MessageAuthorHeading>
          {gt({ context: "author of a message in the conversation" })`Agent`}
        </MessageAuthorHeading>
        <div
          data-thread-find-text="true"
          ref={readAloudHighlightRoot(readAloudId)}
          onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
          onMouseLeave={() => clearReadAloudHover(readAloudId)}
          onClick={(event) => {
            const reading = jumpReadAloudOnClick(readAloudId, text, event.nativeEvent);
            if (reading)
              void reading.then(() => toastReadAloudError(readAloudId, gt`Could not read aloud`));
          }}
        >
          <AssistantCitationSource
            messageId={row.message.id}
            sourceText={text}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <ChatMarkdown
              text={messageText}
              className="mh-prose"
              // Adding offsets only at completion replaces static list HTML and clears selections.
              speechOffsets={ctx.readAloudEnabled && !emptyResponse}
              noteLinks={noteLinks}
              renderInsights
              previewMarkdownFences
              cwd={ctx.markdownCwd}
              agentDirectories={() => {
                const { threadRef, markdownCwd } = ctx;
                const reply = row.projectedItem;
                if (!threadRef || !reply || !markdownCwd) return [];
                const items = readThreadTurnItems(threadRef);
                const visited = agentWorkingDirectories(items, reply, markdownCwd);
                return [
                  () => visited,
                  async () =>
                    agentDelegateWorktrees(
                      items,
                      reply,
                      [markdownCwd, ...visited],
                      await readEnvironmentThreadsWithFamily(
                        threadRef.environmentId,
                        reply.sourceThreadId,
                      ),
                    ),
                ];
              }}
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              streamingId={row.message.id}
              lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
              mediaSizes={row.message.mediaSizes}
            />
          </AssistantCitationSource>
        </div>
        {!row.showAssistantMeta &&
        !row.assistantMetaBelow &&
        row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {meta}
      </div>
    </>
  );
}

/** A phone Home Screen widget an agent saved; only the mobile app can place it. */
export function HomeWidgetTimelineRow() {
  return (
    <div className="mx-1 flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
      <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">
          <T>Home Screen widget</T>
        </p>
        <p className="text-muted-foreground text-xs">
          <T>
            Home Screen widgets aren't supported on this platform. The next version of the
            codeQomposer phone app can add this widget.
          </T>
        </p>
      </div>
    </div>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();

  return (
    <div className="min-w-0">
      <MessageAuthorHeading>
        {gt({ context: "author of a message in the conversation" })`Agent`}
      </MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        sourceText={row.text}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          className="mh-prose"
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      side="bottom"
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
  latest,
}: {
  latest: boolean;
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <>
      <KnowledgeSources runId={row.message.runId} />
      <div className="-mx-1.5">
        <AssistantMessageMeta
          className="mt-0.5"
          projectedItem={row.projectedItem}
          message={row.message}
          showCopyButton={row.showAssistantCopyButton}
          copyStreaming={row.assistantCopyStreaming}
          latest={latest}
          alwaysVisible
        />
      </div>
    </>
  );
}

function OpenConversationPreview() {
  const open = use(ConversationPreviewContext);
  if (!open) return null;
  return (
    <button type="button" data-open-preview="" onClick={open}>
      <MonitorIcon size={15} aria-hidden />
      <T>Open preview</T>
      <ArrowUpRightIcon size={13} aria-hidden />
    </button>
  );
}

function AssistantMessageMeta({
  className,
  latest,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  latest: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      data-reply-actions=""
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-(--motion-base)",
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      {latest &&
      !message.streaming &&
      projectedItem?.item.status === "completed" &&
      !ctx.turnItemSource ? (
        <OpenConversationPreview />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!copyStreaming && message.text?.trim() && (
        <ReadAloudButton
          id={`${ctx.routeThreadKey}:${message.id}`}
          text={message.text}
          environmentId={ctx.activeThreadEnvironmentId}
          windowsDrivePaths={ctx.windowsDrivePaths}
        />
      )}
      {!message.streaming && (
        <SharedTooltipTrigger
          side="bottom"
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = (ownerDocument: Document) => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      side="bottom"
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={(event) => reply(event.currentTarget.ownerDocument)}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="mh-message-mark" data-tone={status === "failed" ? "bad" : undefined}>
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div className="min-w-0">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          sourceText: row.proposedPlan.planMarkdown,
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane min-w-0">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}

/** Subscribes directly to the UI state store for expand/collapse state,
 *  so toggling re-renders only this component — not the entire list. */
export const AssistantChangedFilesSection = memo(function AssistantChangedFilesSection({
  turnSummary,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  if (!turnSummary) return null;
  const checkpointFiles = turnSummary.files;
  if (!turnHasChanges(turnSummary)) return null;

  return (
    <AssistantChangedFilesSectionInner
      turnSummary={turnSummary}
      checkpointFiles={checkpointFiles}
      routeThreadKey={routeThreadKey}
      resolvedTheme={resolvedTheme}
      onOpenTurnDiff={onOpenTurnDiff}
    />
  );
});

function AssistantChangedFilesSectionInner({
  turnSummary,
  checkpointFiles,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary;
  checkpointFiles: TurnDiffSummary["files"];
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const persistedExpanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnSummary.runId],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const allDirectoriesExpanded = persistedExpanded ?? false;
  const openKey = `${routeThreadKey}:${turnSummary.runId}`;
  const open = useUiStateStore((store) => store.openChangedFilesCards[openKey] ?? false);
  const setOpen = useUiStateStore((store) => store.setChangedFilesCardOpen);

  const thread = useQuietThreadShell(ctx.threadRef);
  const activeProject = useProject(
    thread && thread.projectId
      ? { environmentId: thread.environmentId, projectId: thread.projectId }
      : null,
  );
  const onFileContextMenu = useFileContextMenuHandler(ctx.activeThreadEnvironmentId);
  const repositoryRoot = useAtomValue(
    ctx.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { cwd: ctx.workspaceRoot },
        })
      : NO_VCS_STATUS,
    (status) => AsyncResult.getOrElse(status, () => null)?.workingTree.rootPath,
  );
  const repositories = turnSummary.repositories;
  const rootGroupName = activeProject?.title ?? gt`Project folder`;
  const groups: ReadonlyArray<ChangedFilesGroup> | undefined =
    repositories === undefined
      ? undefined
      : [
          ...(checkpointFiles.length === 0
            ? []
            : [
                {
                  key: ".",
                  name: rootGroupName,
                  files: checkpointFiles,
                  totals: checkpointFileTotals(turnSummary),
                  relativePath: "",
                },
              ]),
          ...repositories.map((repository) => ({
            key: repository.scopeId,
            name: repository.name,
            files: repository.files,
            totals: changedFileTotals(repository),
            relativePath: repository.relativePath,
            ...(repository.baselineMissing
              ? { note: gt`This turn's changes in this repository cannot be listed.` }
              : {}),
          })),
        ];
  const repositoryCwdByGroupKey = new Map(
    repositories?.map((repository) => [repository.scopeId as string, repository.cwd]),
  );

  return (
    <ChangedFilesCard
      runId={turnSummary.runId}
      files={checkpointFiles}
      totals={turnChanges(turnSummary).totals}
      groups={groups}
      open={open}
      allDirectoriesExpanded={allDirectoriesExpanded}
      resolvedTheme={resolvedTheme}
      onToggleOpen={() => setOpen(openKey, !open)}
      onToggleAllDirectories={() =>
        setExpanded(routeThreadKey, turnSummary.runId, !allDirectoriesExpanded)
      }
      onOpenTurnDiff={onOpenTurnDiff}
      onFileContextMenu={(filePath, event, group) => {
        const repositoryCwd = group && repositoryCwdByGroupKey.get(group.key);
        onFileContextMenu(
          repositoryCwd === undefined
            ? {
                environmentId: ctx.activeThreadEnvironmentId,
                filePath,
                workspaceRoot: ctx.workspaceRoot,
                repositoryRoot:
                  repositoryRoot ??
                  (thread?.worktreePath == null
                    ? activeProject?.repositoryIdentity?.rootPath
                    : undefined),
              }
            : {
                environmentId: ctx.activeThreadEnvironmentId,
                filePath,
                workspaceRoot: repositoryCwd,
              },
          event,
        );
      }}
    />
  );
}
