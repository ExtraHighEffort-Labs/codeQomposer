import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { useRouter } from "@tanstack/react-router";
import { useGT, plural, part, n } from "gt-react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Check,
  GitBranch,
  Inbox,
  MessagesSquare,
  Monitor,
  Paperclip,
  Pencil,
  Search,
  X,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { findStepFromShortcut, resolveShortcutCommand } from "../../keybindings";
import { hostRightPanel, rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import type { AttentionItem, AttentionKind } from "../../state/attention";
import {
  useChildThreadInputs,
  useHiddenThreadKeys,
  useQuietThreadShell,
} from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ThreadFindBar } from "../chat/ThreadFindBar";
import { inbox } from "./conversationNavigatorState";
import { InboxScene } from "./InboxArt";
import { InboxLinkedWork } from "./InboxContext";
import { InboxButton } from "./InboxControls";
import {
  conversationView,
  conversationViews,
  draftedAnswers,
  type ConversationView,
} from "./InboxConversation.logic";
import {
  ConversationStream,
  OptionThumb,
  RequestState,
  useEarlierTurns,
  useWaitingRequest,
  useWorkspaceRoot,
} from "./InboxConversation.messages";
import { createConversationReader } from "./InboxConversation.reader";
import { useInboxAgent } from "./InboxList";
import { optionLabel, questionText } from "./InboxQuestion.logic";
import "./InboxConversation.css";

interface InboxConversationProps {
  item: AttentionItem;
  reason: string;
  project: string;
  projectKey: string;
  machine: string;
  count: number;
  position: number;
  onBack: () => void;
  onOpenChat: () => void;
  /** A link opened this thread's side panel, which sits behind the Inbox. */
  onOpenLink?: () => void;
}

/** The child list keeps its rows through a child's next request, so this reads the thread itself. */
function useCurrentView(kind: AttentionKind, { thread, child }: ConversationView) {
  const current = useQuietThreadShell(scopeThreadRef(thread.environmentId, thread.id));
  return conversationView(kind, current ?? thread, child);
}

function Draft({ text, files, state }: { text: string; files: number; state: ReactNode }) {
  const gt = useGT();
  return (
    <div data-part="draft">
      <p>
        <Pencil size={14} aria-hidden />
        <strong>{gt`Draft`}</strong>
        <small>{state}</small>
      </p>
      {text && <p dir="auto">{text}</p>}
      {files > 0 && (
        <span data-part="file">
          <Paperclip size={14} aria-hidden />
          {gt`${plural(
            { count: files },
            {
              one: part`${n} file`,
              other: part`${n} files`,
            },
          )}`}
        </span>
      )}
    </div>
  );
}

