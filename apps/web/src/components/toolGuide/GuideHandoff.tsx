/* oxlint-disable shadcn/no-unknown-classes -- The handoff uses the scoped ax and ap selectors from ToolGuide.css. */
import { useGT } from "gt-react";
import {
  ArrowUpRight,
  ChevronRight,
  CircleCheck,
  KeyRound,
  Lock,
  MessageSquareText,
  MessagesSquare,
  Paperclip,
  PencilLine,
  Plus,
  RotateCcw,
  Save,
  ScrollText,
  Send,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { ClaudeAI, OpenAI } from "../Icons";
import { GuideToolIcon } from "./GuideArt";
import { GuideThumb } from "./GuideArtifacts";
import { savedName } from "./GuideArtifacts.logic";
import {
  useToolGuide,
  type GuideActivity,
  type GuideArtifact,
  type GuideDraft,
  type GuideRecipient,
} from "./guide";
import {
  applyExcerptActivitySelection,
  extractExcerpt,
  formatDraftClock,
  formatRecipientOptionLabel,
  groupArtifacts,
  listExcerptActivities,
  partitionDrafts,
  resolveHandoffPackage,
  resolveSendBlocker,
} from "./GuideHandoff.logic";
import "./GuideHandoff.css";

function AgentMark(props: { name: string; size?: number }) {
  const size = props.size ?? 15;
  const lower = props.name.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) {
    return <ClaudeAI className="ax-mk ap-mk" width={size} height={size} aria-hidden="true" />;
  }
  if (lower.includes("codex") || lower.includes("openai") || lower.includes("gpt")) {
    return <OpenAI className="ax-mk ap-mk" width={size} height={size} aria-hidden="true" />;
  }
  return <MessageSquareText size={size} className="ax-mk ap-mk" aria-hidden="true" />;
}

