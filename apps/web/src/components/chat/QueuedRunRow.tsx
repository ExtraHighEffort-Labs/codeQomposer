import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import {
  collectComposerModelMentions,
  composerModelMentionsToPlainText,
} from "@t3tools/client-runtime/composer-model-mentions";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { formatModelSelectionEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { QueuedThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import { messageSenderReference, threadReferenceRef } from "@t3tools/client-runtime/thread-origin";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import {
  isPlanProposalMessage,
  type EnvironmentId,
  type KnownComposerContextRecord,
  type ModelSelection,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { isSvgAttachment } from "@t3tools/shared/image";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, plural, part as gtPart } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  Clock3Icon,
  CornerUpRightIcon,
  EllipsisIcon,
  GripVerticalIcon,
  ImageIcon,
  LinkIcon,
  ListEndIcon,
  MessagesSquareIcon,
  PaperclipIcon,
  PencilIcon,
  PencilLineIcon,
  ReplyIcon,
  Trash2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  use,
  useId,
  useLayoutEffect,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import {
  previewAnnotationFromRecord,
  reviewCommentFromRecord,
  terminalContextDraftFromRecord,
} from "../../lib/composerContextRecords";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { serverEnvironment } from "../../state/server";
import { useThreadTitle } from "../../state/threadTitles";
import {
  isFileAttachment,
  isImageAttachment,
  type ChatAttachment,
  type ChatFileAttachment,
  type ChatImageAttachment,
} from "../../types";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
  ComposerContextRecordsContext,
  ComposerContextReferenceChip,
} from "../composerContextPresentation";
import { ContextChipPopover } from "../contextChipParts";
import { AttachmentImage } from "../media/AttachmentImage";
import { markdownProseDirection } from "~/textDirection";
import { Button, InlineButton } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AssistantCitationChip } from "./AssistantCitationChip";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { GuestMessageName } from "./guestMessageStyle";
import { ModelMentionChip, modelMentionKey, modelMentionKeysAtom } from "./ModelMentionChip";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  messageReferences,
  queuedMessagePreview,
  type DepartedQueuedEdit,
  type QueuedMessageOutcome,
} from "./queuedMessageEdit";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { useScheduledTaskTitle } from "./TimelineUserMessageRow";

function QueueTool({
  icon: Icon,
  label,
  text,
  hint,
  keys = null,
  primary = false,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  /** Shows beside the icon. Only the primary tool keeps it where the dock is narrow. */
  text?: string;
  hint?: string;
  keys?: readonly string[] | null;
  primary?: boolean;
  disabled: boolean;
  onClick: (() => void) | null;
}) {
  return (
    // The span keeps the tooltip, and its reason, on a disabled button.
    <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={hint ?? label}>
      <Button
        variant={primary ? "outline" : "ghost-muted"}
        size={text === undefined ? "icon-sm" : primary ? "default" : "sm"}
        aria-label={label}
        disabled={disabled || !onClick}
        onClick={onClick ?? undefined}
      >
        <Icon aria-hidden />
        {text === undefined ? null : <span data-queue={primary ? undefined : "word"}>{text}</span>}
        {keys === null ? null : (
          <span data-queue="word" aria-hidden>
            <span className="inline-flex pointer-coarse:hidden">
              <KbdGroup>
                {keys.map((key, index) => (
                  <Kbd key={index === keys.length - 1 ? "key" : key}>
                    {key === "Enter" ? "\u21b5" : key}
                  </Kbd>
                ))}
              </KbdGroup>
            </span>
          </span>
        )}
      </Button>
    </SharedTooltipTrigger>
  );
}

function QueueModel({
  environmentId,
  selection,
}: {
  environmentId: EnvironmentId;
  selection: ModelSelection;
}) {
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId), (providers) =>
    providers?.find((item) => item.instanceId === selection.instanceId),
  );
  const listed = provider?.models.find((model) => model.slug === selection.model);
  const modelName = listed ? getTriggerDisplayModelName(listed, provider?.driver) : selection.model;
  const effort = formatModelSelectionEffort(selection, provider?.models);
  return (
    <span className="lv-q-model">
      {provider ? (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={provider.displayName ?? selection.instanceId}
          showBadge={false}
          iconClassName="size-4"
        />
      ) : null}
      {[modelName, effort].filter(Boolean).join(" · ")}
    </span>
  );
}