/** The answer as it stands on the request's own page. Nothing can be changed or sent from here. */
function HeldAnswer({
  view,
  item,
  reason,
  project,
  projectKey,
  count,
  position,
  onBack,
}: Omit<InboxConversationProps, "machine" | "onOpenChat" | "onOpenLink"> & {
  view: ConversationView;
}) {
  const gt = useGT();
  const id = useId();
  const { thread, waiting } = view;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const { agent, entry } = useInboxAgent({ ...item, thread });
  const cwd = useWorkspaceRoot(thread);
  const { ask, approval, error, answers, at } = useWaitingRequest(view, item.kind);
  const open = ask?.questions[at] ?? ask?.questions[0];
  const given = ask ? draftedAnswers(ask.questions, answers, open?.id) : [];
  const written = given.some((one) => one.text || one.files > 0);
  const state = (idle: string) =>
    waiting?.id ? (
      <RequestState threadRef={ref} requestId={waiting.id}>
        {idle}
      </RequestState>
    ) : (
      idle
    );

  return (
    <section data-part="held" aria-labelledby={id}>
      <header className="fi-bar">
        <span className="fi-brand" aria-hidden>
          codeQomposer
        </span>
        <span className="fi-name">
          <Inbox size={16} aria-hidden />
          {gt`Inbox`}
        </span>
      </header>
      <div data-part="snapshot">
        <p data-part="who">
          {entry && (
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={agent}
              showBadge={false}
              iconClassName="size-4.5"
            />
          )}
          <strong>{agent}</strong>
          <span dir="auto">{thread.title}</span>
        </p>
        <h2 id={id} dir="auto">
          {open ? questionText(open).title : (approval?.title ?? reason)}
        </h2>
        {given.map(({ question, picks, text, files }) => (
          <div key={question.id} data-part="given">
            {question !== open && <p dir="auto">{questionText(question).title}</p>}
            {picks.map((option, index) => (
              <div key={option.value ?? option.label} data-part="pick">
                {index === 0 && question === open && option.preview?.trim() && (
                  <OptionThumb preview={option.preview} cwd={cwd} threadRef={ref} />
                )}
                <p>
                  <i>
                    <Check size={13} strokeWidth={3} aria-hidden />
                  </i>
                  <strong dir="auto">{optionLabel(option.label).text}</strong>
                </p>
              </div>
            ))}
            {(text || files > 0) && <Draft text={text} files={files} state={state(gt`Not sent`)} />}
          </div>
        ))}
        {ask && !written && (
          <small>{state(given.length > 0 ? gt`Not sent` : gt`No answer yet`)}</small>
        )}
        {approval?.reasons.map((why) => (
          <p key={why} data-part="reason" dir="auto">
            {why}
          </p>
        ))}
        {approval?.subject && (
          <code data-part="command" dir="auto">
            {approval.subject}
          </code>
        )}
        {approval?.note && <Draft text={approval.note} files={0} state={state(gt`Not sent`)} />}
        {error && (
          <p data-part="error" dir="auto">
            {error}
          </p>
        )}
      </div>
      <button type="button" className="fi-primary" aria-keyshortcuts="Escape" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden />
        {item.kind === "question" && !view.child
          ? gt`Back to your answer`
          : item.kind === "question" || item.kind === "approval"
            ? gt`Back to the request`
            : gt`Back`}
        <kbd aria-hidden>Esc</kbd>
      </button>
      <footer>
        <p>
          <strong>{gt`${{ count }} waiting`}</strong>
          <span>{gt`${{ position: position + 1 }} of ${{ count }}`}</span>
        </p>
        <div data-part="scene">
          <InboxScene projectKey={projectKey} kind="tile" />
          <span dir="auto">{project}</span>
        </div>
      </footer>
    </section>
  );
}