function WaveRule() {
  return (
    <svg className="ax-wave" width="84" height="8" viewBox="0 0 84 8" aria-hidden="true">
      <path
        d="M0 3q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0"
        fill="none"
        stroke="var(--ap-teal, #0d615c)"
        strokeWidth="0.7"
        strokeOpacity="0.7"
        strokeLinecap="round"
      />
      <path
        d="M3 6.2q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0"
        fill="none"
        stroke="var(--ap-teal, #0d615c)"
        strokeWidth="0.5"
        strokeOpacity="0.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Gulls() {
  return (
    <svg width="38" height="16" viewBox="0 0 38 16" aria-hidden="true">
      <path
        d="M2 9q4-5 7-1q3-4 7 1"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeOpacity="0.75"
        strokeLinecap="round"
      />
      <path
        d="M21 5q3-3.6 5.4-.7q2.4-2.9 5.4.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.8"
        strokeOpacity="0.55"
        strokeLinecap="round"
      />
      <path
        d="M27 13q2-2.3 3.6-.4q1.6-1.9 3.6.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.7"
        strokeOpacity="0.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function RouteArrow() {
  return (
    <svg className="ap-route" width="120" height="34" viewBox="0 0 120 34" aria-hidden="true">
      <path
        d="M6 17h6M18 17h6M30 17h6M42 17h6M54 17h6M66 17h6M78 17h6M90 17h6M102 17h6"
        fill="none"
        stroke="var(--ap-teal, #0d615c)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M108 11l8 6-8 6"
        fill="none"
        stroke="var(--ap-teal, #0d615c)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M30 8q4-4 8 0q4-4 8 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.8"
        strokeOpacity="0.6"
        strokeLinecap="round"
      />
      <path
        d="M4 29q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0q2.5-.8 5 0t5 0"
        fill="none"
        stroke="var(--ap-teal, #0d615c)"
        strokeWidth="0.6"
        strokeOpacity="0.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function artifactKindLabel(kind: GuideArtifact["kind"], gt: ReturnType<typeof useGT>): string {
  if (kind === "preview") return gt`HTML preview`;
  if (kind === "image") return gt`Image`;
  return gt`Note`;
}

function excerptLabel(activity: GuideActivity | null, gt: ReturnType<typeof useGT>): string {
  if (!activity) return gt`Tool result excerpt`;
  if (activity.tool) return gt`${{ name: activity.tool }} excerpt`;
  return gt`${{ name: activity.title }} excerpt`;
}

function attachmentCountLabel(count: number, gt: ReturnType<typeof useGT>): string {
  return count === 1 ? gt`1 attachment` : gt`${{ count }} attachments`;
}

function EnvelopeCard(props: {
  item: GuideDraft;
  selected: boolean;
  isDirty: boolean;
  recipients: readonly GuideRecipient[];
  artifacts: readonly GuideArtifact[];
  activities: readonly GuideActivity[];
  machine: string;
  onSelect: () => void;
  onOpenDestination?: (() => void) | undefined;
}) {
  const gt = useGT();
  const recipient = props.recipients.find((entry) => entry.id === props.item.recipientId) ?? null;
  const recipientName = recipient ? recipient.name : gt`Unavailable account`;
  const pkg = resolveHandoffPackage(props.item, props.artifacts, props.activities);
  const sent = props.item.sentThreadId !== null;
  const clock = formatDraftClock(props.item.at);
  const trimmedInstruction = props.item.instruction.trim();
  const statusText = sent ? gt`Sent` : props.isDirty ? gt`Unsaved` : gt`Not sent`;

  return (
    <div className={props.selected ? "ax-env ax-sel" : "ax-env"}>
      <button
        type="button"
        className="ax-env-trigger"
        aria-pressed={props.selected}
        onClick={props.onSelect}
      >
        <span className="ax-envtop">
          <span className="ax-label">{gt`To`}</span>
          <AgentMark name={recipientName} size={15} />
          <b>{recipientName}</b>
          <span className="ax-muted">
            {sent ? props.machine : gt`New chat · ${{ machine: props.machine }}`}
          </span>
          <span className="ax-grow" />
          <span className={sent ? "ax-sent-badge" : "ax-draft"}>
            {sent ? (
              <CircleCheck size={12} aria-hidden="true" />
            ) : (
              <PencilLine size={12} aria-hidden="true" />
            )}
            {statusText}
          </span>
        </span>

        <q className={trimmedInstruction ? "ax-instr" : "ax-instr ax-instr-empty"}>
          {trimmedInstruction || gt`No instruction written yet.`}
        </q>

        {(pkg.includeArtifactEffective && pkg.selectedArtifact) || pkg.includeExcerptEffective ? (
          <span className="ax-slips">
            {pkg.includeArtifactEffective && pkg.selectedArtifact ? (
              <span className="ax-slip">
                <span className="ax-sthumb">
                  <GuideThumb artifact={pkg.selectedArtifact} />
                </span>
                {gt`${{ title: pkg.selectedArtifact.title }} · ${{ name: savedName(pkg.selectedArtifact, gt) }}`}
              </span>
            ) : null}
            {pkg.includeExcerptEffective ? (
              <span className="ax-slip">
                {pkg.selectedActivity?.server ? (
                  <GuideToolIcon name={pkg.selectedActivity.server} size={13} />
                ) : (
                  <ScrollText size={13} aria-hidden="true" />
                )}
                {excerptLabel(pkg.selectedActivity, gt)}
              </span>
            ) : null}
          </span>
        ) : null}

        <span className="ax-envfoot ax-env-foot-gap">
          <span>
            <Paperclip size={12} aria-hidden="true" />
            {attachmentCountLabel(pkg.attachmentCount, gt)}
          </span>
          <span>
            <ShieldCheck size={12} aria-hidden="true" />
            {gt`No new tool access`}
          </span>
          <span className="ax-grow" />
          <span className="ax-time">
            {sent
              ? clock
                ? gt`Sent · ${{ time: clock }}`
                : gt`Sent`
              : props.isDirty
                ? gt`Unsaved`
                : clock
                  ? gt`Draft · ${{ time: clock }}`
                  : gt`Draft`}
          </span>
        </span>
      </button>

      {sent && props.onOpenDestination ? (
        <div className="ax-env-actions">
          <span className="ax-small">{gt`Opened in a new chat`}</span>
          <button type="button" className="ax-link" onClick={props.onOpenDestination}>
            {gt`Open`}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {props.selected ? (
        <span className="ax-pull" aria-hidden="true">
          <ChevronRight size={15} />
        </span>
      ) : null}
    </div>
  );
}

export function GuideHandoffIndex() {
  const view = useToolGuide();
  const gt = useGT();
  const [filter, setFilter] = useState<"drafts" | "sent">("drafts");

  const partitioned = partitionDrafts(view.drafts);
  const activeDraft = view.draft;
  const activePackage = activeDraft
    ? resolveHandoffPackage(activeDraft, view.artifacts, view.activities)
    : null;

  const messageCount = view.thread ? view.thread.messages.length : null;
  const artifactCount = view.artifacts.length;
  const sourceTitle = view.shell.title.trim() || gt`Untitled chat`;
  const visibleItems = filter === "drafts" ? partitioned.drafts : partitioned.sent;

  const sourceMeta =
    messageCount !== null
      ? messageCount === 1
        ? gt`${{ agent: view.agent }} · 1 message · ${{ artifacts: artifactCount }} artifacts`
        : gt`${{ agent: view.agent }} · ${{ messages: messageCount }} messages · ${{ artifacts: artifactCount }} artifacts`
      : artifactCount === 1
        ? gt`${{ agent: view.agent }} · 1 artifact`
        : gt`${{ agent: view.agent }} · ${{ artifacts: artifactCount }} artifacts`;

  return (
    <div data-guide-handoff-index="">
      <div className="ax-h">
        <h2>{gt`Handoffs`}</h2>
        <span className="ax-hsub">{gt`Outbox`}</span>
        <span className="ax-grow" />
        <button
          type="button"
          className="ax-new-btn"
          onClick={() => {
            setFilter("drafts");
            view.createDraft();
            view.showDetail();
          }}
        >
          <Plus size={13} aria-hidden="true" />
          {gt`New draft`}
        </button>
      </div>

      <div className="ax-filt" role="group" aria-label={gt`Handoff filter`}>
        <button
          type="button"
          className={filter === "drafts" ? "ax-fon" : undefined}
          aria-pressed={filter === "drafts"}
          onClick={() => setFilter("drafts")}
        >
          {gt`Drafts`}
          <em>{partitioned.drafts.length}</em>
        </button>
        <button
          type="button"
          className={filter === "sent" ? "ax-fon" : undefined}
          aria-pressed={filter === "sent"}
          onClick={() => setFilter("sent")}
        >
          {gt`Sent`}
          <em>{partitioned.sent.length}</em>
        </button>
      </div>

      {visibleItems.length > 0 ? (
        <div className="ax-env-list">
          {visibleItems.map((item) => (
            <EnvelopeCard
              key={item.id}
              item={item}
              selected={activeDraft?.id === item.id}
              isDirty={activeDraft?.id === item.id && view.draftDirty}
              recipients={view.recipients}
              artifacts={view.artifacts}
              activities={view.activities}
              machine={view.machine}
              onSelect={() => {
                view.selectDraft(item.id);
                view.showDetail();
              }}
              onOpenDestination={
                item.sentThreadId ? () => view.openChat(item.sentThreadId!) : undefined
              }
            />
          ))}
        </div>
      ) : (
        <div className="ax-empty">
          <Gulls />
          <span>
            {filter === "drafts"
              ? gt`No handoff drafts yet.`
              : gt`Nothing sent from this thread yet.`}
          </span>
          {filter === "drafts" ? (
            <button
              type="button"
              className="ax-link ax-empty-cta"
              onClick={() => {
                view.createDraft();
                view.showDetail();
              }}
            >
              {gt`New draft`}
            </button>
          ) : null}
        </div>
      )}

      <div className="ax-sub2">
        <span className="ax-label">{gt`Source chat`}</span>
        <WaveRule />
      </div>
      <div className="ax-src">
        <AgentMark name={view.agent} size={18} />
        <span className="ax-srcc">
          <b>{sourceTitle}</b>
          <span className="ax-actsub">{sourceMeta}</span>
        </span>
        <span className="ax-grow" />
        <button type="button" className="ax-link" onClick={() => view.openChat()}>
          {gt`Open`}
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>

      <div className="ax-keep">
        <span>
          <Lock size={12} aria-hidden="true" />
          {gt`Chat stays as is`}
        </span>
        <span>
          <Lock size={12} aria-hidden="true" />
          {activePackage?.includeArtifactEffective && activePackage.selectedArtifact
            ? gt`${{ title: activePackage.selectedArtifact.title }} · ${{ name: savedName(activePackage.selectedArtifact, gt) }} is copied, not moved`
            : gt`Included artifacts are copied, not moved`}
        </span>
      </div>

      <div className="ax-sub2">
        <span className="ax-label">{gt`Left out`}</span>
        <WaveRule />
      </div>
      <div className="ax-out">
        <div className="ax-outr">
          <MessagesSquare size={13} aria-hidden="true" />
          <b>{gt`Full chat`}</b>
          <span className="ax-lead" />
          <span>
            {messageCount !== null
              ? messageCount === 1
                ? gt`1 message stays with ${{ agent: view.agent }}`
                : gt`${{ count: messageCount }} messages stay with ${{ agent: view.agent }}`
              : gt`Stays with ${{ agent: view.agent }}`}
          </span>
        </div>
        <div className="ax-outr">
          <ScrollText size={13} aria-hidden="true" />
          <b>{gt`Raw tool logs`}</b>
          <span className="ax-lead" />
          <span>
            {activePackage?.includeExcerptEffective
              ? gt`Only the reviewed excerpt goes`
              : gt`No tool output goes`}
          </span>
        </div>
        <div className="ax-outr">
          <KeyRound size={13} aria-hidden="true" />
          <b>{gt`Credentials`}</b>
          <span className="ax-lead" />
          <span>{gt`Sign-ins stay on ${{ machine: view.machine }}`}</span>
        </div>
      </div>

      {filter === "drafts" ? (
        <>
          <div className="ax-sub2">
            <span className="ax-label">{gt`Sent`}</span>
            <WaveRule />
          </div>
          {partitioned.sent.length === 0 ? (
            <div className="ax-empty">
              <Gulls />
              <span>{gt`Nothing sent from this thread yet.`}</span>
            </div>
          ) : (
            <div className="ax-env-list">
              {partitioned.sent.map((item) => (
                <EnvelopeCard
                  key={item.id}
                  item={item}
                  selected={activeDraft?.id === item.id}
                  isDirty={false}
                  recipients={view.recipients}
                  artifacts={view.artifacts}
                  activities={view.activities}
                  machine={view.machine}
                  onSelect={() => {
                    view.selectDraft(item.id);
                    view.showDetail();
                  }}
                  onOpenDestination={
                    item.sentThreadId ? () => view.openChat(item.sentThreadId!) : undefined
                  }
                />
              ))}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

export function GuideHandoff() {
  const view = useToolGuide();
  const gt = useGT();
  const headingId = useId();
  const recipientSelectId = useId();
  const instructionId = useId();
  const artifactCbId = useId();
  const artifactSelectId = useId();
  const versionSelectId = useId();
  const excerptCbId = useId();
  const activitySelectId = useId();
  const excerptId = useId();

  const [confirmDiscardForId, setConfirmDiscardForId] = useState<string | null>(null);
  const keepDraftBtnRef = useRef<HTMLButtonElement | null>(null);
  const discardTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasConfirmingRef = useRef(false);

  const draft = view.draft;
  const confirmingDiscard = draft !== null && confirmDiscardForId === draft.id;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move focus into the inline discard confirmation and back on dismiss.
  useEffect(() => {
    if (confirmingDiscard) {
      keepDraftBtnRef.current?.focus();
    } else if (wasConfirmingRef.current) {
      discardTriggerRef.current?.focus();
    }
    wasConfirmingRef.current = confirmingDiscard;
  }, [confirmingDiscard]);

  const artifactGroups = groupArtifacts(view.artifacts);
  const excerptActivities = listExcerptActivities(view.activities);
  const pkg = draft ? resolveHandoffPackage(draft, view.artifacts, view.activities) : null;

  if (!draft || !pkg) {
    return (
      <div data-guide-handoff="">
        <section className="ap-empty-stage">
          <span className="ap-kick">
            <Send size={13} aria-hidden="true" />
            {gt`Handoffs`}
          </span>
          <h2>{view.drafts.length === 0 ? gt`No handoffs yet` : gt`Select a handoff`}</h2>
          <p>
            {gt`A handoff starts a new chat with only the instruction, reviewed excerpt, and artifact copy you select. Drafts stay local on this device until you send.`}
          </p>
          <button type="button" className="ap-btn ap-primary" onClick={() => view.createDraft()}>
            <Plus size={15} aria-hidden="true" />
            {gt`New handoff draft`}
          </button>
        </section>
      </div>
    );
  }

  const recipient = view.recipients.find((entry) => entry.id === draft.recipientId) ?? null;
  const recipientLabel = recipient ? recipient.name : gt`Recipient`;
  const sourceTitle = view.shell.title.trim() || gt`Untitled chat`;
  const messageCount = view.thread ? view.thread.messages.length : null;
  const clock = formatDraftClock(draft.at);
  const sent = draft.sentThreadId !== null;
  const recipientTarget = view.shell.branch
    ? gt`New chat on ${{ machine: view.machine }} · ${{ branch: view.shell.branch }}`
    : gt`New chat on ${{ machine: view.machine }}`;

  const selectedArtifactGroup = pkg.selectedArtifact
    ? (artifactGroups.find((group) => group.group === pkg.selectedArtifact!.group) ?? null)
    : null;
  const selectedActivityDefault = pkg.selectedActivity?.result
    ? extractExcerpt(pkg.selectedActivity.result)
    : "";
  const canResetExcerpt =
    pkg.selectedActivity !== null &&
    selectedActivityDefault.length > 0 &&
    draft.excerpt !== selectedActivityDefault;

  const sendBlocker = resolveSendBlocker({
    busy: view.busy,
    canSend: view.canSend,
    hasRecipient: recipient !== null,
    missingCheckedArtifact: draft.includeArtifact && !pkg.selectedArtifact,
    instruction: draft.instruction,
  });

  const sendBlockerText =
    sendBlocker === "unavailable"
      ? gt`Sending is unavailable right now.`
      : sendBlocker === "no_recipient"
        ? gt`Choose an available recipient to send.`
        : sendBlocker === "missing_artifact"
          ? gt`Choose an available artifact or remove it before sending.`
          : sendBlocker === "empty_instruction"
            ? gt`Add an instruction before sending.`
            : null;

  const privacySummary =
    pkg.includeArtifactEffective && pkg.selectedArtifact
      ? gt`${{ recipient: recipientLabel }} keeps its own tools. The original chat and ${{ title: pkg.selectedArtifact.title }} · ${{ name: savedName(pkg.selectedArtifact, gt) }} stay as they are.`
      : gt`${{ recipient: recipientLabel }} keeps its own tools. The original chat and saved artifacts stay as they are.`;

  if (sent) {
    return (
      <div data-guide-handoff="">
        <section className="ap-hd5">
          <span className="ap-kick">
            <CircleCheck size={13} aria-hidden="true" />
            {gt`Sent`}
          </span>
          <h2>{recipient ? gt`Handed off to ${{ name: recipient.name }}` : gt`Sent handoff`}</h2>
          <div className="ap-addr">
            <div>
              <small>{gt`From`}</small>
              <b>
                <AgentMark name={view.agent} size={16} />
                {view.agent}
              </b>
              <span>{gt`${{ title: sourceTitle }} · ${{ project: view.project }}`}</span>
              <div className="ap-addr-meta">
                <button type="button" className="ap-mini" onClick={() => view.openChat()}>
                  {gt`Open original`}
                </button>
              </div>
            </div>
            <RouteArrow />
            <div>
              <small>{gt`To`}</small>
              <b>
                <span className="ap-cx">
                  <AgentMark name={recipientLabel} size={13} />
                </span>
                {recipient ? formatRecipientOptionLabel(recipient) : gt`Unavailable account`}
              </b>
              <span>{recipientTarget}</span>
              <div className="ap-addr-meta">
                <button
                  type="button"
                  className="ap-mini"
                  onClick={() => view.openChat(draft.sentThreadId!)}
                >
                  {gt`Open destination`}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="ap-instr">
          <div className="ap-sent-label">
            <span>{gt`Instruction`}</span>
            <small>{gt`Sent first`}</small>
          </div>
          <div className="ap-text ap-sent-text">
            {draft.instruction.trim() || gt`No instruction recorded.`}
          </div>
        </section>

        <section className="ap-pack">
          <h3>{gt`${{ name: recipientLabel }} received`}</h3>
          {pkg.includeArtifactEffective && pkg.selectedArtifact ? (
            <div className="ap-item">
              <span className="ap-thumb">
                <GuideThumb artifact={pkg.selectedArtifact} />
              </span>
              <span className="ap-itext">
                <b>
                  {gt`${{ title: pkg.selectedArtifact.title }} · ${{ name: savedName(pkg.selectedArtifact, gt) }}`}
                </b>
                <small>
                  {pkg.selectedArtifact.bytes !== null
                    ? gt`${{ kind: artifactKindLabel(pkg.selectedArtifact.kind, gt) }} · ${{ size: formatBytes(pkg.selectedArtifact.bytes) }} · read-only copy`
                    : gt`${{ kind: artifactKindLabel(pkg.selectedArtifact.kind, gt) }} · read-only copy`}
                </small>
              </span>
            </div>
          ) : null}

          {pkg.includeExcerptEffective ? (
            <div className="ap-item">
              <span className="ap-qmark">
                {pkg.selectedActivity?.server ? (
                  <GuideToolIcon name={pkg.selectedActivity.server} size={18} />
                ) : (
                  <ScrollText size={18} aria-hidden="true" />
                )}
              </span>
              <span className="ap-itext">
                <b>{excerptLabel(pkg.selectedActivity, gt)}</b>
                <q>{draft.excerpt}</q>
              </span>
            </div>
          ) : null}

          {!pkg.includeArtifactEffective && !pkg.includeExcerptEffective ? (
            <p className="ap-send-note">
              {gt`Instruction only. No artifact or excerpt was attached.`}
            </p>
          ) : null}
        </section>

        <section className="ap-keep">
          <h3>{gt`Stayed here`}</h3>
          <ul>
            <li>
              <MessagesSquare size={14} aria-hidden="true" />
              <span>
                {messageCount !== null
                  ? messageCount === 1
                    ? gt`Full chat, 1 message`
                    : gt`Full chat, ${{ count: messageCount }} messages`
                  : gt`Full chat`}
              </span>
            </li>
            <li>
              <ScrollText size={14} aria-hidden="true" />
              <span>{gt`Raw tool logs`}</span>
            </li>
            <li>
              <Lock size={14} aria-hidden="true" />
              <span>{gt`Credentials and sign-ins on ${{ machine: view.machine }}`}</span>
            </li>
          </ul>
          <p>
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              <b>{gt`No new tool access.`}</b> {privacySummary}
            </span>
          </p>
        </section>

        <footer className="ap-send">
          <span className="ap-saved">
            <CircleCheck size={14} className="ap-sent-icon" aria-hidden="true" />
            {clock ? gt`Sent ${{ time: clock }}` : gt`Sent`}
          </span>
          <span className="ap-grow" />
          <button type="button" className="ap-btn ap-quiet" onClick={() => view.openChat()}>
            {gt`Open original`}
          </button>
          <button type="button" className="ap-btn ap-quiet" onClick={() => view.createDraft()}>
            {gt`New draft`}
          </button>
          <button
            type="button"
            className="ap-btn ap-primary"
            onClick={() => view.openChat(draft.sentThreadId!)}
          >
            {gt`Open destination`}
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        </footer>
      </div>
    );
  }

  return (
    <div data-guide-handoff="">
      <form
        className="ap-handoff-form"
        aria-labelledby={headingId}
        onSubmit={(event) => event.preventDefault()}
      >
        <section className="ap-hd5">
          <span className="ap-kick ap-draft">
            <PencilLine size={13} aria-hidden="true" />
            {view.draftDirty ? gt`Unsaved draft · not sent` : gt`Draft · not sent`}
          </span>
          <h2 id={headingId}>
            {recipient ? gt`Hand off to ${{ name: recipient.name }}` : gt`Choose a recipient`}
          </h2>

          <div className="ap-addr">
            <div>
              <small>{gt`From`}</small>
              <b>
                <AgentMark name={view.agent} size={16} />
                {view.agent}
              </b>
              <span>{gt`${{ title: sourceTitle }} · ${{ project: view.project }}`}</span>
              <div className="ap-addr-meta">
                <button type="button" className="ap-mini" onClick={() => view.openChat()}>
                  {gt`Open original`}
                </button>
              </div>
            </div>

            <RouteArrow />

            <div>
              <small>
                <label htmlFor={recipientSelectId}>{gt`To`}</label>
              </small>
              <div className="ap-addr-to-row">
                <span className="ap-cx">
                  <AgentMark name={recipientLabel} size={13} />
                </span>
                <select
                  id={recipientSelectId}
                  name="recipientId"
                  className="ap-addr-select"
                  value={recipient ? recipient.id : ""}
                  disabled={view.recipients.length === 0 || view.busy}
                  onChange={(event) =>
                    view.updateDraft({
                      ...draft,
                      recipientId: event.target.value,
                    })
                  }
                >
                  {!recipient ? (
                    <option value="" disabled>
                      {view.recipients.length === 0
                        ? gt`No accounts available`
                        : gt`Select account and model…`}
                    </option>
                  ) : null}
                  {view.recipients.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {formatRecipientOptionLabel(entry)}
                    </option>
                  ))}
                </select>
              </div>
              <span>{recipientTarget}</span>
              {view.recipients.length === 0 ? (
                <span className="ap-addr-note">
                  {gt`No destination accounts are available on ${{ machine: view.machine }}.`}
                </span>
              ) : !recipient && draft.recipientId.length > 0 ? (
                <span className="ap-addr-note">
                  {gt`Previous recipient is unavailable. Choose another account.`}
                </span>
              ) : null}
            </div>
          </div>
        </section>

        <section className="ap-instr">
          <label htmlFor={instructionId}>
            <span>{gt`Instruction`}</span>
            <small>
              {recipient
                ? gt`${{ name: recipient.name }} sees this first`
                : gt`Recipient sees this first`}
            </small>
          </label>
          <textarea
            id={instructionId}
            name="instruction"
            className="ap-text"
            rows={2}
            value={draft.instruction}
            disabled={view.busy}
            placeholder={gt`Describe what the next chat should do.`}
            onChange={(event) =>
              view.updateDraft({
                ...draft,
                instruction: event.target.value,
              })
            }
          />
          <span className="ap-chars">
            <PencilLine size={12} aria-hidden="true" />
            {draft.instruction.length === 1
              ? gt`Editable · 1 character`
              : gt`Editable · ${{ count: draft.instruction.length }} characters`}
          </span>
        </section>

        <section className="ap-pack">
          <h3>
            {recipient ? gt`${{ name: recipient.name }} will receive` : gt`Recipient will receive`}
          </h3>

          <div className={draft.includeArtifact ? "ap-item" : "ap-item ap-item-excluded"}>
            <label className="ap-cb-label" htmlFor={artifactCbId}>
              <input
                id={artifactCbId}
                name="includeArtifact"
                type="checkbox"
                className="ap-cb-input"
                checked={draft.includeArtifact}
                disabled={(!draft.includeArtifact && view.artifacts.length === 0) || view.busy}
                onChange={(event) => {
                  const checked = event.target.checked;
                  const nextArtifactId =
                    checked && !pkg.selectedArtifact
                      ? (view.artifacts[0]?.id ?? null)
                      : draft.artifactId;
                  view.updateDraft({
                    ...draft,
                    includeArtifact: checked,
                    artifactId: nextArtifactId,
                  });
                }}
              />
            </label>

            {pkg.selectedArtifact ? (
              <span className="ap-thumb">
                <GuideThumb artifact={pkg.selectedArtifact} />
              </span>
            ) : (
              <span className="ap-qmark" aria-hidden="true">
                <Paperclip size={18} />
              </span>
            )}

            <span className="ap-itext">
              {view.artifacts.length === 0 ? (
                <>
                  <label htmlFor={artifactCbId} className="ap-item-title">
                    {draft.includeArtifact ? gt`Artifact unavailable` : gt`No saved artifacts yet`}
                  </label>
                  <small>
                    {draft.includeArtifact
                      ? gt`Uncheck the missing copy to send without it.`
                      : gt`Save a preview, image, or note in this thread to attach a read-only copy.`}
                  </small>
                </>
              ) : (
                <>
                  <div className="ap-item-head">
                    <label htmlFor={artifactCbId} className="ap-item-title">
                      {pkg.selectedArtifact
                        ? gt`${{ title: pkg.selectedArtifact.title }} · ${{ name: savedName(pkg.selectedArtifact, gt) }}`
                        : gt`Attach an artifact copy`}
                    </label>
                    <div className="ap-item-selects">
                      <label className="sr-only" htmlFor={artifactSelectId}>
                        {gt`Artifact`}
                      </label>
                      <select
                        id={artifactSelectId}
                        name="artifactGroup"
                        className="ap-inline-select"
                        value={selectedArtifactGroup?.group ?? ""}
                        disabled={view.busy}
                        onChange={(event) => {
                          const group = artifactGroups.find(
                            (entry) => entry.group === event.target.value,
                          );
                          view.updateDraft({
                            ...draft,
                            artifactId: group ? group.latest.id : null,
                          });
                        }}
                      >
                        {!selectedArtifactGroup ? (
                          <option value="">{gt`Choose artifact…`}</option>
                        ) : null}
                        {artifactGroups.map((group) => (
                          <option key={group.group} value={group.group}>
                            {group.title}
                          </option>
                        ))}
                      </select>

                      {selectedArtifactGroup && selectedArtifactGroup.versions.length > 1 ? (
                        <>
                          <label className="sr-only" htmlFor={versionSelectId}>
                            {pkg.selectedArtifact?.previewId === null ? gt`Revision` : gt`Version`}
                          </label>
                          <select
                            id={versionSelectId}
                            name="artifactVersion"
                            className="ap-inline-select"
                            value={pkg.selectedArtifact?.id ?? ""}
                            disabled={view.busy}
                            onChange={(event) =>
                              view.updateDraft({
                                ...draft,
                                artifactId: event.target.value || null,
                              })
                            }
                          >
                            {selectedArtifactGroup.versions.map((item, idx) => (
                              <option key={item.id} value={item.id}>
                                {idx === 0
                                  ? gt`${{ name: savedName(item, gt) }} · latest`
                                  : savedName(item, gt)}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="ap-item-foot">
                    {pkg.artifactMissing ? (
                      <span className="ap-warn">
                        {gt`Previous artifact is unavailable. Select another or leave unchecked.`}
                      </span>
                    ) : pkg.selectedArtifact ? (
                      <span>
                        {pkg.selectedArtifact.bytes !== null
                          ? gt`${{ kind: artifactKindLabel(pkg.selectedArtifact.kind, gt) }} · ${{ size: formatBytes(pkg.selectedArtifact.bytes) }} · read-only copy`
                          : gt`${{ kind: artifactKindLabel(pkg.selectedArtifact.kind, gt) }} · read-only copy`}
                        {!draft.includeArtifact ? ` · ${gt`Excluded`}` : ""}
                      </span>
                    ) : (
                      <span>{gt`Unchecked. Nothing will be attached.`}</span>
                    )}
                  </div>
                </>
              )}
            </span>
          </div>

          <div className={draft.includeExcerpt ? "ap-item" : "ap-item ap-item-excluded"}>
            <label className="ap-cb-label" htmlFor={excerptCbId}>
              <input
                id={excerptCbId}
                name="includeExcerpt"
                type="checkbox"
                className="ap-cb-input"
                checked={draft.includeExcerpt}
                disabled={view.busy}
                onChange={(event) =>
                  view.updateDraft({
                    ...draft,
                    includeExcerpt: event.target.checked,
                  })
                }
              />
            </label>

            <span className="ap-qmark">
              {pkg.selectedActivity?.server ? (
                <GuideToolIcon name={pkg.selectedActivity.server} size={18} />
              ) : (
                <ScrollText size={18} aria-hidden="true" />
              )}
            </span>

            <span className="ap-itext">
              <div className="ap-item-head">
                <label htmlFor={excerptCbId} className="ap-item-title">
                  {excerptLabel(pkg.selectedActivity, gt)}
                </label>
                {excerptActivities.length > 0 ? (
                  <div className="ap-item-selects">
                    <label className="sr-only" htmlFor={activitySelectId}>
                      {gt`Source tool result`}
                    </label>
                    <select
                      id={activitySelectId}
                      name="activityId"
                      className="ap-inline-select"
                      value={pkg.selectedActivity?.id ?? ""}
                      disabled={view.busy}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        const nextActivity = nextId
                          ? (excerptActivities.find((entry) => entry.id === nextId) ?? null)
                          : null;
                        view.updateDraft(
                          applyExcerptActivitySelection(draft, nextActivity, pkg.selectedActivity),
                        );
                      }}
                    >
                      <option value="">{gt`Manual excerpt`}</option>
                      {excerptActivities.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.server && entry.tool
                            ? `${entry.server} · ${entry.tool}`
                            : entry.title}
                        </option>
                      ))}
                    </select>
                    {canResetExcerpt ? (
                      <button
                        type="button"
                        className="ap-mini"
                        disabled={view.busy}
                        onClick={() =>
                          view.updateDraft({
                            ...draft,
                            excerpt: selectedActivityDefault,
                          })
                        }
                      >
                        <RotateCcw size={11} aria-hidden="true" /> {gt`Reset from result`}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <label className="sr-only" htmlFor={excerptId}>
                {gt`Reviewed excerpt text`}
              </label>
              <textarea
                id={excerptId}
                name="excerpt"
                className="ap-excerpt-input"
                rows={2}
                value={draft.excerpt}
                disabled={view.busy}
                placeholder={
                  excerptActivities.length > 0
                    ? gt`Choose a tool result or edit the exact excerpt to send.`
                    : gt`No tool results with text yet. Type a short excerpt if needed.`
                }
                onChange={(event) =>
                  view.updateDraft({
                    ...draft,
                    excerpt: event.target.value,
                  })
                }
              />

              <div className="ap-item-foot">
                <span>
                  {draft.excerpt.length === 1
                    ? gt`1 character`
                    : gt`${{ count: draft.excerpt.length }} characters`}
                </span>
                {pkg.activityMissing ? (
                  <span className="ap-warn">
                    {gt`Original tool result is unavailable; your excerpt text is kept.`}
                  </span>
                ) : !draft.includeExcerpt ? (
                  <span>{gt`Excluded unless checked.`}</span>
                ) : draft.excerpt.trim().length === 0 ? (
                  <span className="ap-warn">
                    {gt`Empty excerpt won't attach anything. Add text or uncheck.`}
                  </span>
                ) : (
                  <span>{gt`Only this reviewed text is sent.`}</span>
                )}
              </div>
            </span>
          </div>
        </section>

        <section className="ap-keep">
          <h3>{gt`Stays here`}</h3>
          <ul>
            <li>
              <MessagesSquare size={14} aria-hidden="true" />
              <span>
                {messageCount !== null
                  ? messageCount === 1
                    ? gt`Full chat, 1 message`
                    : gt`Full chat, ${{ count: messageCount }} messages`
                  : gt`Full chat`}
              </span>
            </li>
            <li>
              <ScrollText size={14} aria-hidden="true" />
              <span>{gt`Raw tool logs`}</span>
            </li>
            <li>
              <Lock size={14} aria-hidden="true" />
              <span>{gt`Credentials and sign-ins on ${{ machine: view.machine }}`}</span>
            </li>
          </ul>
          <p>
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              <b>{gt`No new tool access.`}</b> {privacySummary}
            </span>
          </p>
        </section>

        <footer className="ap-send">
          {confirmingDiscard ? (
            <div
              className="ap-confirm-row"
              role="region"
              aria-label={gt`Confirm discarding draft`}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setConfirmDiscardForId(null);
                }
              }}
            >
              <span className="ap-confirm-text">
                {view.draftDirty
                  ? gt`Discard this draft and its unsaved changes?`
                  : gt`Delete this saved draft from this device?`}
              </span>
              <span className="ap-grow" />
              <button
                ref={keepDraftBtnRef}
                type="button"
                className="ap-btn ap-quiet"
                disabled={view.busy}
                onClick={() => setConfirmDiscardForId(null)}
              >
                {gt`Keep draft`}
              </button>
              <button
                type="button"
                className="ap-btn ap-btn-danger"
                disabled={view.busy}
                onClick={() => {
                  setConfirmDiscardForId(null);
                  view.discardDraft();
                }}
              >
                {view.draftDirty ? gt`Discard draft` : gt`Delete draft`}
              </button>
            </div>
          ) : (
            <>
              <div className="ap-save-meta">
                <span
                  className={view.draftDirty ? "ap-saved ap-saved-dirty" : "ap-saved"}
                  role="status"
                  aria-live="polite"
                >
                  <Save size={14} aria-hidden="true" />
                  {view.busy
                    ? gt`Working…`
                    : view.draftDirty
                      ? gt`Unsaved local changes`
                      : clock
                        ? gt`Saved locally ${{ time: clock }}`
                        : gt`Saved locally`}
                </span>
                {sendBlockerText ? (
                  <span className="ap-send-note">{sendBlockerText}</span>
                ) : (
                  <span className="ap-send-note">{gt`Stored on this device until sent.`}</span>
                )}
              </div>
              <span className="ap-grow" />
              <button
                ref={discardTriggerRef}
                type="button"
                className="ap-btn ap-quiet"
                disabled={view.busy}
                onClick={() => setConfirmDiscardForId(draft.id)}
              >
                {view.draftDirty ? gt`Cancel` : gt`Delete draft`}
              </button>
              <button
                type="button"
                className="ap-btn ap-quiet"
                disabled={view.busy || !view.draftDirty}
                onClick={() => view.saveDraft()}
              >
                {gt`Save draft`}
              </button>
              <button
                type="button"
                className="ap-btn ap-primary"
                disabled={sendBlocker !== null}
                onClick={() => view.sendDraft()}
              >
                <Send size={14} aria-hidden="true" />
                {gt`Send handoff`}
              </button>
            </>
          )}
        </footer>
      </form>
    </div>
  );
}