/** The whole message. A cited reply is a chip that opens where it was said, and a model its name. */
function QueuedMessageText({
  body,
  environmentId,
}: {
  body: string;
  environmentId: EnvironmentId;
}) {
  const chips = [
    ...collectAssistantCitations(body).map(({ citation, start, end }) => ({
      start,
      end,
      node: <AssistantCitationChip key={start} citation={citation} />,
    })),
    ...collectComposerModelMentions(body).map(({ instanceId, model, source, start, end }) => ({
      start,
      end,
      node: (
        <ModelMentionChip
          key={start}
          environmentId={environmentId}
          instanceId={instanceId}
          model={model}
          source={source}
        />
      ),
    })),
  ].toSorted((left, right) => left.start - right.start);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, node } of chips) {
    if (start < cursor) continue;
    parts.push(body.slice(cursor, start), node);
    cursor = end;
  }
  parts.push(body.slice(cursor));
  const prose = parts.filter((part) => typeof part === "string").join(" ");
  return <p dir={markdownProseDirection(prose)}>{parts}</p>;
}

interface QueuedRunRowProps {
  id: string;
  index: number;
  count: number;
  queuedCount: number;
  environmentId: EnvironmentId;
  entry: QueuedThreadRun | null;
  selection: ModelSelection | undefined;
  /** The whole message, whose citations are still links. */
  body: string;
  preview: string;
  attachments: readonly ChatAttachment[];
  previewUrls: ReadonlyMap<string, string | null | undefined>;
  locked: boolean;
  editing: boolean;
  /** The edit is being saved, so it can no longer be cancelled. */
  savingEdit: boolean;
  timestampFormat: TimestampFormat;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  onCancelEdit: () => void;
  onEdit: (() => void) | null;
  editTitle: string;
  onRemove: (() => void) | null;
  onSend: (() => void) | null;
  steer: boolean;
  sendTitle: string;
  sendKeys: readonly string[] | null;
  onMove: ((to: number) => void) | null;
  moveTitle: string;
}

function useQueuedRunRow(props: QueuedRunRowProps) {
  const { entry, index, editing, locked, onMove, environmentId } = props;
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const movable = !!onMove && props.queuedCount > 1;
  const sortable = useSortable({
    id: props.id,
    disabled: { draggable: locked || !movable, droppable: !entry },
    transition: { duration: 220, easing: "cubic-bezier(.22,.7,.25,1)" },
  });
  const { node } = sortable;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal a keyboard move or the shortcut's edit inside the bounded queue
  useLayoutEffect(() => {
    const row = node.current?.parentElement?.children.item(index);
    if (row && (editing || row.contains(document.activeElement))) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [editing, index, node]);
  const message = entry?.message;
  const presentation = message ? resolveUserMessagePresentation(message) : null;
  const attribution = presentation?.attribution;
  const scheduledTaskId = presentation?.scheduledTaskId;
  const sender = attribution === "agent" && message ? messageSenderReference(message) : null;
  const senderRef = sender === null ? null : threadReferenceRef(sender, environmentId);
  const taskTitle = useScheduledTaskTitle(environmentId, scheduledTaskId);
  const senderTitle = useThreadTitle(senderRef, environmentId) || sender?.title?.trim();
  const modelKeys = useAtomValue(modelMentionKeysAtom(environmentId));
  const preview = composerModelMentionsToPlainText(props.preview, (_source, mention) =>
    modelKeys.has(modelMentionKey(mention.instanceId, mention.model)) ? mention.model : undefined,
  );
  const summary =
    attribution === "automation"
      ? taskTitle || preview.split(/\r?\n/, 1)[0]
      : attribution === "agent"
        ? preview.split(/\r?\n/, 1)[0]
        : preview;
  const moveBy = (delta: number) => {
    if (locked || !movable) return;
    node.current
      ?.querySelector<HTMLButtonElement>("[data-queue-handle]")
      ?.focus({ preventScroll: true });
    onMove(index + delta);
  };
  const thumbnails = props.attachments
    .filter(isImageAttachment)
    .map<ChatImageAttachment>((attachment) => {
      const previewUrl = props.previewUrls.get(attachment.id);
      return { ...attachment, type: "image", ...(previewUrl ? { previewUrl } : {}) };
    });
  return {
    expanded,
    setExpanded,
    detailId,
    movable,
    sortable,
    moveBy,
    message,
    presentation,
    attribution,
    scheduledTaskId,
    senderRef,
    senderTitle,
    summary,
    thumbnails,
  };
}

type QueuedRunRowState = ReturnType<typeof useQueuedRunRow>;

function QueueHandle({
  row,
  index,
  title,
  className,
}: {
  row: QueuedRunRowState;
  index: number;
  title: string;
  className?: string;
}) {
  const gt = useGT();
  const { attributes, listeners, setActivatorNodeRef } = row.sortable;
  return (
    <SharedTooltipTrigger
      label={title}
      render={
        <button
          type="button"
          className={className}
          data-queue-handle
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={gt`Move queued message ${{ position: index + 1 }}`}
          aria-keyshortcuts="ArrowUp ArrowDown"
          disabled={!row.movable}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            event.stopPropagation();
            row.moveBy(event.key === "ArrowUp" ? -1 : 1);
          }}
        />
      }
    >
      <GripVerticalIcon size={16} aria-hidden />
    </SharedTooltipTrigger>
  );
}