function Conversation({
  item,
  view,
  views,
  pick,
  findRequest,
  setFinding,
  reason,
  projectKey,
  machine,
  onBack,
  onOpenChat,
  onOpenLink,
}: Omit<Required<InboxConversationProps>, "project" | "count" | "position"> & {
  view: ConversationView;
  views: ReadonlyArray<ConversationView>;
  pick: (key: string) => void;
  findRequest: number;
  setFinding: (open: boolean) => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const router = useRouter();
  const { thread } = view;
  const { environmentId, id: threadId } = thread;
  const ref = scopeThreadRef(environmentId, threadId);
  const host = useEnvironmentIdentities().find((one) => one.environmentId === environmentId);
  const earlier = useEarlierTurns(ref);
  const [reader] = useState(createConversationReader);
  const search = useSyncExternalStore(reader.subscribe, reader.read);
  const finding = findRequest > 0 && !view.secret;
  const [expanded, setExpanded] = useState<ExpandedImagePreview | null>(null);

  const openedPanel = useEffectEvent(onOpenLink);
  const { environmentId: ownEnvironmentId, id: ownThreadId } = item.thread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links in messages open behind the Inbox, through the router and the side panel's store
  useEffect(() => {
    const shown = scopeThreadRef(environmentId, threadId);
    const own = scopeThreadRef(ownEnvironmentId, ownThreadId);
    const key = scopedThreadKey(own);
    // The chat that opens is the Inbox row's own, so a child's links use that chat's panel.
    const release =
      scopedThreadKey(shown) !== key && rightPanelHostRef(shown) === shown
        ? hostRightPanel(shown, own)
        : undefined;
    const stopPanel = useRightPanelStore.subscribe((state, before) => {
      if (state.userActionRevisionByThreadKey[key] !== before.userActionRevisionByThreadKey[key])
        openedPanel();
    });
    const stopRoute = router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
      if (pathChanged && inbox.isOpen) inbox.close();
    });
    return () => {
      stopRoute();
      stopPanel();
      release?.();
    };
  }, [environmentId, threadId, ownEnvironmentId, ownThreadId, router]);

  function stopFinding() {
    setFinding(false);
    reader.clear();
  }

  return (
    <div
      data-part="thread"
      onKeyDown={(event) => {
        if (
          !finding ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        const step = findStepFromShortcut(event.nativeEvent);
        if (step === null && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (step !== null) {
          reader.step(step);
          return;
        }
        stopFinding();
        reader.focus();
      }}
    >
      <header data-part="top">
        <span data-part="stamp">
          <InboxScene projectKey={projectKey} kind="tile" />
        </span>
        <div data-part="name">
          <h2 id={titleId} dir="auto">
            {thread.title}
          </h2>
          <p>
            <span>
              <Monitor size={14} aria-hidden />
              {host?.label ?? machine}
            </span>
            {thread.branch && (
              <span dir="auto">
                <GitBranch size={14} aria-hidden />
                {thread.branch}
              </span>
            )}
          </p>
        </div>
        {!view.secret && (
          <InboxButton
            icon={Search}
            size={15}
            label={gt`Find in chat`}
            aria-expanded={finding}
            onClick={() => (finding ? stopFinding() : setFinding(true))}
          >
            <span>{gt`Find`}</span>
          </InboxButton>
        )}
        <InboxButton
          icon={ArrowUpRight}
          size={15}
          label={gt`Open full chat`}
          data-opens=""
          onClick={onOpenChat}
        >
          <span>{gt`Open full chat`}</span>
        </InboxButton>
        <InboxButton icon={X} label={gt`Close`} onClick={onBack} />
      </header>
      {views.length > 1 && (
        <div data-part="views" role="group" aria-label={gt`Conversation`}>
          {views.map((one) => (
            <button
              key={one.key}
              type="button"
              aria-pressed={one.key === view.key}
              onClick={() => {
                stopFinding();
                pick(one.key);
              }}
            >
              {one.child ? <Bot size={15} aria-hidden /> : <MessagesSquare size={15} aria-hidden />}
              {one.child && (
                <small>{one.thread.lineage.sideChat ? gt`Side chat` : gt`Subagent`}</small>
              )}
              <span dir="auto">{one.thread.title}</span>
            </button>
          ))}
        </div>
      )}
      <div data-part="links">
        <InboxLinkedWork thread={thread} threadRef={ref} />
      </div>
      <div data-part="pages">
        {finding && (
          <div data-part="finder">
            <ThreadFindBar
              open
              query={search.query}
              matchCount={search.total}
              activeIndex={search.index}
              navigationId={search.moves}
              status={null}
              settled
              focusRequestId={findRequest}
              onRetry={earlier.load}
              onQueryChange={reader.search}
              stepRef={null}
              onStep={reader.step}
              onClose={() => {
                stopFinding();
                reader.focus();
              }}
            />
            {search.query.trim() && search.total === 0 && earlier.hasMoreHistory && (
              <button type="button" aria-disabled={earlier.loading} onClick={earlier.load}>
                {earlier.loading ? gt`Loading earlier turns…` : gt`Load earlier turns`}
              </button>
            )}
          </div>
        )}
        <ConversationStream
          key={view.key}
          labelledBy={titleId}
          view={view}
          item={item}
          reason={reason}
          reader={reader}
          attach={reader.attach}
          finding={finding}
          expand={setExpanded}
        />
      </div>
      {expanded && <ExpandedImageDialog preview={expanded} onClose={() => setExpanded(null)} />}
    </div>
  );
}

/** The conversation behind one Inbox request, beside the answer it waits for. */
export function InboxConversation(props: InboxConversationProps) {
  const { item, reason, projectKey, machine, onBack, onOpenChat, onOpenLink = onOpenChat } = props;
  const { environmentId, id } = item.thread;
  const hidden = useHiddenThreadKeys();
  const children = useChildThreadInputs(scopeThreadRef(environmentId, id)).filter(
    (child) => !hidden.has(threadKey({ environmentId: child.environmentId, threadId: child.id })),
  );
  const { views, asked } = conversationViews(item, children);
  const [picked, setPicked] = useState<string | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [findRequest, setFindRequest] = useState(0);
  function setFinding(open: boolean) {
    setFindRequest((value) => (open ? value + 1 : 0));
  }
  const held = useCurrentView(item.kind, asked);
  const view = useCurrentView(item.kind, views.find((one) => one.key === picked) ?? asked);
  return (
    <div
      data-fi-chat=""
      data-local-chat-find=""
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node) ||
          resolveShortcutCommand(event.nativeEvent, keybindings) !== "chat.find"
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!view.secret && !event.repeat) setFinding(true);
      }}
    >
      <HeldAnswer {...props} view={held} />
      <Conversation
        item={item}
        view={view}
        views={views}
        pick={setPicked}
        findRequest={findRequest}
        setFinding={setFinding}
        reason={reason}
        projectKey={projectKey}
        machine={machine}
        onBack={onBack}
        onOpenChat={onOpenChat}
        onOpenLink={onOpenLink}
      />
    </div>
  );
}