/** Who queued the message, when it was not the user. */
function QueueSource({
  row,
  onOpenThread,
}: {
  row: QueuedRunRowState;
  /** Opens the sender's thread from its name. Left out inside a button, which cannot hold another. */
  onOpenThread?: QueuedRunRowProps["onOpenThread"];
}) {
  const gt = useGT();
  const { senderRef } = row;
  switch (row.attribution) {
    case "automation":
      return (
        <small>
          <CalendarClockIcon size={14} aria-hidden />
          <T>Automation</T>
        </small>
      );
    case "agent": {
      const name =
        row.senderTitle || gt({ context: "fallback name of the agent that sent a message" })`Agent`;
      return (
        <small>
          <MessagesSquareIcon size={14} aria-hidden />
          {senderRef && onOpenThread ? (
            <InlineButton
              tone="muted"
              onClick={() => onOpenThread(senderRef.threadId, senderRef.environmentId)}
            >
              {name}
            </InlineButton>
          ) : (
            <span>{name}</span>
          )}
        </small>
      );
    }
    case "role":
      return (
        <small>
          <MessagesSquareIcon size={14} aria-hidden />
          <span dir="auto">
            {gt`From @${{ role: row.presentation?.roleHandoff?.sourceName ?? "" }}`}
          </span>
        </small>
      );
    case "t3code":
      return (
        <small>
          <T>Sent by codeQomposer</T>
        </small>
      );
    default:
      return null;
  }
}

/** The model a queued message will run on, when it was queued, and where it came from. */
function QueueInfo({ row, ...props }: QueuedRunRowProps & { row: QueuedRunRowState }) {
  const { environmentId } = props;
  const { message, senderRef, scheduledTaskId } = row;
  return (
    <>
      {props.selection ? (
        <QueueModel environmentId={environmentId} selection={props.selection} />
      ) : null}
      {message ? (
        <TimelineRowTimestamp
          createdAt={DateTime.formatIso(message.createdAt)}
          timestampFormat={props.timestampFormat}
          alwaysVisible
        />
      ) : null}
      {senderRef ? (
        <InlineButton
          tone="muted"
          onClick={() => props.onOpenThread(senderRef.threadId, senderRef.environmentId)}
        >
          <T>Open thread</T>
        </InlineButton>
      ) : null}
      {scheduledTaskId ? (
        <InlineButton
          tone="muted"
          render={
            <Link
              to="/settings/scheduled-tasks"
              search={{ environmentId, taskId: scheduledTaskId }}
            />
          }
        >
          <T>Open automation</T>
        </InlineButton>
      ) : null}
    </>
  );
}

export function QueuedRunRow(props: QueuedRunRowProps & { readonly sideChat: boolean }) {
  const gt = useGT();
  const { entry, index, editing, locked, onSend } = props;
  const row = useQueuedRunRow(props);
  const { expanded, setExpanded, detailId, moveBy, presentation, summary, thumbnails } = row;
  const { transform, transition, isDragging, setNodeRef } = row.sortable;
  return (
    <li
      ref={setNodeRef}
      className="lv-q-item"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-drag={isDragging || undefined}
      data-edit={editing || undefined}
      aria-label={gt`Queued message ${{ position: index + 1 }} of ${{ total: props.count }}, not sent`}
      aria-posinset={index + 1}
      aria-setsize={props.count}
      aria-current={editing || undefined}
    >
      <div className="lv-q-row">
        {editing ? (
          <PencilIcon aria-hidden size={15} />
        ) : (
          <QueueHandle row={row} index={index} title={props.moveTitle} className="lv-q-handle" />
        )}
        <span className="lv-q-num" aria-hidden>
          {index + 1}
        </span>
        {editing ? (
          <>
            <span className="lv-q-edit">
              <T>Editing in the composer</T>
            </span>
            <Button
              size="compact"
              variant="ghost"
              aria-label={gt`Cancel editing queued message`}
              disabled={props.savingEdit}
              onClick={props.onCancelEdit}
            >
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <>
            {presentation?.guestName === undefined ? null : (
              <GuestMessageName name={presentation.guestName} />
            )}
            <button
              className="lv-q-title"
              type="button"
              aria-expanded={expanded}
              aria-controls={expanded ? detailId : undefined}
              onClick={() => setExpanded((value) => !value)}
            >
              <QueueSource row={row} />
              <span>{summary || gt`Review attachment`}</span>
              {props.attachments.length > 0 ? (
                <small>
                  <PaperclipIcon size={13} aria-hidden />
                  {props.attachments.length}
                </small>
              ) : null}
              {isPlanProposalMessage(entry?.run.userMessageId) ? (
                <small>
                  <T>Plan</T>
                </small>
              ) : null}
            </button>
            {!entry ? (
              <small className="lv-q-saving">
                <Clock3Icon size={13} aria-hidden />
                <T>Saving</T>
              </small>
            ) : (
              <>
                {onSend ? (
                  <QueueTool
                    icon={ArrowUpRightIcon}
                    label={gt`Send now`}
                    hint={props.sendTitle}
                    disabled={locked}
                    onClick={onSend}
                  />
                ) : null}
                <QueueTool
                  icon={PencilIcon}
                  label={gt`Edit queued message`}
                  hint={props.editTitle}
                  disabled={locked}
                  onClick={props.onEdit}
                />
                <QueueTool
                  icon={XIcon}
                  label={gt`Remove queued message`}
                  hint={gt`Remove from queue`}
                  disabled={locked}
                  onClick={props.onRemove}
                />
              </>
            )}
          </>
        )}
      </div>
      {expanded && !editing ? (
        <div className="lv-q-extra" id={detailId}>
          {props.body ? (
            <QueuedMessageText body={props.body} environmentId={props.environmentId} />
          ) : null}
          {props.attachments.length > 0 ? (
            <div className="lv-q-files">
              {thumbnails.map((thumbnail) => (
                <button
                  key={thumbnail.id}
                  type="button"
                  aria-label={gt`Preview ${{ name: thumbnail.name }}`}
                  disabled={!thumbnail.previewUrl}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const preview = buildExpandedImagePreview(thumbnails, thumbnail.id);
                    if (preview) props.onImageExpand(preview);
                  }}
                >
                  {thumbnail.previewUrl ? (
                    <img src={thumbnail.previewUrl} alt={thumbnail.name} />
                  ) : (
                    <PaperclipIcon size={13} aria-hidden />
                  )}
                  <span>{thumbnail.name}</span>
                </button>
              ))}
              {props.attachments
                .filter((attachment) => !isImageAttachment(attachment))
                .map((file) => (
                  <span key={file.id}>
                    <PaperclipIcon size={13} aria-hidden />
                    <span>{file.name}</span>
                  </span>
                ))}
            </div>
          ) : null}
          {entry ? (
            <div className="lv-q-tools">
              <div className="lv-q-info">
                <QueueInfo row={row} {...props} />
              </div>
              <div className="lv-q-actions">
                <QueueTool
                  icon={ArrowUpIcon}
                  label={gt`Move earlier`}
                  disabled={locked || index === 0}
                  onClick={() => moveBy(-1)}
                />
                <QueueTool
                  icon={ArrowDownIcon}
                  label={gt`Move later`}
                  disabled={locked || index === props.queuedCount - 1}
                  onClick={() => moveBy(1)}
                />
                {onSend && !(props.sideChat && props.steer) ? (
                  <Button size="compact" variant="outline" onClick={onSend} disabled={locked}>
                    <ArrowUpRightIcon aria-hidden />
                    {props.steer ? gt`Steer now` : gt`Send now`}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

interface QueueFileActions {
  previewUrls: ReadonlyMap<string, string | null | undefined>;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  /** Null while the message is still being saved, when the server has no file to open. */
  onFileOpen: ((file: ChatFileAttachment) => void) | null;
}

function QueueFile({
  attachment,
  siblings,
  art = false,
  ...actions
}: QueueFileActions & {
  attachment: ChatAttachment;
  /** Every attachment of the message, so an image opens in its gallery. */
  siblings: ReadonlyArray<ChatAttachment>;
  /** Draws the picture instead of the name. */
  art?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const withUrl = (image: ChatAttachment) =>
    actions.previewUrls.get(image.id) ??
    ("previewUrl" in image ? image.previewUrl : undefined) ??
    undefined;
  const url = withUrl(attachment);
  const { onFileOpen } = actions;
  const open = isImageAttachment(attachment)
    ? url === undefined
      ? null
      : () => {
          const gallery = siblings.filter(isImageAttachment).map<ChatImageAttachment>((image) => {
            const previewUrl = withUrl(image);
            return { ...image, type: "image", ...(previewUrl ? { previewUrl } : {}) };
          });
          const preview = buildExpandedImagePreview(gallery, attachment.id);
          if (preview) actions.onImageExpand(preview);
        }
    : isFileAttachment(attachment) && onFileOpen
      ? () => onFileOpen(attachment)
      : null;
  if (art) {
    // The name beside it opens the same preview, so the picture is only a larger pointer target.
    return (
      <button
        type="button"
        data-queue="art"
        tabIndex={-1}
        aria-hidden
        disabled={open === null}
        onPointerDown={(event) => event.preventDefault()}
        onClick={open ?? undefined}
      >
        {url === undefined ? (
          <ImageIcon size={16} />
        ) : (
          <AttachmentImage
            name={attachment.name}
            mimeType={attachment.mimeType}
            src={url}
            alt=""
            decoding="async"
            draggable={false}
          />
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      data-queue="file"
      aria-label={gt`Preview ${{ name: attachment.name }}`}
      disabled={open === null}
      onPointerDown={(event) => event.preventDefault()}
      onClick={open ?? undefined}
    >
      <span>{attachment.name}</span>
      <span>{formatAttachmentSize(attachment.sizeBytes, messages, locale)}</span>
      {open === null ? null : <ArrowUpRightIcon size={13} aria-hidden />}
    </button>
  );
}

const hasArt = (attachment: ChatAttachment) =>
  isImageAttachment(attachment) || (attachment.type === "file" && isSvgAttachment(attachment));

function QueueFiles({
  attachments,
  siblings,
  ...actions
}: QueueFileActions & {
  attachments: ReadonlyArray<ChatAttachment>;
  siblings: ReadonlyArray<ChatAttachment>;
}) {
  if (attachments.length === 0) return null;
  return (
    <ul data-queue="files">
      {attachments.map((attachment) => (
        <li key={attachment.id}>
          {hasArt(attachment) ? (
            <QueueFile art attachment={attachment} siblings={siblings} {...actions} />
          ) : null}
          <QueueFile attachment={attachment} siblings={siblings} {...actions} />
        </li>
      ))}
    </ul>
  );
}

/** The text of a reference the composer has no chip for. */
function referenceDetails(record: KnownComposerContextRecord): string {
  switch (record.kind) {
    case "response":
      return record.citation.text;
    case "element":
      return [record.pageTitle ?? record.pageUrl, record.selector, record.htmlPreview]
        .filter(Boolean)
        .join("\n");
    case "mention":
      return record.path;
    default:
      return record.label;
  }
}

/** What the message refers to besides its files, opening as it did in the composer. */
function QueueReferences({
  threadRef,
  records,
}: {
  threadRef: ScopedThreadRef;
  records: ReadonlyArray<KnownComposerContextRecord>;
}) {
  const openPrLink = useOpenPrLink(threadRef);
  const openPullRequest = (event: MouseEvent<HTMLElement>, url: string) => {
    openPrLink(event, url);
  };
  const actions = use(ComposerContextActionsContext);
  const chips = composerContextRecordsFromDraft({
    terminalContexts: records.flatMap((record) =>
      record.kind === "terminal"
        ? [terminalContextDraftFromRecord(record, threadRef.threadId)]
        : [],
    ),
    reviewComments: records.flatMap((record) =>
      record.kind === "review-comment" ? [reviewCommentFromRecord(record)] : [],
    ),
    previewAnnotations: records.flatMap((record) =>
      record.kind === "preview-annotation" ? [previewAnnotationFromRecord(record)] : [],
    ),
    threadContexts: records.filter((record) => record.kind === "thread"),
    environmentContexts: records.filter((record) => record.kind === "environment"),
  });
  return (
    <ComposerContextActionsContext
      value={{ ...actions, environmentId: threadRef.environmentId, openPullRequest }}
    >
      <ComposerContextRecordsContext value={chips}>
        <ul data-queue="references">
          {records.map((record) => (
            <li key={record.contextId}>
              {chips.has(record.contextId) ? (
                <ComposerContextReferenceChip
                  kind={record.kind}
                  contextId={record.contextId}
                  label={record.label}
                />
              ) : (
                <ContextChipPopover
                  kind="neutral"
                  icon={record.kind === "response" ? <ReplyIcon /> : <LinkIcon />}
                  label={record.label}
                  accessibleLabel={record.label}
                >
                  <p className="max-h-64 overflow-auto whitespace-pre-wrap text-sm wrap-anywhere">
                    {referenceDetails(record)}
                  </p>
                </ContextChipPopover>
              )}
            </li>
          ))}
        </ul>
      </ComposerContextRecordsContext>
    </ComposerContextActionsContext>
  );
}

/** A count whose icon says what it counts, with the words for a screen reader. */
function QueueCount({
  icon: Icon,
  count,
  label,
}: {
  icon: LucideIcon;
  count: number;
  label: string;
}) {
  return count === 0 ? null : (
    <small>
      <Icon size={13} aria-hidden />
      <span aria-hidden>{count}</span>
      <span className="sr-only">{label}</span>
    </small>
  );
}

export interface QueueFailure {
  readonly title: string;
  readonly reason: string;
}

export function QueueFailureLine({ failure }: { failure: QueueFailure | null }) {
  return failure === null ? null : (
    <p role="alert" data-queue="failure">
      <strong>{failure.title}</strong> {failure.reason}
    </p>
  );
}

/**
 * A queued message inside the composer dock. The next one out shows its picture and its actions;
 * the rest stay one line each, with the less common actions in a menu.
 */
export function DockedQueuedRunRow({
  threadRef,
  failure,
  onFileOpen,
  ...props
}: QueuedRunRowProps & {
  threadRef: ScopedThreadRef;
  /** The last action on this message, when it did not go through. */
  failure: QueueFailure | null;
  onFileOpen: (file: ChatFileAttachment) => void;
}) {
  const gt = useGT();
  const { entry, index, editing, locked, onSend, attachments } = props;
  const row = useQueuedRunRow(props);
  const { expanded, detailId, moveBy, presentation, summary } = row;
  const { transform, transition, isDragging, setNodeRef } = row.sortable;
  // The menu first takes focus back to the picked item, and a message that moves up front loses
  // the menu's button. Moving after that leaves focus on the handle.
  const moveFromMenu = (delta: number) => queueMicrotask(() => moveBy(delta));
  const lead = index === 0;
  const references = entry ? messageReferences(entry) : [];
  const referenceCount = gt`${plural(
    { count: references.length },
    {
      one: gtPart`${{ count: references.length }} reference`,
      other: gtPart`${{ count: references.length }} references`,
    },
  )}`;
  const fileActions = {
    previewUrls: props.previewUrls,
    onImageExpand: props.onImageExpand,
    onFileOpen: entry ? onFileOpen : null,
  };
  const first = lead ? attachments[0] : undefined;
  const others = first ? attachments.slice(1) : attachments;
  const more = [
    others.length > 0 ? gt`+${{ count: others.length }} more` : null,
    references.length > 0 ? referenceCount : null,
  ].filter((part) => part !== null);
  const disclosure = {
    "aria-expanded": expanded,
    "aria-controls": expanded && !editing ? detailId : undefined,
    // Keeps the caret, and a phone's keyboard, in the composer.
    onPointerDown: (event: PointerEvent) => event.preventDefault(),
    onClick: () => row.setExpanded((value) => !value),
  };
  const source = (
    <>
      {presentation?.guestName === undefined ? null : (
        <GuestMessageName name={presentation.guestName} />
      )}
      <QueueSource row={row} {...(lead ? { onOpenThread: props.onOpenThread } : {})} />
      {isPlanProposalMessage(entry?.run.userMessageId) ? (
        <small>
          <T>Plan</T>
        </small>
      ) : null}
    </>
  );
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-queue="row"
      data-lead={lead || undefined}
      data-drag={isDragging || undefined}
      data-edit={editing || undefined}
      aria-label={gt`Queued message ${{ position: index + 1 }} of ${{ total: props.count }}, not sent`}
      aria-posinset={index + 1}
      aria-setsize={props.count}
      aria-current={editing || undefined}
    >
      <div data-queue="line">
        {editing ? (
          <span data-queue="grip">
            <PencilLineIcon size={14} aria-hidden />
          </span>
        ) : (
          <QueueHandle row={row} index={index} title={props.moveTitle} />
        )}
        {first && hasArt(first) ? (
          <QueueFile art attachment={first} siblings={attachments} {...fileActions} />
        ) : null}
        <div data-queue="copy">
          <button type="button" data-queue="text" {...disclosure}>
            {lead || editing ? null : source}
            <span>{summary || gt`Review attachment`}</span>
            {lead || editing ? null : (
              <>
                <QueueCount
                  icon={PaperclipIcon}
                  count={attachments.length}
                  label={gt`${plural(
                    { count: attachments.length },
                    {
                      one: gtPart`${{ count: attachments.length }} attachment`,
                      other: gtPart`${{ count: attachments.length }} attachments`,
                    },
                  )}`}
                />
                <QueueCount icon={LinkIcon} count={references.length} label={referenceCount} />
              </>
            )}
          </button>
          {editing ? (
            <div data-queue="meta">
              <T>Editing in the composer</T>
            </div>
          ) : lead ? (
            <div data-queue="meta">
              {source}
              {first ? (
                <QueueFile attachment={first} siblings={attachments} {...fileActions} />
              ) : null}
              {more.length > 0 ? (
                <button type="button" data-queue="more" {...disclosure}>
                  {more.join(" · ")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div data-queue="actions">
          {editing ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={gt`Cancel editing queued message`}
              disabled={props.savingEdit}
              onClick={props.onCancelEdit}
            >
              <T>Cancel</T>
            </Button>
          ) : !entry ? (
            <small>
              <Clock3Icon size={13} aria-hidden />
              <T>Saving</T>
            </small>
          ) : lead ? (
            <>
              <QueueTool
                icon={PencilLineIcon}
                label={gt`Edit queued message`}
                text={gt`Edit`}
                hint={props.editTitle}
                disabled={locked}
                onClick={props.onEdit}
              />
              <QueueTool
                icon={Trash2Icon}
                label={gt`Remove queued message`}
                text={gt`Remove`}
                hint={gt`Remove from queue`}
                disabled={locked}
                onClick={props.onRemove}
              />
              {onSend ? (
                <QueueTool
                  primary
                  icon={CornerUpRightIcon}
                  label={gt`Send now`}
                  text={gt`Send now`}
                  hint={props.sendTitle}
                  keys={props.sendKeys}
                  disabled={locked}
                  onClick={onSend}
                />
              ) : null}
            </>
          ) : (
            <>
              <QueueTool
                icon={PencilLineIcon}
                label={gt`Edit queued message`}
                hint={props.editTitle}
                disabled={locked}
                onClick={props.onEdit}
              />
              <Menu>
                <MenuTrigger
                  disabled={locked}
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label={gt`More actions for queued message ${{ position: index + 1 }}`}
                    />
                  }
                >
                  <EllipsisIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="end">
                  {onSend ? (
                    <MenuItem onClick={onSend}>
                      <CornerUpRightIcon aria-hidden />
                      <T>Send now</T>
                    </MenuItem>
                  ) : null}
                  <MenuItem onClick={() => moveFromMenu(-1)}>
                    <ArrowUpIcon aria-hidden />
                    <T>Move earlier</T>
                  </MenuItem>
                  <MenuItem
                    disabled={index === props.queuedCount - 1}
                    onClick={() => moveFromMenu(1)}
                  >
                    <ArrowDownIcon aria-hidden />
                    <T>Move later</T>
                  </MenuItem>
                  <MenuItem variant="destructive" onClick={props.onRemove ?? undefined}>
                    <Trash2Icon aria-hidden />
                    <T>Remove</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </>
          )}
        </div>
      </div>
      <QueueFailureLine failure={failure} />
      {expanded && !editing ? (
        <div data-queue="details" id={detailId}>
          {summary === props.body ? null : (
            <QueuedMessageText body={props.body} environmentId={props.environmentId} />
          )}
          <QueueFiles attachments={others} siblings={attachments} {...fileActions} />
          {references.length > 0 ? (
            <QueueReferences threadRef={threadRef} records={references} />
          ) : null}
          {entry ? (
            <div data-queue="meta">
              <QueueInfo row={row} {...props} />
              {lead && row.movable ? (
                <QueueTool
                  icon={ArrowDownIcon}
                  label={gt`Move later`}
                  disabled={locked}
                  onClick={() => moveBy(1)}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function departureTitle(outcome: QueuedMessageOutcome, gt: ReturnType<typeof useGT>): string {
  switch (outcome) {
    case "turn":
      return gt`Sent while you were editing`;
    case "steer":
      return gt`Sent into the reply while you were editing`;
    case "unconfirmed":
      return gt`Sent, but the agent may not have read it`;
    case "failed":
      return gt`Not sent. Its turn could not start.`;
    case "removed":
      return gt`Removed from the queue. Not sent.`;
    case "queued":
      return gt`Back in the queue`;
    case "unknown":
      return gt`No longer in the queue`;
  }
}

const DEPARTURE_ICONS = {
  turn: CheckIcon,
  steer: CornerUpRightIcon,
  unconfirmed: CircleHelpIcon,
  failed: CircleAlertIcon,
  removed: Trash2Icon,
  queued: ListEndIcon,
  unknown: CircleHelpIcon,
} satisfies Record<QueuedMessageOutcome, LucideIcon>;

/** What went out when a message left the queue mid-edit, and the changes that were not in it. */
export function DepartedEditNotice({
  edit,
  restoreBlocked,
  onRestore,
  onDismiss,
  ...fileActions
}: QueueFileActions & {
  edit: DepartedQueuedEdit;
  /** The composer is showing something else, so the changes cannot go in it yet. */
  restoreBlocked: boolean;
  onRestore: () => void;
  onDismiss: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);
  const [unsentExpanded, setUnsentExpanded] = useState(false);
  const { outcome, unsent, removedAttachments } = edit;
  const Icon = DEPARTURE_ICONS[outcome];
  const text = queuedMessagePreview(edit.text);
  const held = unsent === "composer" ? null : unsent;
  const heldText = held === null ? "" : queuedMessagePreview(held.text);
  return (
    <div role="group" aria-labelledby={titleId} data-queue="departed" data-outcome={outcome}>
      <div data-queue="line">
        <span data-queue="grip">
          <Icon size={15} aria-hidden />
        </span>
        <div data-queue="copy">
          <strong id={titleId}>{departureTitle(outcome, gt)}</strong>
          {text ? (
            <button
              type="button"
              data-queue="text"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              <span>{text}</span>
            </button>
          ) : null}
          <QueueFiles attachments={edit.attachments} siblings={edit.attachments} {...fileActions} />
          {removedAttachments.length > 0 ? (
            <p>
              {gt`Your edit had removed ${{ names: removedAttachments.map(({ name }) => name).join(", ") }}.`}
            </p>
          ) : null}
          {unsent === "composer" ? (
            <p>
              <T>Your unsent changes are in the composer.</T>
            </p>
          ) : null}
        </div>
        {held === null ? (
          <div data-queue="actions">
            <QueueTool icon={XIcon} label={gt`Dismiss`} disabled={false} onClick={onDismiss} />
          </div>
        ) : null}
      </div>
      {held === null ? null : (
        <div data-queue="unsent">
          <strong>
            <T>Your unsent changes</T>
          </strong>
          {heldText ? (
            <button
              type="button"
              data-queue="text"
              aria-expanded={unsentExpanded}
              onClick={() => setUnsentExpanded((value) => !value)}
            >
              <span>{heldText}</span>
            </button>
          ) : null}
          {held.attachmentNames.length > 0 ? <p>{held.attachmentNames.join(", ")}</p> : null}
          <div data-queue="actions">
            <Button size="sm" variant="outline" disabled={restoreBlocked} onClick={onRestore}>
              <T>Add to composer</T>
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={onDismiss}>
              <T>Discard</T>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
